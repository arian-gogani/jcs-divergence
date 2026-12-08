# The RFC 8785 trap is hand-rolled canonicalization, not libraries

A ten-vector conformance corpus, a conformant implementation, and a
checker you can point at your own code.

**Corrected after measuring.** This repo first claimed that most
implementations calling themselves RFC 8785 are not RFC 8785. I then
audited eight dedicated JCS libraries across Go and Rust and found all
eight correct on both axes below. That claim was wrong as stated. The
audit is in `SURVEY.md`.

The accurate version is narrower and still worth ten minutes: **if you
use a dedicated JCS library you are probably fine. If you hand-rolled
canonicalization with `json.dumps(sort_keys=True)`, `JSON.stringify`
plus a key sort, or the equivalent, you are probably not.** In the
agent-receipt and attestation space, hand-rolled is the norm.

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
