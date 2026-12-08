# Survey: are published JCS libraries actually conformant?

I built this corpus after finding the two divergences in my own code,
and assumed they were widespread. Before promoting that claim I
measured it. The result corrected me, so the correction is published
alongside the corpus.

## Method

Eight dedicated RFC 8785 / JCS libraries in Go and Rust, audited by
reading source rather than running untrusted code. For each one, two
questions:

1. Are object keys sorted by **UTF-16 code unit** (correct) or by code
   point / native string comparison (incorrect)?
2. Are numbers serialized with **ECMAScript `Number::toString`**
   (correct) or by the language default float formatter (incorrect)?

Plus two secondary questions: does the user-facing documentation state
the UTF-16 requirement, and do the tests actually cover a non-BMP key
and the number edge cases?

## Result

| Library | Lang | Reach | Key order | Numbers | Docs state UTF-16 |
|---|---|---|---|---|---|
| cyberphone/json-canonicalization | Go | 157★ | correct | correct | yes (spec repo) |
| gowebpki/jcs | Go | 30★ | correct | correct | no |
| ucarion/jcs | Go | 8★ | correct | correct | no |
| deszhou/jcs | Go | 8★ | correct | correct | **yes** |
| dsnet/golib/jsoncs | Go | 34★ | correct | correct (full ECMA-262) | yes (doc comment) |
| serde_json_canonicalizer | Rust | 23.6M downloads | correct | correct | no |
| serde_jcs | Rust | 7.8M downloads | correct | correct | no |
| json-canon | Rust | 783K downloads | correct | correct | no |

**8 correct, 0 incorrect.** The headline claim this repo originally
made does not survive contact with the evidence for libraries.

## Why they are all correct, which is the interesting part

Not eight independent correct derivations. Concentrated lineage:

- **Go is largely one codebase.** gowebpki, ucarion and deszhou all
  trace to cyberphone's `es6numfmt.go`, two retaining the copyright
  header. The `1e21`/`1e-6` threshold plus strip-the-exponent-zero
  idiom is copied nearly verbatim. Only `dsnet/golib/jsoncs` is an
  independent derivation, and it is the one that transcribed ECMA-262
  clause by clause.
- **Rust is one dependency choice.** All three crates are correct on
  numbers because they chose `ryu-js` over plain `ryu`. Plain `ryu` or
  `format!("{}", f)` would have failed immediately. All three also key
  their ordered containers on a `Vec<u16>` rather than a `String`,
  avoiding the `BTreeMap<String, _>` trap. That looks deliberate.

## The finding that replaced the one I expected

**Only two of eight state the UTF-16 requirement in user-facing docs.**
The 23.6M-download crate does not. Neither does the most-imported Go
module, whose README says only "lexicographic sorting of JSON object
properties."

So the ecosystem is correct by **inheritance and vendored test
vectors**, not by documentation. The correctness lives in code that was
copied and in `weird.json` sitting in a testdata directory. Nothing in
the user-facing material teaches the next implementer why
`sort.Strings` is wrong.

Which is precisely the condition under which someone reads a README,
concludes canonicalization is just sorted compact JSON, writes it by
hand in a language with no JCS library, and ships a signature scheme
that fails to interoperate the first time a payload carries a decimal
or an emoji.

That is the real risk, and this corpus catches exactly it.

## Two correct-but-unobvious comparators

Worth knowing about, because both look like bugs if you are
pattern-matching for `utf16.Encode`:

- **deszhou/jcs** remaps runes so BMP characters above the surrogate
  range sort after supplementary characters, achieving UTF-16 order
  allocation-free.
- **dsnet/golib/jsoncs** compares a BMP rune directly against the
  *high surrogate* of a supplementary rune.

Both are sound. I verified them rather than trusting the comments.

## Second pass: Python and JavaScript

The first pass covered Go and Rust. Python and JavaScript were audited
separately, by the same method and against the same two axes, because
the language defaults differ in ways that should have changed the
outcome:

- **Python** `sorted()` sorts by code point, so a correct library has
  to encode to UTF-16 first. `json.dumps` floats are not ES6.
- **JavaScript** gets both axes nearly free: `Array.prototype.sort()`
  on strings *is* UTF-16 code unit order, and `String(n)` *is* the
  ECMAScript algorithm the RFC mandates.

| Library | Lang | Reach | Key order | Numbers | Docs state UTF-16 |
|---|---|---|---|---|---|
| cyberphone (python3 ref) | Python | 157★ | correct | correct | spec repo |
| trailofbits/rfc8785.py | Python | 15.6M/mo | correct | correct | code comment |
| titusz/jcs | Python | 2.62M/mo | correct | correct | code docstring |
| sthagen/tallipoika | Python | 804/mo | correct | correct | no |
| erdtman/canonicalize | JS | 30.5M/mo | correct | correct | no |
| snowyu/json-canonicalize | JS | 1.63M/mo | correct | correct | imprecise |
| ahdinosaur/json-canon | JS | 110K/mo | correct | correct | no |
| truestamp/canonify | JS | 67.6K/mo | correct | correct | no |
| **mirkokiefer/canonical-json** | JS | **295K/mo** | **incorrect** | correct | **yes, and the claim is false** |

Not one Python library fell into the `sorted(obj.keys())` trap. All
four encode to UTF-16BE first, and all four vendor `weird.json`. The
Python ecosystem converged on correctness for the same reason Go did:
shared lineage from cyberphone's reference, plus the test vectors
sitting in a testdata directory.

**Running total across three passes: 17 libraries audited, 16 correct,
one incorrect.**

## The one exception, and why it is not a hand-rolling failure

`canonical-json` is the interesting result precisely because it breaks
the pattern in both directions. It is a dedicated library, in the
language that is nearly immune to the hand-rolled trap, and it is the
only one that fails. It fails by a mechanism that has nothing to do
with either axis above.

Both its sort and its number handling are correct. The default path
sorts the keys properly and then **writes them into a fresh object**:

```js
const sorted = {}
for (const key of Object.keys(obj).sort(cmp)) {
  sorted[key] = copyObjectWithSortedKeys(obj[key], cmp, seen)
}
return JSON.stringify(copyObjectWithSortedKeys(value, cmp, new Set()))
```

Per ECMA-262 `OrdinaryOwnPropertyKeys`, a JavaScript object enumerates
array-index keys first, in ascending numeric order, before the string
keys in insertion order. So the sort is computed and then discarded for
exactly those keys, and `JSON.stringify` faithfully emits the wrong
order.

Measured against the official corpus with `node check_canonical_json.mjs`:

```
weird        default: FAIL    walk/hash: PASS    the two agree: false
structures   default: FAIL    walk/hash: PASS    the two agree: false
values       default: PASS    walk/hash: PASS    the two agree: true
unicode      default: PASS    walk/hash: PASS    the two agree: true
french       default: PASS    walk/hash: PASS    the two agree: true
arrays       default: PASS    walk/hash: PASS    the two agree: true

default path (documented as RFC 8785 conformant): 4/6
walk/hash path:                                   6/6
```

The package ships a second, **correct** path. `walk()` emits keys
directly in sorted order and passes all six. `hash()` uses `walk()`;
the default `stringify()` uses the broken copy. Both are documented as
canonical, so the same document hashed one way and canonicalized the
other produces two different digests:

```
document:               {"2":"b","10":"a","name":"invoice"}
walk()/hash() bytes:    {"10":"a","2":"b","name":"invoice"}
stringify() bytes:      {"2":"b","10":"a","name":"invoice"}
digests match:          false
```

That is the consequence worth caring about. A signer using one entry
point and a verifier using the other will disagree on any document
carrying an integer-like key, which is common in signed JSON: maps
keyed by numeric id, year, port, or HTTP status.

Stated precisely, because the distinction matters: this is a
**conformance and interoperability defect, not a signature forgery**.
It gives an attacker nothing. It makes honest parties fail to agree.

Two further notes, in fairness to the maintainer. The severity is
inverted from what you would guess, since passing a `replacer` or
`space` routes to a *correct* implementation, so the least-configured
call is the broken one. And the test suite cannot catch it: it contains
a test named for UTF-16 ordering, but no integer-like key anywhere, and
it does not vendor the official corpus. Adding `weird.json` alone would
have caught this.

`check_canonical_json.mjs` in this repo reproduces all of the above. It
does **not** execute the package. Both code paths are transcribed from
the published source and the transcription is self-validating: the
`walk` path reproduces the official expected output byte for byte on
all six cases, which it could not do if the transcription were unfaithful.

## Caveats

Go popularity is ranked by stars and search position; pkg.go.dev
"imported by" counts were not retrievable, which is a weaker proxy
than the crates.io download figures. npm figures are download counts
from `api.npmjs.org/downloads`; reliable dependent counts were not
obtained for any npm package. JVM and .NET libraries are still not
covered, and C# is the open question there, since its default string
comparison is culture-sensitive. Two packages were ruled out of scope
rather than counted as wrong, because they implement a different
specification and say so honestly: `python-canonicaljson` (Matrix) and
`@tufjs/canonical-json` (OLPC). Nothing here says a *hand-rolled*
canonicalizer in any language is likely correct, and the corpus exists
because at least one was not: mine.
