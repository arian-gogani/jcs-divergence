// Verification of the canonical-json@0.4.0 RFC 8785 ordering defect.
//
// This does NOT execute the published package. Both functions below are
// faithful transcriptions of the published source, read in full from
// unpkg.com/canonical-json@0.4.0 and reproduced here so the defect can be
// confirmed from code that has been fully reviewed.
//
//   stringifyCopy  <- stringify-copy.js (reached by the default call)
//   walk           <- walk.js           (reached by hash() and the streaming API)
//
// Test data is cyberphone/json-canonicalization testdata (the RFC author's
// own corpus), vendored at ~/github/jcs-divergence/rfc8785_testdata/.

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// ---- transcription of stringify-copy.js (the default path) ----
function isObject(a) {
  return Object.prototype.toString.call(a) === '[object Object]'
}

function copyObjectWithSortedKeys(obj, cmp, seen) {
  if (isObject(obj)) {
    if (seen.has(obj)) throw new TypeError('Converting circular structure to JSON')
    seen.add(obj)
    const sorted = {}
    for (const key of Object.keys(obj).sort(cmp)) {
      sorted[key] = copyObjectWithSortedKeys(obj[key], cmp, seen)
    }
    seen.delete(obj)
    return sorted
  } else if (Array.isArray(obj)) {
    if (seen.has(obj)) throw new TypeError('Converting circular structure to JSON')
    seen.add(obj)
    const result = obj.map(item => copyObjectWithSortedKeys(item, cmp, seen))
    seen.delete(obj)
    return result
  }
  return obj
}

function stringifyCopy(value, keyCompare) {
  const cmp = typeof keyCompare === 'function' ? keyCompare : undefined
  return JSON.stringify(copyObjectWithSortedKeys(value, cmp, new Set()))
}

// ---- transcription of walk.js (the hash path) ----
const escapable = new RegExp('[\\\\\"\\u0000-\\u001f]', 'g')
const meta = { '\b':'\\b', '\t':'\\t', '\n':'\\n', '\f':'\\f', '\r':'\\r', '"':'\\"', '\\':'\\\\' }

function quote(str) {
  return '"' + str.replace(escapable, a => meta[a] || ('\\u' + ('0000' + a.charCodeAt(0).toString(16)).slice(-4))) + '"'
}

function isSkippable(v) {
  return v === undefined || typeof v === 'function' || typeof v === 'symbol'
}

function resolve(value, key) {
  if (value && typeof value === 'object' && typeof value.toJSON === 'function') {
    return value.toJSON(key)
  }
  return value
}

function emitValue(value, write, ctx) {
  if (value === null) { write('null'); return }
  switch (typeof value) {
    case 'string': write(quote(value)); return
    case 'number': write(isFinite(value) ? Object.is(value, -0) ? '0' : String(value) : 'null'); return
    case 'boolean': write(String(value)); return
    case 'undefined': case 'function': case 'symbol': return
    case 'bigint': throw new TypeError('Do not know how to serialize a BigInt')
    case 'object': break
    default: write(String(value)); return
  }
  if (ctx.seen.has(value)) throw new TypeError('Converting circular structure to JSON')
  ctx.seen.add(value)
  if (Array.isArray(value)) {
    write('[')
    for (let i = 0; i < value.length; i++) {
      if (i > 0) write(',')
      const item = resolve(value[i], String(i))
      if (isSkippable(item)) { write('null') } else { emitValue(item, write, ctx) }
    }
    write(']')
  } else {
    write('{')
    let first = true
    for (const k of Object.keys(value).sort(ctx.cmp)) {
      const v = resolve(value[k], k)
      if (isSkippable(v)) continue
      if (!first) write(',')
      write(quote(k))
      write(':')
      emitValue(v, write, ctx)
      first = false
    }
    write('}')
  }
  ctx.seen.delete(value)
}

function walk(value, write, keyCompare) {
  const ctx = { cmp: typeof keyCompare === 'function' ? keyCompare : undefined, seen: new Set() }
  emitValue(resolve(value, ''), write, ctx)
}

function walkToString(value) {
  let s = ''
  walk(value, c => s += c, undefined)
  return s
}

// ---- the test ----
const DIR = process.env.HOME + '/github/jcs-divergence/rfc8785_testdata/'
const CASES = ['weird', 'structures', 'values', 'unicode', 'french', 'arrays']

console.log('canonical-json@0.4.0 RFC 8785 conformance, official cyberphone corpus')
console.log('='.repeat(78))
console.log('  default path = stringify() with no replacer/space  -> stringifyCopy')
console.log('  hash path    = hash() / walk()                     -> walk')
console.log('')

let defaultPass = 0, walkPass = 0, agree = 0

for (const name of CASES) {
  const input = readFileSync(DIR + 'in_' + name + '.json', 'utf8')
  const expected = readFileSync(DIR + 'out_' + name + '.json', 'utf8').replace(/\n$/, '')
  const parsed = JSON.parse(input)

  const gotDefault = stringifyCopy(parsed, undefined)
  const gotWalk = walkToString(parsed)

  const dOk = gotDefault === expected
  const wOk = gotWalk === expected
  const same = gotDefault === gotWalk

  if (dOk) defaultPass++
  if (wOk) walkPass++
  if (same) agree++

  console.log(`${name.padEnd(12)} default: ${dOk ? 'PASS' : 'FAIL'}    walk/hash: ${wOk ? 'PASS' : 'FAIL'}    the two agree: ${same}`)
  if (!dOk) {
    console.log(`  expected: ${expected.slice(0, 120)}`)
    console.log(`  got:      ${gotDefault.slice(0, 120)}`)
  }
}

console.log('')
console.log(`default path (documented as RFC 8785 conformant): ${defaultPass}/${CASES.length}`)
console.log(`walk/hash path:                                   ${walkPass}/${CASES.length}`)
console.log(`cases where the two paths agree:                  ${agree}/${CASES.length}`)

// ---- the signer/verifier split, which is the dangerous consequence ----
console.log('')
console.log('Signer/verifier disagreement within the same package')
console.log('='.repeat(78))

const doc = { "2": "b", "10": "a", "name": "invoice" }
const viaHash = createHash('sha256').update(walkToString(doc)).digest('hex')
const viaStringify = createHash('sha256').update(stringifyCopy(doc, undefined)).digest('hex')

console.log(`document:            ${JSON.stringify(doc)}`)
console.log(`walk()/hash() bytes: ${walkToString(doc)}`)
console.log(`stringify() bytes:   ${stringifyCopy(doc, undefined)}`)
console.log(`sha256 via hash():   ${viaHash}`)
console.log(`sha256 via stringify(): ${viaStringify}`)
console.log(`digests match:       ${viaHash === viaStringify}`)
console.log('')
console.log('Both are documented as canonical. A signer using one and a verifier')
console.log('using the other will not agree on any document containing an')
console.log('integer-like key.')
