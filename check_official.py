#!/usr/bin/env python3
"""Run the RFC 8785 author's own test vectors against jcs.py.

Data in rfc8785_testdata/ is vendored unmodified from
github.com/cyberphone/json-canonicalization (Apache 2.0), the
reference repository for the specification. No network needed.

    python3 check_official.py
"""

from __future__ import annotations

import json
import pathlib
import sys

from jcs import canonical_jcs

DATA = pathlib.Path(__file__).resolve().parent / "rfc8785_testdata"


def main() -> int:
    names = sorted(p.name[3:] for p in DATA.glob("in_*.json"))
    if not names:
        print(f"no test data found in {DATA}")
        return 2

    failed = 0
    for name in names:
        payload = json.loads((DATA / f"in_{name}").read_text(encoding="utf-8"))
        expected = (DATA / f"out_{name}").read_bytes()
        try:
            got = canonical_jcs(payload)
        except Exception as exc:  # noqa: BLE001
            print(f"[FAIL] {name:<18} raised {type(exc).__name__}: {exc}")
            failed += 1
            continue
        if got == expected:
            print(f"[ok  ] {name:<18} {len(expected)} bytes")
        else:
            failed += 1
            print(f"[FAIL] {name:<18}")
            for i, (a, b) in enumerate(zip(got, expected)):
                if a != b:
                    lo = max(0, i - 30)
                    print(f"         first difference at byte {i}")
                    print(f"         ours: ...{got[lo:i + 30].decode('utf-8', 'replace')}")
                    print(f"         spec: ...{expected[lo:i + 30].decode('utf-8', 'replace')}")
                    break
            else:
                print(f"         length differs: ours {len(got)}, spec {len(expected)}")

    print(f"\nofficial RFC 8785 suite: {len(names) - failed}/{len(names)} pass")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
