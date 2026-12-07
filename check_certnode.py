#!/usr/bin/env python3
"""Cross-check jcs.py against CertNode's independently published vectors.

CertNode publishes JCS conformance vectors with expected canonical
strings AND expected SHA-256 digests at
https://certnode.io/.well-known/conformance/v1/jcs.json

Agreement with the specification proves you read it correctly.
Agreement with a separately built implementation is the thing that
proves you will actually interoperate. This script checks the second.

    python3 check_certnode.py        # needs network

Requires network. Standard library only.
"""

from __future__ import annotations

import hashlib
import json
import sys
import urllib.request

from jcs import canonical_jcs

URL = "https://certnode.io/.well-known/conformance/v1/jcs.json"


def main() -> int:
    try:
        with urllib.request.urlopen(URL, timeout=20) as resp:
            data = json.loads(resp.read())
    except Exception as exc:  # noqa: BLE001
        print(f"could not fetch {URL}: {exc}")
        return 2

    vectors = data.get("vectors", [])
    agree = rejected = failed = 0

    for vec in vectors:
        desc = vec.get("description", "")[:58]

        if vec.get("expect_error"):
            try:
                canonical_jcs(vec["input"])
            except Exception:  # noqa: BLE001
                rejected += 1
                print(f"[ok  ] rejected as required: {desc}")
            else:
                failed += 1
                print(f"[FAIL] accepted input that must be rejected: {desc}")
            continue

        want = vec["expected_canonical"]
        try:
            got = canonical_jcs(vec["input"]).decode()
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print(f"[FAIL] {desc}\n         raised {type(exc).__name__}: {exc}")
            continue

        if got != want:
            failed += 1
            print(f"[FAIL] {desc}\n         theirs: {want}\n         ours  : {got}")
            continue

        want_hash = vec.get("expected_sha256")
        if want_hash:
            got_hash = hashlib.sha256(got.encode()).hexdigest()
            if got_hash != want_hash:
                failed += 1
                print(
                    f"[FAIL] canonical matches but digest does not: {desc}\n"
                    f"         theirs: {want_hash}\n         ours  : {got_hash}"
                )
                continue

        agree += 1
        print(f"[ok  ] {desc}")

    total = len(vectors)
    print(
        f"\nCertNode vectors: {agree} agree (digests checked), "
        f"{rejected} correctly rejected, {failed} disagree, {total} total"
    )
    if failed:
        print(
            "\nA disagreement means one of the two implementations is wrong.\n"
            "That is worth resolving before either is used to sign anything."
        )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
