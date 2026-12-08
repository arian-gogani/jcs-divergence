# The RFC 8785 trap is hand-rolled canonicalization, not libraries

A ten-vector conformance corpus, a conformant implementation, and a
checker you can point at your own code.

**Corrected after measuring.** This repo first claimed that most
implementations calling themselves RFC 8785 are not RFC 8785. I then
audited dedicated JCS libraries across Go, Rust, Python and
JavaScript: **17 libraries, 16 correct, one incorrect.** That original
claim was wrong as stated. The audit is in `SURVEY.md`.

The accurate version is narrower and still worth ten minutes: **if you
use a dedicated JCS library you are probably fine. If you hand-rolled
canonicalization with `json.dumps(sort_keys=True)`, `sort.Strings` plus
`strconv`, or the equivalent, you are probably not.** In the
agent-receipt and attestation space, hand-rolled is the norm.

With one measured exception: **which language you hand-rolled it in
turns out to matter enormously, and JavaScript is nearly immune.** That
was not what I expected either, so it is measured per language in
[Other languages](#other-languages) below.

**The single non-conformant library is worth knowing by name.** npm
`canonical-json@0.4.0` (295K downloads/month) documents its default
call as RFC 8785 conformant and fails two of the six official test
cases. Its sort is correct; it then writes the sorted keys into a fresh
JavaScript object, which silently reorders every integer-like key. It
also ships a second, correct path, so `hash()` and `stringify()`
disagree with each other on the same document. This is a conformance
and interoperability defect rather than a forgery primitive: it gives
an attacker nothing, and makes honest parties fail to agree. Reproduce
with `node check_canonical_json.mjs`, which does not execute the
package.

```
python3 check.py
```

That runs the hand-rolled approach:

```python
json.dumps(obj, sort_keys=True, separators=(",", ":"))
```

against the corpus. It fails nine of ten.

```
python3 check.py --jcs       # the conformant implementation here: 10/10
python3 check.py --module yourpkg.canon --func canonicalize
```

No dependencies. Standard library only.

## The two divergences

**Key ordering.** RFC 8785 section 3.2.3 requires object keys sorted by
UTF-16 code unit. Python's `sort_keys` sorts by code point.

Precisely when they disagree: UTF-16 encodes supplementary-plane
characters as a surrogate pair whose first code unit falls in
U+D800..U+DBFF, so such a key sorts *below* every BMP character in
U+E000..U+FFFF. Under code point order it sorts above them. The two
orders agree on everything below U+D800, which is why this stays
invisible for so long, and disagree exactly when a supplementary-plane
key is compared against a BMP key at or above U+E000.

Minimal reproduction: `{"\U0001F600": "a", "�": "b"}`. RFC 8785
puts the emoji first, because `D83D` < `FFFD`. `sort_keys=True` puts it
second.

**Number serialization.** RFC 8785 section 3.2.2.3 mandates ECMAScript
`Number::toString`:

| value | RFC 8785 | `json.dumps` |
|---|---|---|
| `1.0` | `1` | `1.0` |
| `100.0` | `100` | `100.0` |
| `1e-7` | `1e-7` | `1e-07` |
| `-0.0` | `0` | `-0.0` |
| `1e20` | `100000000000000000000` | `1e+20` |

## Why this matters for signed data

For most software a canonicalization quirk is cosmetic. For a signed
receipt, attestation, or audit record it is an interoperability
failure with a security shape: two implementations produce different
bytes for the same logical object, therefore different digests,
therefore a signature that verifies in one language and fails in
another.

The dangerous case is not the failure. It is the near miss. A format
whose payloads happen to contain only ASCII keys and integers will
interoperate perfectly for months, until the first decimal amount or
emoji label arrives, and then one party's verifier starts rejecting
the other party's records with no error message that points anywhere
near canonicalization.

This hits cross-language SDKs hardest. If you ship a Python verifier
and a JavaScript verifier for the same format and neither is tested
against a corpus like this one, you do not currently know whether they
agree.

## About my own implementation

I found this in my own code. The canonicalization helper in my SDK
used the naive form, so it was subject to both divergences.

Stated precisely rather than minimised: the payload shapes that
project actually signs contain only ASCII keys and integer values, so
its published vectors are unaffected, including the ones other
implementers reproduced byte for byte. I verified that rather than
assuming it, and there is now a test that fails if a future payload
shape drifts into the affected territory.

`jcs.py` here is the corrected implementation. It passes the ordering
example from the RFC's own appendix.

## Validation

This implementation is checked two ways, both of which you can rerun:

**Against the specification's own test vectors.** `rfc8785_testdata/`
is vendored unmodified from
[cyberphone/json-canonicalization](https://github.com/cyberphone/json-canonicalization),
the reference repository maintained by the RFC's author. All six
vector files pass, including `values.json` and `weird.json`, which
carry the ECMAScript number edge cases.

    python3 check_official.py

**Against an independently built implementation.** CertNode publishes
JCS conformance vectors at
`certnode.io/.well-known/conformance/v1/jcs.json`. Two implementations
written separately agree on all ten, including their published SHA-256
digests, and both reject NaN and Infinity.

    python3 check_certnode.py        # needs network

That second check is the one worth copying. Agreement with the spec
proves you read it correctly. Agreement with someone else's
independent implementation is the only thing that proves you will
interoperate, and almost nobody in this space publishes vectors that
make it possible.

## Other languages

The same hand-rolled approach, measured in three languages against the
same ten vectors. The hazard is not uniform, and that surprised me.

| language | hand-rolled result | why |
|---|---|---|
| Python | **1/10** | `sort_keys` is code point order, `json.dumps` floats are not ES6 |
| Go | **3/10** | `sort.Strings` is byte order, `strconv` `'g'` is not ES6 |
| JavaScript | **9/10** | `.sort()` on strings already is UTF-16 order, `String(n)` already is ES6 |

Run them yourself: `python3 check.py`, `go run check.go`, `node check.js`.
Each takes `--jcs` to run a corrected implementation in the same file,
and all three then pass 10/10.

**JavaScript is nearly immune, for two accidental reasons.** ECMAScript
defines string comparison on UTF-16 code units, so `.sort()` is already
the ordering RFC 8785 asks for. And `Number::toString` is not merely
*compatible* with the spec's number rule, it *is* the spec's number
rule, because RFC 8785 adopted ECMAScript's algorithm by reference. A
JS developer writing the naive thing gets both axes right without
knowing either rule exists.

**But JS has its own trap the other two do not**, and it is the single
vector it fails. JavaScript objects do not preserve insertion order for
integer-like keys: they are emitted first, in ascending numeric order,
before any string key. So the moment you round-trip through a plain
object, `{"1": ...}` jumps ahead of `{"\r": ...}`, which is wrong under
RFC 8785 because `\r` is U+000D and `1` is U+0031.

```
Object.keys(appendixVector).sort()
  -> ["\r","1","","ö","€","😀","דּ"]   // correct
Object.keys(rebuiltObject)
  -> ["1","\r","","ö","€","😀","דּ"]   // "1" jumped the queue
```

The fix is to never rebuild a plain object: emit the JSON string
directly in sorted key order, or key a `Map` on the strings and
serialize that.

So the honest per-language advice is the opposite of uniform. In Go and
Python, assume a hand-rolled canonicalizer is wrong until a corpus says
otherwise. In JavaScript, assume it is right on both documented axes
and check the integer-key trap instead. Java, Kotlin, C#, and the rest
are unaudited; Java's `String.compareTo` is UTF-16 and so is likely
fine on ordering, while C#'s default string comparison is
culture-sensitive and is the one I would check first.

## The corpus

`jcs_divergence_vectors.json`, ten inputs. Each carries:

- `input` — the object
- `expected_canonical` — what RFC 8785 requires
- `naive_output` — what the common wrong implementation produces
- `naive_is_wrong` — whether they differ (true for nine; the tenth is
  a control where both agree)

If you run one vector, run `key-rfc8785-appendix`. It is the ordering
example from the specification itself.

## If your implementation fails

That is the normal result, and it is usually cheap to fix: sort keys
by UTF-16 code unit and serialize numbers with ES6 `Number::toString`.
`jcs.py` is about 120 lines and MIT licensed, so take it.

Corrections welcome, especially from implementers in other languages.
If you find a case where my implementation is the wrong one, open an
issue and I will add it as a vector.

---

Built by [Arian Gogani](https://github.com/arian-gogani) while working
on signed receipts for AI agent actions
([Latebind](https://arian-gogani.github.io/trustmere-site/)).
