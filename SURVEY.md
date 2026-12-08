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

## Caveats

Go popularity is ranked by stars and search position; pkg.go.dev
"imported by" counts were not retrievable, which is a weaker proxy
than the crates.io download figures. Python, JavaScript, JVM and .NET
libraries were not covered in this pass. Nothing here says a
*hand-rolled* canonicalizer in any language is likely correct, and the
corpus exists because at least one was not: mine.
