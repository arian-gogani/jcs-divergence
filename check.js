#!/usr/bin/env node
"use strict";
/**
 * Check a JavaScript canonicalizer against the RFC 8785 divergence corpus.
 *
 * The JavaScript companion to check.py, same corpus, same output format.
 *
 * By default this checks the hand-rolled approach a JS developer reaches
 * for: JSON.stringify over an object whose keys have been recursively
 * sorted with a plain .sort().
 *
 *     node check.js
 *
 * To check the conformant implementation in this file instead:
 *
 *     node check.js --jcs
 *     node check.js --official     # and against the RFC author's own vectors
 *
 * To check YOUR implementation, point at a module that exports a
 * canonicalize function:
 *
 *     node check.js --impl ./mycanon.js
 *     node check.js --impl ./mycanon.js --func canonicalize
 *
 * The function must take a JS value and return a string (or a Buffer /
 * Uint8Array of UTF-8 bytes). Zero dependencies.
 *
 * READ THIS BEFORE CONCLUDING JAVASCRIPT IS BROKEN TOO. It mostly is
 * not, and the reason is worth knowing. The two divergences this corpus
 * tests are both defined in terms of ECMAScript, so JavaScript gets
 * them right by construction:
 *
 *   - RFC 8785 3.2.3 wants keys sorted by UTF-16 code unit. The default
 *     comparator of Array.prototype.sort() on strings IS UTF-16 code
 *     unit order. Correct for free. (localeCompare is NOT -- see below.)
 *   - RFC 8785 3.2.2.3 mandates ECMAScript Number::toString. String(n)
 *     IS Number::toString. Correct for free, including -0 -> "0",
 *     1e-7 -> "1e-7", 1e20 -> "100000000000000000000".
 *
 * So this corpus is mostly a Python/Java/Go hazard, not a JS one. What
 * JavaScript does have is a different, JS-only trap that the default
 * implementation below walks straight into: see the diagnosis printed
 * after a failing run.
 */

const fs = require("fs");
const path = require("path");

const CORPUS = path.join(__dirname, "jcs_divergence_vectors.json");

// ---------------------------------------------------------------------------
// The hand-rolled approach: sort keys, rebuild the object, stringify it.
// ---------------------------------------------------------------------------

function naive(obj) {
  const sorted = (v) => {
    if (Array.isArray(v)) return v.map(sorted);
    if (v !== null && typeof v === "object") {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = sorted(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sorted(obj));
}

// ---------------------------------------------------------------------------
// RFC 8785, done properly in JavaScript. Take it; it is ~30 lines.
//
// The only real work is NOT round-tripping through a plain object. An
// object literal does not preserve insertion order for keys that look
// like array indices ("0", "1", "42"): the spec hoists those to the
// front in ascending numeric order, and JSON.stringify follows that
// order, silently undoing your sort. Emit the string directly instead.
// ---------------------------------------------------------------------------

function es6Number(n) {
  if (!Number.isFinite(n)) {
    throw new TypeError("NaN and Infinity are not valid JSON numbers (RFC 8785 3.2.2.3)");
  }
  if (n === 0) return "0"; // String(-0) is already "0"; explicit for the reader
  return String(n); // String() IS ECMAScript Number::toString, which is the spec
}

function canonicalJcs(value) {
  const emit = (v) => {
    if (v === null) return "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number") return es6Number(v);
    // JSON.stringify on a string is already RFC 8785 string escaping:
    // short escapes for the control characters that have them, \u00xx
    // for the rest, everything else literal.
    if (typeof v === "string") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(emit).join(",") + "]";
    if (typeof v === "object") {
      // .sort() with no comparator is UTF-16 code unit order: exactly
      // RFC 8785 3.2.3. Do not "improve" this to localeCompare, which
      // is locale-dependent collation and gets the corpus wrong.
      const keys = Object.keys(v).sort();
      return "{" + keys.map((k) => JSON.stringify(k) + ":" + emit(v[k])).join(",") + "}";
    }
    throw new TypeError("not JSON-serializable: " + typeof v);
  };
  return emit(value);
}

// ---------------------------------------------------------------------------

// Run the conformant implementation against rfc8785_testdata/, vendored
// unmodified from the specification author's own repository. Same job as
// check_official.py, so the JS and Python implementations are held to the
// same external standard.
function official() {
  const dir = path.join(__dirname, "rfc8785_testdata");
  let ins;
  try {
    ins = fs.readdirSync(dir).filter((f) => f.startsWith("in_")).sort();
  } catch {
    ins = [];
  }
  if (!ins.length) {
    process.stderr.write(`no test data found in ${dir}\n`);
    return 2;
  }

  let failed = 0;
  for (const f of ins) {
    const name = f.slice(3);
    const expected = fs.readFileSync(path.join(dir, "out_" + name), "utf8");
    let got;
    try {
      got = canonicalJcs(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
    } catch (exc) {
      failed++;
      process.stdout.write(`[FAIL] ${name.padEnd(18)} threw ${exc && exc.message}\n`);
      continue;
    }
    if (got === expected) {
      process.stdout.write(`[ok  ] ${name.padEnd(18)} ${Buffer.byteLength(expected)} bytes\n`);
      continue;
    }
    failed++;
    process.stdout.write(`[FAIL] ${name.padEnd(18)}\n`);
    for (let i = 0; i < Math.max(got.length, expected.length); i++) {
      if (got[i] !== expected[i]) {
        const lo = Math.max(0, i - 30);
        process.stdout.write(`         first difference at index ${i}\n`);
        process.stdout.write(`         ours: ...${got.slice(lo, i + 30)}\n`);
        process.stdout.write(`         spec: ...${expected.slice(lo, i + 30)}\n`);
        break;
      }
    }
  }
  process.stdout.write(`\nofficial RFC 8785 suite: ${ins.length - failed}/${ins.length} pass\n`);
  return failed ? 1 : 0;
}

function parseArgs(argv) {
  const args = { jcs: false, official: false, impl: null, func: "canonicalize" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--jcs") args.jcs = true;
    else if (a === "--official") args.official = true;
    else if (a === "--impl") args.impl = argv[++i];
    else if (a.startsWith("--impl=")) args.impl = a.slice(7);
    else if (a === "--func") args.func = argv[++i];
    else if (a.startsWith("--func=")) args.func = a.slice(7);
    else if (a === "-h" || a === "--help") args.help = true;
    else {
      process.stderr.write(`unknown argument: ${a}\n`);
      process.exit(2);
    }
  }
  return args;
}

function loadImpl(args) {
  if (args.impl) {
    const resolved = path.resolve(process.cwd(), args.impl);
    let mod = require(resolved);
    if (typeof mod === "function") return [mod, `${args.impl} (default export)`];
    if (mod && typeof mod[args.func] === "function") {
      return [mod[args.func], `${args.impl}:${args.func}`];
    }
    if (mod && mod.default) {
      const d = mod.default;
      if (typeof d === "function") return [d, `${args.impl} (default export)`];
      if (typeof d[args.func] === "function") return [d[args.func], `${args.impl}:${args.func}`];
    }
    process.stderr.write(`${args.impl} does not export a function named ${args.func}\n`);
    process.exit(2);
  }
  if (args.jcs) return [canonicalJcs, "canonicalJcs in check.js (conformant)"];
  return [naive, "JSON.stringify over recursively Object.keys().sort()ed objects"];
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      "usage: node check.js [--jcs|--official] [--impl ./path.js [--func name]]\n\n" +
        "  (default)              the hand-rolled JS approach\n" +
        "  --jcs                  the conformant implementation in this file\n" +
        "  --official             the conformant one against rfc8785_testdata/\n" +
        "  --impl ./path.js       your module exporting a canonicalize function\n" +
        "  --func name            export name to call (default: canonicalize)\n"
    );
    return 0;
  }
  if (args.official) return official();

  const [fn, label] = loadImpl(args);
  const corpus = JSON.parse(fs.readFileSync(CORPUS, "utf8"));

  process.stdout.write(`checking: ${label}\n\n`);
  let passed = 0;
  let failed = 0;
  for (const vec of corpus.vectors) {
    const want = vec.expected_canonical;
    let got;
    try {
      got = fn(vec.input);
      if (got instanceof Uint8Array) got = Buffer.from(got).toString("utf8");
    } catch (exc) {
      got = `<threw ${exc && exc.constructor ? exc.constructor.name : "Error"}: ${
        exc && exc.message
      }>`;
    }
    const ok = got === want;
    ok ? passed++ : failed++;
    process.stdout.write(`[${ok ? "ok  " : "FAIL"}] ${vec.name}\n`);
    if (!ok) {
      process.stdout.write(`         expected: ${want}\n`);
      process.stdout.write(`         got     : ${got}\n`);
      process.stdout.write(`         why     : ${vec.why_it_matters}\n`);
    }
  }
  process.stdout.write(`\n${passed} passed, ${failed} failed, ${corpus.vectors.length} total\n`);

  if (failed) {
    process.stdout.write(
      "\nA failure here means this canonicalizer is not RFC 8785 conformant.\n" +
        "Signatures it produces will not verify against an implementation that is.\n"
    );
  }

  // The corpus `why` strings describe the Python/Go failure modes. When
  // the default JS implementation fails, that is NOT why, and saying so
  // is the whole point of this file.
  if (!args.impl && !args.jcs) {
    process.stdout.write(
      "\nDiagnosis for JavaScript specifically\n" +
        "-------------------------------------\n" +
        "Note which vectors passed. Every number vector and every non-BMP key\n" +
        "vector passed, because .sort() already is UTF-16 code unit order and\n" +
        "String(n) already is ECMAScript Number::toString. The two divergences\n" +
        "this corpus was built to catch do not exist in JavaScript.\n\n" +
        "Any failure above is a third, JavaScript-only bug, and it is not in\n" +
        "the sort. It is in rebuilding the object afterwards. A key that looks\n" +
        "like an array index (\"1\") is an integer-indexed property, so the\n" +
        "object hoists it ahead of the others no matter what order you inserted\n" +
        "it in, and JSON.stringify emits that order:\n\n" +
        "    Object.keys(appendixVector).sort()\n" +
        '      -> ["\\r","1","","ö","€","😀","דּ"]   // correct UTF-16 order\n' +
        "    Object.keys(rebuiltObject)\n" +
        '      -> ["1","\\r","","ö","€","😀","דּ"]   // "1" jumped the queue\n\n' +
        "Fix: never round-trip through a plain object. Emit the JSON string\n" +
        "directly in sorted key order (or key a Map on the strings, and\n" +
        "serialize the Map). `node check.js --jcs` does that and passes 10/10.\n"
    );
  }

  return failed ? 1 : 0;
}

if (require.main === module) process.exit(main());

module.exports = { canonicalJcs, naive };
