// Check a Go canonicalizer against the RFC 8785 divergence corpus.
//
// The Go companion to check.py, same corpus, same output format. Single
// file, standard library only, no go.mod needed:
//
//	go run check.go              // the hand-rolled approach: sort.Strings + strconv
//	go run check.go -stdjson     // encoding/json's own Marshal of the same value
//	go run check.go -jcs         // the conformant implementation in this file
//	go run check.go -official    // the conformant one against rfc8785_testdata/
//
// Go is the language this corpus was built for. Both divergences are
// real here, and the idiomatic spelling of each one is the wrong one:
//
//  1. sort.Strings sorts by byte, which for UTF-8 is code point order.
//     RFC 8785 3.2.3 wants UTF-16 code unit order. They disagree for
//     every non-BMP character, because UTF-16 encodes those as surrogate
//     pairs starting at 0xD800, which sort BELOW BMP characters above
//     0xD800. So sort.Strings puts an emoji key last; RFC 8785 puts it
//     before U+FFFD. encoding/json's map key sort has the same bug, for
//     the same reason.
//
//  2. strconv.FormatFloat(f, 'g', -1, 64) is not ECMAScript
//     Number::toString. It writes "1e-07" for 1e-7, "1e+20" for 1e20,
//     and "-0" for negative zero.
//
// The -stdjson mode exists because encoding/json is a genuine surprise
// worth measuring rather than assuming: its float encoder is much closer
// to ES6 than strconv is. Run it and read the tally.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

type vector struct {
	Name     string `json:"name"`
	Why      string `json:"why_it_matters"`
	Input    any    `json:"input"`
	Expected string `json:"expected_canonical"`
}

type corpus struct {
	Vectors []vector `json:"vectors"`
}

// ---------------------------------------------------------------------------
// String escaping. RFC 8785 3.2.2.2: short escapes where they exist,
// \u00xx for the remaining C0 controls, every other character literal.
//
// Shared by all three implementations below so that a FAIL is always
// attributable to key order or number format, never to escaping. Note
// that encoding/json would NOT do this: by default json.Marshal rewrites
// the three characters "less than", "greater than" and "ampersand" into
// six-character unicode escapes, which is a third Go divergence from RFC
// 8785. It happens not to fire on this corpus. Use an Encoder with
// SetEscapeHTML(false) if you rely on encoding/json.
// ---------------------------------------------------------------------------

func escapeString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				fmt.Fprintf(&b, `\u%04x`, r)
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

// ---------------------------------------------------------------------------
// 1. The hand-rolled approach. This is what the corpus is here to catch.
// ---------------------------------------------------------------------------

func naive(v any) (string, error) {
	switch x := v.(type) {
	case nil:
		return "null", nil
	case bool:
		if x {
			return "true", nil
		}
		return "false", nil
	case string:
		return escapeString(x), nil
	case float64:
		// Wrong on 1e-7 ("1e-07"), 1e20 ("1e+20") and -0.0 ("-0").
		return strconv.FormatFloat(x, 'g', -1, 64), nil
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			s, err := naive(e)
			if err != nil {
				return "", err
			}
			parts[i] = s
		}
		return "[" + strings.Join(parts, ",") + "]", nil
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys) // byte order, i.e. code point order. Not UTF-16.
		parts := make([]string, len(keys))
		for i, k := range keys {
			s, err := naive(x[k])
			if err != nil {
				return "", err
			}
			parts[i] = escapeString(k) + ":" + s
		}
		return "{" + strings.Join(parts, ",") + "}", nil
	}
	return "", fmt.Errorf("not JSON-serializable: %T", v)
}

// ---------------------------------------------------------------------------
// 2. encoding/json's own Marshal. Sorts map keys itself and has its own
//    float encoder. Measured, not assumed.
// ---------------------------------------------------------------------------

func stdjson(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// ---------------------------------------------------------------------------
// 3. RFC 8785, done properly. Take it; it is the two functions below.
// ---------------------------------------------------------------------------

// utf16Less reports whether a sorts before b in UTF-16 code unit order,
// which is what RFC 8785 3.2.3 requires.
func utf16Less(a, b string) bool {
	ua, ub := utf16.Encode([]rune(a)), utf16.Encode([]rune(b))
	for i := 0; i < len(ua) && i < len(ub); i++ {
		if ua[i] != ub[i] {
			return ua[i] < ub[i]
		}
	}
	return len(ua) < len(ub)
}

// es6Number is ECMAScript Number::toString (ECMA-262 Number::toString
// step 5), which RFC 8785 3.2.2.3 mandates.
func es6Number(f float64) (string, error) {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return "", fmt.Errorf("NaN and Infinity are not valid JSON numbers (RFC 8785 3.2.2.3)")
	}
	if f == 0 {
		return "0", nil // covers -0.0, which ES6 renders as "0"
	}
	if f < 0 {
		s, err := es6Number(-f)
		return "-" + s, err
	}

	// Shortest round-trip decimal, as d.ddddde±dd. ES6 wants the same
	// shortest representation, just laid out by its own rules.
	mant, expStr, _ := strings.Cut(strconv.FormatFloat(f, 'e', -1, 64), "e")
	exp, err := strconv.Atoi(expStr)
	if err != nil {
		return "", fmt.Errorf("unparseable float exponent %q: %w", expStr, err)
	}
	digits := strings.Replace(mant, ".", "", 1)
	digits = strings.TrimRight(digits, "0")
	if digits == "" {
		digits = "0"
	}
	k := len(digits) // number of significant digits
	n := exp + 1     // value is 0.<digits> * 10^n

	switch {
	case k <= n && n <= 21:
		return digits + strings.Repeat("0", n-k), nil
	case 0 < n && n <= 21:
		return digits[:n] + "." + digits[n:], nil
	case -6 < n && n <= 0:
		return "0." + strings.Repeat("0", -n) + digits, nil
	}
	e := n - 1
	sign := "+"
	if e < 0 {
		sign = "-"
	}
	mantissa := digits
	if k > 1 {
		mantissa = digits[:1] + "." + digits[1:]
	}
	return fmt.Sprintf("%se%s%d", mantissa, sign, abs(e)), nil
}

func abs(i int) int {
	if i < 0 {
		return -i
	}
	return i
}

func canonicalJCS(v any) (string, error) {
	switch x := v.(type) {
	case nil:
		return "null", nil
	case bool:
		if x {
			return "true", nil
		}
		return "false", nil
	case string:
		return escapeString(x), nil
	case float64:
		return es6Number(x)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			s, err := canonicalJCS(e)
			if err != nil {
				return "", err
			}
			parts[i] = s
		}
		return "[" + strings.Join(parts, ",") + "]", nil
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool { return utf16Less(keys[i], keys[j]) })
		parts := make([]string, len(keys))
		for i, k := range keys {
			s, err := canonicalJCS(x[k])
			if err != nil {
				return "", err
			}
			parts[i] = escapeString(k) + ":" + s
		}
		return "{" + strings.Join(parts, ",") + "}", nil
	}
	return "", fmt.Errorf("not JSON-serializable: %T", v)
}

// ---------------------------------------------------------------------------

func corpusPath() string {
	if _, self, _, ok := runtime.Caller(0); ok {
		if p := filepath.Join(filepath.Dir(self), "jcs_divergence_vectors.json"); fileExists(p) {
			return p
		}
	}
	return "jcs_divergence_vectors.json"
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func repoDir() string {
	if _, self, _, ok := runtime.Caller(0); ok {
		return filepath.Dir(self)
	}
	return "."
}

// official runs canonicalJCS against rfc8785_testdata/, vendored
// unmodified from the specification author's own repository. Same job as
// check_official.py, so the Go and Python implementations are held to
// the same external standard.
func official() int {
	dir := filepath.Join(repoDir(), "rfc8785_testdata")
	ins, err := filepath.Glob(filepath.Join(dir, "in_*.json"))
	if err != nil || len(ins) == 0 {
		fmt.Fprintf(os.Stderr, "no test data found in %s\n", dir)
		return 2
	}
	sort.Strings(ins)

	failed := 0
	for _, in := range ins {
		name := strings.TrimPrefix(filepath.Base(in), "in_")
		raw, err := os.ReadFile(in)
		if err != nil {
			fmt.Printf("[FAIL] %-18s %v\n", name, err)
			failed++
			continue
		}
		expected, err := os.ReadFile(filepath.Join(dir, "out_"+name))
		if err != nil {
			fmt.Printf("[FAIL] %-18s %v\n", name, err)
			failed++
			continue
		}
		var payload any
		if err := json.Unmarshal(raw, &payload); err != nil {
			fmt.Printf("[FAIL] %-18s could not parse: %v\n", name, err)
			failed++
			continue
		}
		got, err := canonicalJCS(payload)
		if err != nil {
			fmt.Printf("[FAIL] %-18s error: %v\n", name, err)
			failed++
			continue
		}
		if got == string(expected) {
			fmt.Printf("[ok  ] %-18s %d bytes\n", name, len(expected))
			continue
		}
		failed++
		fmt.Printf("[FAIL] %-18s\n", name)
		for i := 0; i < len(got) && i < len(expected); i++ {
			if got[i] != expected[i] {
				lo := max(0, i-30)
				fmt.Printf("         first difference at byte %d\n", i)
				fmt.Printf("         ours: ...%s\n", got[lo:min(len(got), i+30)])
				fmt.Printf("         spec: ...%s\n", expected[lo:min(len(expected), i+30)])
				break
			}
		}
	}
	fmt.Printf("\nofficial RFC 8785 suite: %d/%d pass\n", len(ins)-failed, len(ins))
	if failed > 0 {
		return 1
	}
	return 0
}

func run() int {
	useJCS := flag.Bool("jcs", false, "check the conformant implementation in this file")
	useStd := flag.Bool("stdjson", false, "check encoding/json's own json.Marshal")
	useOfficial := flag.Bool("official", false, "run the conformant one against rfc8785_testdata/")
	flag.Parse()

	if *useOfficial {
		return official()
	}

	fn, label := naive, "sort.Strings + strconv.FormatFloat(f, 'g', -1, 64)"
	switch {
	case *useJCS:
		fn, label = canonicalJCS, "canonicalJCS in check.go (conformant)"
	case *useStd:
		fn, label = stdjson, "encoding/json: json.Marshal(map[string]any)"
	}

	raw, err := os.ReadFile(corpusPath())
	if err != nil {
		fmt.Fprintf(os.Stderr, "could not read corpus: %v\n", err)
		return 2
	}
	var c corpus
	if err := json.Unmarshal(raw, &c); err != nil {
		fmt.Fprintf(os.Stderr, "could not parse corpus: %v\n", err)
		return 2
	}

	fmt.Printf("checking: %s\n\n", label)
	passed, failed := 0, 0
	for _, vec := range c.Vectors {
		got, err := fn(vec.Input)
		if err != nil {
			got = fmt.Sprintf("<error: %v>", err)
		}
		ok := got == vec.Expected
		if ok {
			passed++
			fmt.Printf("[ok  ] %s\n", vec.Name)
			continue
		}
		failed++
		fmt.Printf("[FAIL] %s\n", vec.Name)
		fmt.Printf("         expected: %s\n", vec.Expected)
		fmt.Printf("         got     : %s\n", got)
		fmt.Printf("         why     : %s\n", vec.Why)
	}
	fmt.Printf("\n%d passed, %d failed, %d total\n", passed, failed, len(c.Vectors))

	if failed > 0 {
		fmt.Print("\nA failure here means this canonicalizer is not RFC 8785 conformant.\n",
			"Signatures it produces will not verify against an implementation that is.\n")
	}

	switch {
	case *useStd:
		fmt.Print("\nNote on encoding/json\n",
			"---------------------\n",
			"Its float encoder is deliberately ES6-shaped: it switches to\n",
			"exponential outside [1e-6, 1e21) and strips the leading zero from a\n",
			"two-digit negative exponent, so it gets 1, 100, 1e-7, 1e+21 and\n",
			"100000000000000000000 all right where strconv 'g' does not. Two things\n",
			"it still gets wrong: negative zero, which it writes as \"-0\" where ES6\n",
			"writes \"0\"; and map key order, which it sorts bytewise exactly like\n",
			"sort.Strings. So json.Marshal is closer than hand-rolling, and still\n",
			"not RFC 8785.\n")
	case !*useJCS:
		fmt.Print("\nDiagnosis for Go specifically\n",
			"-----------------------------\n",
			"Both divergences are live. The key vectors fail because sort.Strings\n",
			"is byte order, so a surrogate-pair character sorts after U+FFFD\n",
			"instead of before it. The number vectors fail because strconv 'g' is\n",
			"not Number::toString.\n\n",
			"Fix both: sort with utf16.Encode and format with es6Number. Each is\n",
			"about 25 lines in this file. `go run check.go -jcs` passes 10/10.\n",
			"Or use a dedicated JCS library -- SURVEY.md audited five Go ones and\n",
			"all five were correct.\n")
	}

	if failed > 0 {
		return 1
	}
	return 0
}

func main() { os.Exit(run()) }
