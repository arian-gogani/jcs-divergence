#!/usr/bin/env python3
"""Check a canonicalizer against the RFC 8785 divergence corpus.

By default this checks the naive implementation that most projects use
(json.dumps with sort_keys and compact separators), so running it with
no arguments demonstrates the problem:

    python3 check.py

To check the conformant implementation shipped here instead:

    python3 check.py --jcs

To check YOUR implementation, import it and pass it in:

    python3 check.py --module mypkg.canon --func canonicalize

The function must take a Python object and return bytes (or str).
No dependencies beyond the standard library.
"""

from __future__ import annotations

import argparse
import importlib
import json
import pathlib
import sys

CORPUS = pathlib.Path(__file__).resolve().parent / "jcs_divergence_vectors.json"


def naive(obj: object) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()


def load_impl(args: argparse.Namespace):
    if args.module:
        mod = importlib.import_module(args.module)
        fn = getattr(mod, args.func)
        return fn, f"{args.module}.{args.func}"
    if args.jcs:
        from jcs import canonical_jcs

        return canonical_jcs, "jcs.canonical_jcs (conformant)"
    return naive, "json.dumps(sort_keys=True, separators=(',',':'))"


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--jcs", action="store_true", help="check the conformant implementation in this repo")
    p.add_argument("--module", help="import path of your canonicalizer's module")
    p.add_argument("--func", default="canonicalize", help="function name (default: canonicalize)")
    args = p.parse_args()

    fn, label = load_impl(args)
    corpus = json.loads(CORPUS.read_text())

    print(f"checking: {label}\n")
    passed = failed = 0
    for vec in corpus["vectors"]:
        want = vec["expected_canonical"]
        try:
            got = fn(vec["input"])
            got = got.decode() if isinstance(got, bytes) else got
        except Exception as exc:  # noqa: BLE001
            got = f"<raised {type(exc).__name__}: {exc}>"
        ok = got == want
        passed += ok
        failed += not ok
        print(f"[{'ok  ' if ok else 'FAIL'}] {vec['name']}")
        if not ok:
            print(f"         expected: {want}")
            print(f"         got     : {got}")
            print(f"         why     : {vec['why_it_matters']}")
    print(f"\n{passed} passed, {failed} failed, {len(corpus['vectors'])} total")
    if failed:
        print(
            "\nA failure here means this canonicalizer is not RFC 8785 conformant.\n"
            "Signatures it produces will not verify against an implementation that is."
        )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
