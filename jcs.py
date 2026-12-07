"""RFC 8785 (JCS) canonicalization, done properly.

The naive `json.dumps(obj, sort_keys=True, separators=(",", ":"))` that
most implementations use is NOT RFC 8785. It diverges in two places,
both of which break cross-language verification silently:

1. KEY ORDERING. RFC 8785 section 3.2.3 requires object keys sorted by
   UTF-16 code unit. Python's sort_keys sorts by code point. These
   disagree for every non-BMP character (emoji, historic scripts,
   many CJK extensions), because UTF-16 encodes them as surrogate
   pairs beginning 0xD800-0xDBFF, which sort BELOW BMP characters
   above 0xD800. Example: {"\U0001F600": 1, "�": 2} orders
   differently under the two rules.

2. NUMBER SERIALIZATION. RFC 8785 section 3.2.2.3 mandates ECMAScript
   Number::toString. Python's json emits "1.0" where ES6 emits "1",
   "1e-07" where ES6 emits "1e-7", and "-0.0" where ES6 emits "0".

Either divergence produces two different byte strings for the same
logical object, which means two different digests, which means a
signature that verifies in one language and fails in another.

Verify this module against the corpus in docs/standards/jcs_corpus/.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any


def _es6_number(x: float | int) -> str:
    """ECMAScript Number::toString, which RFC 8785 requires."""
    if isinstance(x, bool):  # bool is a subclass of int; JSON treats it separately
        raise TypeError("bool is not a number")
    if isinstance(x, int):
        return str(x)
    if math.isnan(x) or math.isinf(x):
        raise ValueError("NaN and Infinity are not valid JSON numbers (RFC 8785 3.2.2.3)")
    if x == 0:
        return "0"  # covers -0.0, which ES6 renders as "0"
    if x < 0:
        return "-" + _es6_number(-x)

    # repr() gives the shortest round-trip decimal, which is what ES6 wants.
    r = repr(x)
    m = re.fullmatch(r"(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?", r)
    if not m:
        raise ValueError(f"unparseable float repr: {r}")
    int_part, frac_part, exp_part = m.group(1), m.group(2) or "", m.group(3)

    digits = (int_part + frac_part).lstrip("0") or "0"
    # n is the position of the decimal point relative to the digit string
    n = len(int_part.lstrip("0") or "") if int_part != "0" else -len(frac_part) + len(
        frac_part.lstrip("0")
    )
    if int_part == "0":
        n = -(len(frac_part) - len(frac_part.lstrip("0")))
    if exp_part:
        n += int(exp_part)
    digits = digits.rstrip("0") or "0"
    k = len(digits)

    # ES6 Number::toString step 5 cases
    if k <= n <= 21:
        return digits + "0" * (n - k)
    if 0 < n <= 21:
        return digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return "0." + "0" * (-n) + digits
    e = n - 1
    sign = "+" if e >= 0 else "-"
    mantissa = digits if k == 1 else digits[0] + "." + digits[1:]
    return f"{mantissa}e{sign}{abs(e)}"


def _utf16_sort_key(s: str) -> tuple[int, ...]:
    """Sort key matching RFC 8785 3.2.3: UTF-16 code unit order."""
    return tuple(s.encode("utf-16-be").hex(" ", 2).split())  # type: ignore[arg-type]


def _utf16_units(s: str) -> tuple[int, ...]:
    b = s.encode("utf-16-be")
    return tuple(int.from_bytes(b[i : i + 2], "big") for i in range(0, len(b), 2))


def _serialize(obj: Any, out: list[str]) -> None:
    if obj is None:
        out.append("null")
    elif obj is True:
        out.append("true")
    elif obj is False:
        out.append("false")
    elif isinstance(obj, str):
        out.append(json.dumps(obj, ensure_ascii=False))
    elif isinstance(obj, (int, float)):
        out.append(_es6_number(obj))
    elif isinstance(obj, (list, tuple)):
        out.append("[")
        for i, v in enumerate(obj):
            if i:
                out.append(",")
            _serialize(v, out)
        out.append("]")
    elif isinstance(obj, dict):
        out.append("{")
        for i, k in enumerate(sorted(obj.keys(), key=_utf16_units)):
            if not isinstance(k, str):
                raise TypeError("RFC 8785 requires string object keys")
            if i:
                out.append(",")
            out.append(json.dumps(k, ensure_ascii=False))
            out.append(":")
            _serialize(obj[k], out)
        out.append("}")
    else:
        raise TypeError(f"not JSON-serializable: {type(obj).__name__}")


def canonical_jcs(obj: Any) -> bytes:
    """RFC 8785 canonical form. Use this for anything that gets signed."""
    out: list[str] = []
    _serialize(obj, out)
    return "".join(out).encode("utf-8")


def diverges_from_naive(obj: Any) -> bool:
    """True if json.dumps(sort_keys) disagrees with RFC 8785 for this input.

    Useful as a guard: run it over a payload before signing to find out
    whether your counterparty's implementation could legitimately
    disagree with yours about the bytes.
    """
    naive = json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()
    return naive != canonical_jcs(obj)
