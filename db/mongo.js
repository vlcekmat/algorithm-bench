// A small MongoDB in the browser: collections of documents, the mongo shell's find / update / aggregate,
// query and update operators, aggregation pipelines (each stage's output is kept, to step through),
// indexes and explain() with COLLSCAN / IXSCAN plans and how many keys and documents were examined.
//
//   const m = new Mongo({ users: [{name: 'Ann', age: 31}] });
//   const out = m.run('db.users.find({age: {$gt: 30}}, {name: 1})');   // [{src, value, kind, ...}]

export class MongoError extends Error {}
const fail = m => { throw new MongoError(m); };

/* ---------------- values ---------------- */
let oidCounter = 0x100000;
export class ObjectId {
  constructor(h) { this.$oid = h ? String(h) : (Math.floor(Date.now() / 1000).toString(16).padStart(8, '0') + 'ab12cd' + (oidCounter++).toString(16).padStart(10, '0')).slice(0, 24); }
  toString() { return this.$oid; } toJSON() { return { $oid: this.$oid }; } valueOf() { return this.$oid; }
}
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof ObjectId) && !(v instanceof RegExp);
const isOpObj = v => isObj(v) && Object.keys(v).length > 0 && Object.keys(v).every(k => k[0] === '$');
export function clone(v) { if (Array.isArray(v)) return v.map(clone); if (v instanceof Date) return new Date(v); if (v instanceof ObjectId || v instanceof RegExp) return v; if (isObj(v)) { const o = {}; for (const k in v) o[k] = clone(v[k]); return o; } return v; }
// BSON comparison order: missing/null < numbers < strings < objects < arrays < ObjectId < booleans < dates < regex
const rank = v => v === undefined || v === null ? 1 : typeof v === 'number' ? 2 : typeof v === 'string' ? 3 : Array.isArray(v) ? 5 : v instanceof ObjectId ? 6 : typeof v === 'boolean' ? 7 : v instanceof Date ? 8 : v instanceof RegExp ? 9 : 4;
export function cmp(a, b) {
  const ra = rank(a), rb = rank(b); if (ra !== rb) return ra - rb;
  if (ra === 1) return 0;
  if (ra === 2 || ra === 7) return a < b ? -1 : a > b ? 1 : 0;
  if (ra === 8) return a.getTime() - b.getTime();
  if (ra === 3 || ra === 6) { a = String(a); b = String(b); return a < b ? -1 : a > b ? 1 : 0; }
  if (ra === 5) { for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; }
  if (ra === 4) { const ka = Object.keys(a), kb = Object.keys(b); for (let i = 0; i < Math.min(ka.length, kb.length); i++) { if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1; const c = cmp(a[ka[i]], b[kb[i]]); if (c) return c; } return ka.length - kb.length; }
  return String(a) < String(b) ? -1 : 1;
}
const eq = (a, b) => (a === undefined ? null : a) === (b === undefined ? null : b) || (rank(a) === rank(b) && cmp(a, b) === 0);
const typeName = v => v === null ? 'null' : v === undefined ? 'missing' : Array.isArray(v) ? 'array' : v instanceof Date ? 'date' : v instanceof ObjectId ? 'objectId' : v instanceof RegExp ? 'regex' : typeof v === 'number' ? (Number.isInteger(v) ? 'int' : 'double') : typeof v === 'boolean' ? 'bool' : typeof v === 'string' ? 'string' : 'object';

/* ---------------- paths ---------------- */
// every value a dotted path reaches; arrays on the way are walked into (the "multikey" rule)
function reach(doc, path) {
  const parts = path.split('.'); let cur = [doc];
  for (const p of parts) {
    const next = [];
    for (const v of cur) {
      if (Array.isArray(v)) { if (/^\d+$/.test(p) && v.length > +p) next.push(v[+p]); else for (const x of v) if (isObj(x) && p in x) next.push(x[p]); }
      else if (isObj(v) && p in v) next.push(v[p]);
    }
    cur = next;
  }
  return cur;
}
export function getPath(doc, path) { let v = doc; for (const p of path.split('.')) { if (v == null) return undefined; if (Array.isArray(v) && !/^\d+$/.test(p)) { const out = v.map(x => isObj(x) ? x[p] : undefined).filter(x => x !== undefined); return out; } v = v[p]; } return v; }
function setPath(doc, path, val) { const ps = path.split('.'); let o = doc; for (let i = 0; i < ps.length - 1; i++) { if (!isObj(o[ps[i]]) && !Array.isArray(o[ps[i]])) o[ps[i]] = {}; o = o[ps[i]]; } o[ps[ps.length - 1]] = val; }
function unsetPath(doc, path) { const ps = path.split('.'); let o = doc; for (let i = 0; i < ps.length - 1; i++) { o = o?.[ps[i]]; if (o == null) return; } delete o[ps[ps.length - 1]]; }

/* ---------------- query matching ---------------- */
export function matches(doc, q, vars) {
  if (!isObj(q)) fail('A filter must be an object like {age: {$gt: 30}}');
  for (const [k, cond] of Object.entries(q)) {
    if (k === '$and') { if (!cond.every(c => matches(doc, c, vars))) return false; continue; }
    if (k === '$or') { if (!cond.some(c => matches(doc, c, vars))) return false; continue; }
    if (k === '$nor') { if (cond.some(c => matches(doc, c, vars))) return false; continue; }
    if (k === '$expr') { if (!truthy(expr(cond, doc, vars))) return false; continue; }
    if (k === '$where') fail('$where is not supported: use $expr');
    if (k[0] === '$') fail(`Unknown top-level operator ${k}`);
    if (!fieldMatches(doc, k, cond)) return false;
  }
  return true;
}
function fieldMatches(doc, path, cond) {
  const vals = reach(doc, path);
  const cands = []; for (const v of vals) { cands.push(v); if (Array.isArray(v)) cands.push(...v); }
  if (cond instanceof RegExp) return cands.some(v => typeof v === 'string' && cond.test(v));
  if (!isOpObj(cond)) return cond === null ? (cands.length === 0 || cands.some(v => v === null)) : cands.some(v => eq(v, cond));
  for (const [op, a] of Object.entries(cond)) if (!opMatches(op, a, cands, vals, cond)) return false;
  return true;
}
function opMatches(op, a, cands, vals, all) {
  const cmpOp = f => cands.some(v => rank(v) === rank(a) && f(cmp(v, a)));
  switch (op) {
    case '$eq': return a === null ? cands.length === 0 || cands.some(v => v === null) : cands.some(v => eq(v, a));
    case '$ne': return !opMatches('$eq', a, cands, vals);
    case '$gt': return cmpOp(c => c > 0); case '$gte': return cmpOp(c => c >= 0);
    case '$lt': return cmpOp(c => c < 0); case '$lte': return cmpOp(c => c <= 0);
    case '$in': if (!Array.isArray(a)) fail('$in needs an array'); return a.some(x => x instanceof RegExp ? cands.some(v => typeof v === 'string' && x.test(v)) : opMatches('$eq', x, cands, vals));
    case '$nin': return !opMatches('$in', a, cands, vals);
    case '$exists': return a ? vals.length > 0 : vals.length === 0;
    case '$type': { const ts = Array.isArray(a) ? a : [a]; const al = { number: ['int', 'double'], int: ['int'], double: ['double'], long: ['int'], decimal: ['double'] };
      return cands.some(v => ts.some(t => (al[t] || [t]).includes(typeName(v)))); }
    case '$regex': { const re = a instanceof RegExp ? a : new RegExp(a, all.$options || ''); return cands.some(v => typeof v === 'string' && re.test(v)); }
    case '$options': return true;
    case '$size': return vals.some(v => Array.isArray(v) && v.length === a);
    case '$all': return vals.some(v => Array.isArray(v) && a.every(x => isOpObj(x) && x.$elemMatch ? v.some(e => elemOk(e, x.$elemMatch)) : v.some(e => eq(e, x))));
    case '$elemMatch': return vals.some(v => Array.isArray(v) && v.some(e => elemOk(e, a)));
    case '$not': return !(a instanceof RegExp ? cands.some(v => typeof v === 'string' && a.test(v)) : Object.entries(a).every(([o, x]) => opMatches(o, x, cands, vals, a)));
    case '$mod': return cands.some(v => typeof v === 'number' && v % a[0] === a[1]);
  }
  fail(`Unknown query operator ${op}`);
}
function elemOk(e, q) { if (isOpObj(q)) return Object.entries(q).every(([o, x]) => opMatches(o, x, [e], [e], q)); return isObj(e) && matches(e, q); }

/* ---------------- aggregation expressions ---------------- */
const truthy = v => !(v === false || v === null || v === undefined || v === 0);
const num = v => v === null || v === undefined ? null : Number(v);
export function expr(e, doc, vars = {}) {
  if (typeof e === 'string') {
    if (e.startsWith('$$')) { const [v, ...rest] = e.slice(2).split('.'); const base = v === 'ROOT' || v === 'CURRENT' ? vars.ROOT ?? doc : vars[v]; if (base === undefined && !(v in vars) && v !== 'ROOT' && v !== 'CURRENT') fail(`Unknown variable $$${v}`); return rest.length ? getPath(base, rest.join('.')) : base; }
    if (e[0] === '$') return getPath(doc, e.slice(1));
    return e;
  }
  if (Array.isArray(e)) return e.map(x => expr(x, doc, vars));
  if (!isObj(e)) return e;
  const keys = Object.keys(e);
  if (keys.length === 1 && keys[0][0] === '$') return op(keys[0], e[keys[0]], doc, vars);
  const o = {}; for (const k of keys) o[k] = expr(e[k], doc, vars); return o;
}
function op(name, a, doc, vars) {
  const E = x => expr(x, doc, vars); const args = () => (Array.isArray(a) ? a : [a]).map(E);
  switch (name) {
    case '$literal': return a;
    case '$add': { const v = args(); if (v.some(x => x == null)) return null; const d = v.find(x => x instanceof Date); const s = v.reduce((s, x) => s + (x instanceof Date ? x.getTime() : x), 0); return d ? new Date(s) : s; }
    case '$subtract': { const [x, y] = args(); if (x == null || y == null) return null; if (x instanceof Date && y instanceof Date) return x - y; if (x instanceof Date) return new Date(x.getTime() - y); return x - y; }
    case '$multiply': { const v = args(); return v.some(x => x == null) ? null : v.reduce((s, x) => s * x, 1); }
    case '$divide': { const [x, y] = args(); if (x == null || y == null) return null; if (y === 0) fail('$divide by zero'); return x / y; }
    case '$mod': { const [x, y] = args(); return x == null || y == null ? null : x % y; }
    case '$abs': return num(E(Array.isArray(a) ? a[0] : a)) == null ? null : Math.abs(E(Array.isArray(a) ? a[0] : a));
    case '$ceil': case '$floor': case '$sqrt': case '$exp': case '$ln': case '$log10': { const x = E(Array.isArray(a) ? a[0] : a); if (x == null) return null; return Math[{ $ceil: 'ceil', $floor: 'floor', $sqrt: 'sqrt', $exp: 'exp', $ln: 'log', $log10: 'log10' }[name]](x); }
    case '$pow': { const [x, y] = args(); return x == null || y == null ? null : Math.pow(x, y); }
    case '$round': case '$trunc': { const [x, p = 0] = args(); if (x == null) return null; const m = 10 ** p; return Math[name === '$round' ? 'round' : 'trunc'](x * m) / m; }
    case '$concat': { const v = args(); return v.some(x => x == null) ? null : v.join(''); }
    case '$toUpper': case '$toLower': { const s = E(Array.isArray(a) ? a[0] : a); return s == null ? '' : name === '$toUpper' ? String(s).toUpperCase() : String(s).toLowerCase(); }
    case '$substr': case '$substrCP': case '$substrBytes': { const [s, i, n] = args(); return s == null ? '' : String(s).substr(i, n < 0 ? undefined : n); }
    case '$strLenCP': case '$strLenBytes': return String(E(Array.isArray(a) ? a[0] : a) ?? '').length;
    case '$split': { const [s, d] = args(); return s == null ? null : String(s).split(d); }
    case '$trim': case '$ltrim': case '$rtrim': { const s = E(a.input); return s == null ? null : name === '$trim' ? String(s).trim() : name === '$ltrim' ? String(s).trimStart() : String(s).trimEnd(); }
    case '$indexOfCP': { const [s, t] = args(); return s == null ? null : String(s).indexOf(t); }
    case '$regexMatch': { const s = E(a.input); return typeof s === 'string' && (a.regex instanceof RegExp ? a.regex : new RegExp(a.regex, a.options || '')).test(s); }
    case '$eq': { const [x, y] = args(); return eq(x, y); } case '$ne': { const [x, y] = args(); return !eq(x, y); }
    case '$gt': { const [x, y] = args(); return cmp(x, y) > 0; } case '$gte': { const [x, y] = args(); return cmp(x, y) >= 0; }
    case '$lt': { const [x, y] = args(); return cmp(x, y) < 0; } case '$lte': { const [x, y] = args(); return cmp(x, y) <= 0; }
    case '$cmp': { const [x, y] = args(); return Math.sign(cmp(x, y)); }
    case '$and': return args().every(truthy); case '$or': return args().some(truthy); case '$not': return !truthy(args()[0]);
    case '$cond': { const [c, t, f] = Array.isArray(a) ? a : [a.if, a.then, a.else]; return truthy(E(c)) ? E(t) : E(f); }
    case '$ifNull': { const v = Array.isArray(a) ? a : [a]; for (const x of v) { const r = E(x); if (r !== null && r !== undefined) return r; } return null; }
    case '$switch': { for (const b of a.branches) if (truthy(E(b.case))) return E(b.then); if ('default' in a) return E(a.default); fail('$switch: no branch matched and there is no default'); }
    case '$size': { const v = E(Array.isArray(a) ? a[0] : a); if (!Array.isArray(v)) fail('$size needs an array, got ' + typeName(v)); return v.length; }
    case '$arrayElemAt': { const [arr, i] = args(); if (!Array.isArray(arr)) return null; return arr[i < 0 ? arr.length + i : i]; }
    case '$first': case '$last': { const v = E(Array.isArray(a) ? a[0] : a); return Array.isArray(v) ? v[name === '$first' ? 0 : v.length - 1] : v; }
    case '$in': { const [x, arr] = args(); if (!Array.isArray(arr)) fail('$in (aggregation) needs an array as its second argument'); return arr.some(y => eq(x, y)); }
    case '$slice': { const [arr, n, m] = args(); if (!Array.isArray(arr)) return null; return m === undefined ? (n < 0 ? arr.slice(n) : arr.slice(0, n)) : arr.slice(n, n + m); }
    case '$concatArrays': { const v = args(); return v.some(x => x == null) ? null : [].concat(...v); }
    case '$reverseArray': { const v = E(Array.isArray(a) ? a[0] : a); return Array.isArray(v) ? v.slice().reverse() : null; }
    case '$isArray': return Array.isArray(E(Array.isArray(a) ? a[0] : a));
    case '$filter': { const arr = E(a.input); const as = a.as || 'this'; if (!Array.isArray(arr)) return null; return arr.filter(x => truthy(expr(a.cond, doc, { ...vars, [as]: x }))); }
    case '$map': { const arr = E(a.input); const as = a.as || 'this'; if (!Array.isArray(arr)) return null; return arr.map(x => expr(a.in, doc, { ...vars, [as]: x })); }
    case '$reduce': { const arr = E(a.input); let acc = E(a.initialValue); if (!Array.isArray(arr)) return null; for (const x of arr) acc = expr(a.in, doc, { ...vars, value: acc, this: x }); return acc; }
    case '$sum': case '$avg': case '$min': case '$max': {
      let v = args(); if (v.length === 1 && Array.isArray(v[0])) v = v[0];
      const ns = v.filter(x => typeof x === 'number');
      if (name === '$sum') return ns.reduce((s, x) => s + x, 0);
      if (name === '$avg') return ns.length ? ns.reduce((s, x) => s + x, 0) / ns.length : null;
      const vs = v.filter(x => x != null); if (!vs.length) return null; return vs.reduce((m, x) => (name === '$min' ? cmp(x, m) < 0 : cmp(x, m) > 0) ? x : m);
    }
    case '$mergeObjects': return Object.assign({}, ...args().filter(isObj));
    case '$objectToArray': { const o = E(a); return isObj(o) ? Object.entries(o).map(([k, v]) => ({ k, v })) : null; }
    case '$arrayToObject': { const arr = E(Array.isArray(a) && a.length === 1 ? a[0] : a); return Object.fromEntries(arr.map(x => Array.isArray(x) ? x : [x.k, x.v])); }
    case '$toString': { const v = E(a); return v == null ? null : v instanceof Date ? v.toISOString() : String(v); }
    case '$toInt': case '$toLong': { const v = E(a); return v == null ? null : Math.trunc(Number(v)); }
    case '$toDouble': case '$toDecimal': { const v = E(a); return v == null ? null : Number(v); }
    case '$toBool': return truthy(E(a));
    case '$toDate': { const v = E(a); return v == null ? null : new Date(v); }
    case '$type': return typeName(E(a));
    case '$year': case '$month': case '$dayOfMonth': case '$dayOfWeek': case '$hour': { const d = E(a.date ?? a); if (!(d instanceof Date)) return null;
      return { $year: d.getUTCFullYear(), $month: d.getUTCMonth() + 1, $dayOfMonth: d.getUTCDate(), $dayOfWeek: d.getUTCDay() + 1, $hour: d.getUTCHours() }[name]; }
    case '$dateToString': { const d = E(a.date); if (!(d instanceof Date)) return null; const p = (n, w = 2) => String(n).padStart(w, '0');
      return (a.format || '%Y-%m-%dT%H:%M:%S.%LZ').replace(/%Y/g, d.getUTCFullYear()).replace(/%m/g, p(d.getUTCMonth() + 1)).replace(/%d/g, p(d.getUTCDate())).replace(/%H/g, p(d.getUTCHours())).replace(/%M/g, p(d.getUTCMinutes())).replace(/%S/g, p(d.getUTCSeconds())).replace(/%L/g, p(d.getUTCMilliseconds(), 3)); }
    case '$let': { const nv = { ...vars }; for (const [k, v] of Object.entries(a.vars)) nv[k] = E(v); return expr(a.in, doc, nv); }
  }
  fail(`Unknown expression operator ${name}`);
}

/* ---------------- projection, sort, update ---------------- */
function project(doc, proj, vars) {
  if (!proj || !Object.keys(proj).length) return doc;
  const entries = Object.entries(proj);
  const isIncl = ([k, v]) => k !== '_id' && (v === 1 || v === true || (typeof v !== 'number' && typeof v !== 'boolean'));
  const incl = entries.some(isIncl);
  const exclOthers = entries.some(([k, v]) => k !== '_id' && (v === 0 || v === false));
  if (incl && exclOthers) fail('A projection cannot mix including and excluding fields (except _id: 0)');
  if (!incl) { const out = clone(doc); for (const [k] of entries) unsetPath(out, k); return out; }
  const out = {}; if (proj._id !== 0 && proj._id !== false && doc._id !== undefined) out._id = doc._id;
  for (const [k, v] of entries) { if (k === '_id') { if (v !== 0 && v !== false && v !== 1 && v !== true) out._id = expr(v, doc, vars); continue; }
    if (v === 1 || v === true) { const val = getPath(doc, k); if (val !== undefined) setPath(out, k, clone(val)); }
    else if (isObj(v) && v.$slice !== undefined) { const arr = getPath(doc, k); if (Array.isArray(arr)) setPath(out, k, op('$slice', [arr, ...(Array.isArray(v.$slice) ? v.$slice : [v.$slice])], doc, vars)); }
    else if (isObj(v) && v.$elemMatch) { const arr = getPath(doc, k); const hit = Array.isArray(arr) && arr.find(e => elemOk(e, v.$elemMatch)); if (hit) setPath(out, k, [hit]); }
    else setPath(out, k, expr(v, doc, vars)); }
  return out;
}
function sortDocs(docs, spec) {
  const ks = Object.entries(spec);
  const key = (d, k, dir) => { const vs = reach(d, k).flatMap(v => Array.isArray(v) ? (v.length ? v : [undefined]) : [v]); if (!vs.length) return undefined;
    return vs.reduce((m, v) => (dir > 0 ? cmp(v, m) < 0 : cmp(v, m) > 0) ? v : m); };
  return docs.map((d, i) => ({ d, i })).sort((x, y) => { for (const [k, dir] of ks) { const c = cmp(key(x.d, k, dir), key(y.d, k, dir)); if (c) return dir < 0 ? -c : c; } return x.i - y.i; }).map(o => o.d);
}
function applyUpdate(doc, u, isInsert) {
  for (const [opn, spec] of Object.entries(u)) {
    if (opn[0] !== '$') fail('An update needs operators like {$set: {...}}; to replace the whole document use replaceOne');
    for (const [path, v] of Object.entries(spec)) {
      const cur = getPath(doc, path);
      switch (opn) {
        case '$set': setPath(doc, path, clone(v)); break;
        case '$setOnInsert': if (isInsert) setPath(doc, path, clone(v)); break;
        case '$unset': unsetPath(doc, path); break;
        case '$inc': if (cur != null && typeof cur !== 'number') fail(`$inc: ${path} is not a number`); setPath(doc, path, (cur || 0) + v); break;
        case '$mul': setPath(doc, path, (cur || 0) * v); break;
        case '$min': if (cur === undefined || cmp(v, cur) < 0) setPath(doc, path, v); break;
        case '$max': if (cur === undefined || cmp(v, cur) > 0) setPath(doc, path, v); break;
        case '$rename': if (cur !== undefined) { unsetPath(doc, path); setPath(doc, v, cur); } break;
        case '$currentDate': setPath(doc, path, new Date()); break;
        case '$push': case '$addToSet': {
          const arr = cur === undefined ? [] : cur; if (!Array.isArray(arr)) fail(`${opn}: ${path} is not an array`);
          let items = isObj(v) && v.$each ? v.$each : [v];
          for (const it of items) if (opn === '$push' || !arr.some(x => eq(x, it))) arr.push(clone(it));
          if (isObj(v) && v.$sort !== undefined) { const s = isObj(v.$sort) ? sortDocs(arr, v.$sort) : arr.sort((a, b) => v.$sort * cmp(a, b)); arr.splice(0, arr.length, ...s); }
          if (isObj(v) && v.$slice !== undefined) { const s = v.$slice < 0 ? arr.slice(v.$slice) : arr.slice(0, v.$slice); arr.splice(0, arr.length, ...s); }
          setPath(doc, path, arr); break; }
        case '$pull': { if (!Array.isArray(cur)) break; setPath(doc, path, cur.filter(x => !(isObj(v) ? (isOpObj(v) ? Object.entries(v).every(([o, a]) => opMatches(o, a, [x], [x], v)) : isObj(x) && matches(x, v)) : eq(x, v)))); break; }
        case '$pullAll': if (Array.isArray(cur)) setPath(doc, path, cur.filter(x => !v.some(y => eq(x, y)))); break;
        case '$pop': if (Array.isArray(cur)) { v < 0 ? cur.shift() : cur.pop(); } break;
        default: fail(`Unknown update operator ${opn}`);
      }
    }
  }
}

/* ---------------- collections ---------------- */
class Cursor {
  constructor(coll, filter, proj) { this.coll = coll; this.filter = filter || {}; this.proj = proj; this.sortSpec = null; this.n = null; this.skipN = 0; }
  sort(s) { this.sortSpec = s; return this; } limit(n) { this.n = n; return this; } skip(n) { this.skipN = n; return this; }
  project(p) { this.proj = p; return this; } hint() { return this; } pretty() { return this; } batchSize() { return this; }
  toArray() { return this.exec().docs; }
  count() { return this.exec(true).docs.length; } size() { return this.toArray().length; }
  forEach(f) { this.toArray().forEach(f); } map(f) { return this.toArray().map(f); }
  itcount() { return this.toArray().length; }
  explain(mode) { return this.exec(false, true).explain; }
  exec(countOnly, wantExplain) {
    const c = this.coll; const plan = c.planFor(this.filter, this.sortSpec);
    let docs = plan.candidates.filter(d => matches(d, this.filter));
    const nMatched = docs.length;
    if (this.sortSpec && !plan.sortedByIndex) docs = sortDocs(docs, this.sortSpec);
    else if (this.sortSpec) docs = sortDocs(docs, this.sortSpec);   // the index order, same result
    if (!countOnly) { docs = docs.slice(this.skipN, this.n ? this.skipN + Math.abs(this.n) : undefined); docs = docs.map(d => project(clone(d), this.proj)); }
    const explain = wantExplain ? c.explainOut(plan, this, nMatched, docs.length) : null;
    return { docs, explain };
  }
}
class AggResult { constructor(docs, stages) { this.docs = docs; this.stages = stages; } toArray() { return this.docs; } forEach(f) { this.docs.forEach(f); } map(f) { return this.docs.map(f); } explain() { return { stages: this.stages.map(s => ({ stage: s.name, nReturned: s.out.length })) }; } }
class Collection {
  constructor(m, name) { this.m = m; this.name = name; }
  get docs() { if (!this.m.data[this.name]) this.m.data[this.name] = []; return this.m.data[this.name]; }
  get indexes() { return this.m.indexes[this.name] || (this.m.indexes[this.name] = [{ name: '_id_', key: { _id: 1 }, unique: true }]); }
  find(f, p) { return new Cursor(this, f, p); }
  findOne(f, p) { return this.find(f, p).limit(1).toArray()[0] ?? null; }
  countDocuments(f) { return this.find(f).count(); } count(f) { return this.countDocuments(f); }
  estimatedDocumentCount() { return this.docs.length; }
  distinct(field, f) { const out = []; for (const d of this.docs.filter(d => matches(d, f || {}))) for (let v of reach(d, field)) for (const x of Array.isArray(v) ? v : [v]) if (!out.some(y => eq(x, y))) out.push(x); return out.sort(cmp); }
  checkUnique(doc, skip) { for (const ix of this.indexes) { if (!ix.unique) continue; const ks = Object.keys(ix.key); const val = ks.map(k => getPath(doc, k));
    if (this.docs.some(d => d !== skip && ks.every((k, i) => eq(getPath(d, k), val[i])))) fail(`E11000 duplicate key error: index ${ix.name} dup key { ${ks.map((k, i) => k + ': ' + show(val[i])).join(', ')} }`); } }
  insertOne(d) { if (!isObj(d)) fail('insertOne needs a document'); const doc = clone(d); if (doc._id === undefined) doc._id = new ObjectId();
    const ordered = { _id: doc._id, ...doc }; this.checkUnique(ordered); this.docs.push(ordered); return { acknowledged: true, insertedId: ordered._id }; }
  insertMany(ds) { if (!Array.isArray(ds)) fail('insertMany needs an array'); const ids = ds.map(d => this.insertOne(d).insertedId); return { acknowledged: true, insertedIds: ids }; }
  insert(d) { return Array.isArray(d) ? this.insertMany(d) : this.insertOne(d); }
  update(f, u, o = {}) { return o.multi ? this.updateMany(f, u, o) : this.updateOne(f, u, o); }
  updateOne(f, u, o = {}) { return this.upd(f, u, o, false); }
  updateMany(f, u, o = {}) { return this.upd(f, u, o, true); }
  upd(f, u, o, many) {
    if (Array.isArray(u)) fail('Pipeline updates are not supported here; use update operators');
    const hits = this.docs.filter(d => matches(d, f)); const targets = many ? hits : hits.slice(0, 1); let modified = 0;
    for (const d of targets) { const before = JSON.stringify(d); const nd = clone(d); applyUpdate(nd, u); if (nd._id !== d._id && !eq(nd._id, d._id)) fail('The _id field cannot be changed'); this.checkUnique(nd, d);
      if (JSON.stringify(nd) !== before) { modified++; for (const k of Object.keys(d)) delete d[k]; Object.assign(d, nd); } }
    if (!hits.length && o.upsert) { const base = {}; for (const [k, v] of Object.entries(f)) if (k[0] !== '$' && !isOpObj(v)) setPath(base, k, clone(v)); applyUpdate(base, u, true); const r = this.insertOne(base); return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId: r.insertedId }; }
    return { acknowledged: true, matchedCount: targets.length, modifiedCount: modified };
  }
  replaceOne(f, r, o = {}) { if (Object.keys(r).some(k => k[0] === '$')) fail('replaceOne takes a whole document, not operators'); const d = this.docs.find(x => matches(x, f));
    if (!d) { if (o.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId: this.insertOne(r).insertedId }; return { acknowledged: true, matchedCount: 0, modifiedCount: 0 }; }
    const id = d._id; for (const k of Object.keys(d)) delete d[k]; Object.assign(d, { _id: id, ...clone(r) }); return { acknowledged: true, matchedCount: 1, modifiedCount: 1 }; }
  findOneAndUpdate(f, u, o = {}) { const d = this.docs.find(x => matches(x, f)); const before = d ? clone(d) : null; this.updateOne(f, u, o); return o.returnNewDocument || o.returnDocument === 'after' ? this.findOne(d ? { _id: d._id } : f) : before; }
  deleteOne(f) { const i = this.docs.findIndex(d => matches(d, f || {})); if (i >= 0) this.docs.splice(i, 1); return { acknowledged: true, deletedCount: i >= 0 ? 1 : 0 }; }
  deleteMany(f) { const keep = this.docs.filter(d => !matches(d, f || {})); const n = this.docs.length - keep.length; this.m.data[this.name] = keep; return { acknowledged: true, deletedCount: n }; }
  remove(f) { return this.deleteMany(f); }
  drop() { delete this.m.data[this.name]; delete this.m.indexes[this.name]; return true; }
  createIndex(key, o = {}) { const name = o.name || Object.entries(key).map(([k, v]) => k + '_' + v).join('_');
    if (!this.indexes.some(i => i.name === name)) { const ix = { name, key, unique: !!o.unique }; if (ix.unique) { const seen = []; for (const d of this.docs) { const v = Object.keys(key).map(k => getPath(d, k)); if (seen.some(s => eq(s, v))) fail(`Cannot create unique index ${name}: duplicate values exist`); seen.push(v); } } this.indexes.push(ix); }
    return name; }
  ensureIndex(k, o) { return this.createIndex(k, o); }
  getIndexes() { return this.indexes.map(i => ({ v: 2, key: i.key, name: i.name, ...(i.unique && i.name !== '_id_' ? { unique: true } : {}) })); }
  dropIndex(n) { const name = typeof n === 'string' ? n : Object.entries(n).map(([k, v]) => k + '_' + v).join('_'); this.m.indexes[this.name] = this.indexes.filter(i => i.name !== name || name === '_id_'); return { ok: 1 }; }
  aggregate(pipeline) { if (!Array.isArray(pipeline)) pipeline = [...arguments]; const r = this.m.pipeline(this.docs, pipeline, this); return new AggResult(r.docs, r.stages); }

  // which plan find() would use: an index whose first field the filter or the sort names, else a collection scan
  planFor(filter, sortSpec) {
    const all = this.docs; const plans = [];
    for (const ix of this.indexes) {
      const f = Object.keys(ix.key)[0]; const c = filter[f]; let bounds = null;
      if (c !== undefined) {
        if (!isOpObj(c) && !(c instanceof RegExp)) bounds = { eq: c };
        else if (isOpObj(c)) { const b = {}; for (const [o, v] of Object.entries(c)) { if (['$gt', '$gte', '$lt', '$lte', '$eq'].includes(o)) b[o] = v; if (o === '$in') b.$in = v; } if (Object.keys(b).length) bounds = b; }
      }
      const sortHit = sortSpec && Object.keys(sortSpec)[0] === f;
      if (!bounds && !sortHit) continue;
      const keys = []; for (const d of all) { for (let v of reach(d, f)) for (const x of (Array.isArray(v) ? v : [v])) keys.push({ v: x, d }); if (!reach(d, f).length) keys.push({ v: null, d }); }
      const inB = v => !bounds ? true : bounds.eq !== undefined ? eq(v, bounds.eq) : bounds.$in ? bounds.$in.some(x => eq(v, x)) :
        Object.entries(bounds).every(([o, x]) => rank(v) === rank(x) && ({ $gt: cmp(v, x) > 0, $gte: cmp(v, x) >= 0, $lt: cmp(v, x) < 0, $lte: cmp(v, x) <= 0, $eq: eq(v, x) })[o]);
      const hit = keys.filter(k => inB(k.v)); const cands = [...new Set(hit.map(k => k.d))];
      plans.push({ ix, field: f, bounds, keysExamined: hit.length + (bounds && bounds.eq === undefined ? 1 : 0), candidates: cands, sortedByIndex: !!sortHit, score: cands.length - (sortHit ? 0.5 : 0) });
    }
    plans.sort((a, b) => a.score - b.score);
    const coll = { ix: null, candidates: all, keysExamined: 0, sortedByIndex: false };
    const best = plans[0] && plans[0].candidates.length <= all.length ? plans[0] : coll;
    return { ...best, rejected: plans.filter(p => p !== best).map(p => p.ix.name).concat(best === coll ? [] : []), collSize: all.length, filterRest: filter };
  }
  explainOut(plan, cur, nMatched, nReturned) {
    const filter = cur.filter;
    let stage;
    if (!plan.ix) stage = { stage: 'COLLSCAN', filter, direction: 'forward', docsExamined: plan.candidates.length };
    else { const rest = { ...filter }; delete rest[plan.field];
      stage = { stage: 'FETCH', ...(Object.keys(rest).length ? { filter: rest } : {}), docsExamined: plan.candidates.length,
        inputStage: { stage: 'IXSCAN', keyPattern: plan.ix.key, indexName: plan.ix.name, indexBounds: { [plan.field]: boundsStr(plan.bounds) }, keysExamined: plan.keysExamined } }; }
    if (cur.sortSpec && !plan.sortedByIndex) stage = { stage: 'SORT', sortPattern: cur.sortSpec, memUsage: 'in memory', inputStage: stage };
    if (cur.skipN) stage = { stage: 'SKIP', skipAmount: cur.skipN, inputStage: stage };
    if (cur.n) stage = { stage: 'LIMIT', limitAmount: cur.n, inputStage: stage };
    if (cur.proj) stage = { stage: 'PROJECTION', transformBy: cur.proj, inputStage: stage };
    return { queryPlanner: { namespace: 'test.' + this.name, parsedQuery: filter, winningPlan: stage, rejectedPlans: plan.rejected.map(n => ({ indexName: n })) },
      executionStats: { nReturned, totalKeysExamined: plan.ix ? plan.keysExamined : 0, totalDocsExamined: plan.candidates.length, collectionSize: plan.collSize, matched: nMatched } };
  }
}
function boundsStr(b) { if (!b) return '[MinKey, MaxKey]'; if (b.eq !== undefined) return `[${show(b.eq)}, ${show(b.eq)}]`; if (b.$in) return b.$in.map(v => `[${show(v)}, ${show(v)}]`).join(', ');
  const lo = b.$gt !== undefined ? '(' + show(b.$gt) : b.$gte !== undefined ? '[' + show(b.$gte) : '[MinKey'; const hi = b.$lt !== undefined ? show(b.$lt) + ')' : b.$lte !== undefined ? show(b.$lte) + ']' : 'MaxKey]'; return lo + ', ' + hi; }

/* ---------------- the database and the shell ---------------- */
export class Mongo {
  constructor(data = {}) { this.data = {}; for (const [k, v] of Object.entries(data)) { if (!Array.isArray(v)) fail(`Collection ${k} must be an array of documents`); this.data[k] = v.map(d => { const o = clone(d); return o._id === undefined ? { _id: new ObjectId(), ...o } : o; }); } this.indexes = {}; }
  coll(name) { return new Collection(this, name); }
  dbProxy() {
    const m = this;
    const base = { getCollection: n => m.coll(n), getCollectionNames: () => Object.keys(m.data).sort(), createCollection: n => { m.data[n] = m.data[n] || []; return { ok: 1 }; }, dropDatabase: () => { m.data = {}; return { ok: 1 }; }, getName: () => 'test', stats: () => ({ collections: Object.keys(m.data).length, objects: Object.values(m.data).reduce((s, c) => s + c.length, 0) }) };
    return new Proxy(base, { get: (t, k) => typeof k !== 'string' ? undefined : k in t ? t[k] : m.coll(k) });
  }
  pipeline(input, pipeline, coll) {
    let docs = input.map(clone); const stages = [];
    for (const st of pipeline) {
      const keys = Object.keys(st); if (keys.length !== 1) fail('Each pipeline stage is an object with one key, like {$match: {...}}');
      const name = keys[0], a = st[name]; const before = docs.length;
      switch (name) {
        case '$match': docs = docs.filter(d => matches(d, a)); break;
        case '$project': docs = docs.map(d => project(d, a, { ROOT: d })); break;
        case '$addFields': case '$set': docs = docs.map(d => { const o = clone(d); for (const [k, v] of Object.entries(a)) setPath(o, k, expr(v, d, { ROOT: d })); return o; }); break;
        case '$unset': docs = docs.map(d => { const o = clone(d); for (const k of (Array.isArray(a) ? a : [a])) unsetPath(o, k); return o; }); break;
        case '$sort': docs = sortDocs(docs, a); break;
        case '$limit': docs = docs.slice(0, a); break;
        case '$skip': docs = docs.slice(a); break;
        case '$count': docs = docs.length ? [{ [a]: docs.length }] : []; break;
        case '$sample': docs = docs.map(d => [Math.random(), d]).sort((x, y) => x[0] - y[0]).slice(0, a.size).map(x => x[1]); break;
        case '$replaceRoot': case '$replaceWith': docs = docs.map(d => { const r = expr(name === '$replaceRoot' ? a.newRoot : a, d, { ROOT: d }); if (!isObj(r)) fail(`${name} needs a document, got ${typeName(r)}`); return r; }); break;
        case '$unwind': { const o = typeof a === 'string' ? { path: a } : a; const p = o.path.replace(/^\$/, ''); const out = [];
          for (const d of docs) { const v = getPath(d, p);
            if (Array.isArray(v) && v.length) v.forEach((x, i) => { const c = clone(d); setPath(c, p, clone(x)); if (o.includeArrayIndex) c[o.includeArrayIndex] = i; out.push(c); });
            else if (o.preserveNullAndEmptyArrays) { const c = clone(d); if (Array.isArray(v)) unsetPath(c, p); if (o.includeArrayIndex) c[o.includeArrayIndex] = null; out.push(c); }
            else if (v !== undefined && v !== null && !Array.isArray(v)) out.push(clone(d)); }
          docs = out; break; }
        case '$group': {
          if (!('_id' in a)) fail('$group needs an _id (use _id: null for one group over everything)');
          const groups = new Map();
          for (const d of docs) { const id = expr(a._id, d, { ROOT: d }); const k = JSON.stringify(id ?? null); if (!groups.has(k)) groups.set(k, { id: id === undefined ? null : id, docs: [] }); groups.get(k).docs.push(d); }
          docs = [...groups.values()].map(g => { const o = { _id: g.id }; for (const [f, acc] of Object.entries(a)) if (f !== '_id') o[f] = accumulate(acc, g.docs); return o; });
          break; }
        case '$sortByCount': { const r = this.pipeline(docs, [{ $group: { _id: a, count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }]); docs = r.docs; break; }
        case '$lookup': {
          const from = this.data[a.from] || [];
          docs = docs.map(d => { const o = clone(d);
            let hits;
            if (a.pipeline) { const vars = {}; for (const [k, v] of Object.entries(a.let || {})) vars[k] = expr(v, d, { ROOT: d });
              let base = from; if (a.localField) { const lv = reach(d, a.localField).flatMap(v => Array.isArray(v) ? v : [v]); base = from.filter(f => reach(f, a.foreignField).flatMap(v => Array.isArray(v) ? v : [v]).some(x => lv.some(y => eq(x, y)))); }
              hits = this.pipeline(base, a.pipeline.map(s => s.$match && s.$match.$expr ? { $match: { $expr: bindVars(s.$match.$expr, vars) } } : s)).docs; }
            else { const lv = reach(d, a.localField).flatMap(v => Array.isArray(v) ? v : [v]); if (!lv.length) lv.push(null);
              hits = from.filter(f => { const fv = reach(f, a.foreignField).flatMap(v => Array.isArray(v) ? v : [v]); if (!fv.length) fv.push(null); return fv.some(x => lv.some(y => eq(x, y))); }).map(clone); }
            setPath(o, a.as, hits); return o; });
          break; }
        case '$facet': { const o = {}; for (const [k, p] of Object.entries(a)) o[k] = this.pipeline(docs, p).docs; docs = [o]; break; }
        case '$bucket': { const b = a.boundaries; const out = b.slice(0, -1).map((lo, i) => ({ _id: lo, docs: [] })); const other = { _id: a.default, docs: [] };
          for (const d of docs) { const v = expr(a.groupBy, d); const i = b.findIndex((lo, j) => j < b.length - 1 && cmp(v, lo) >= 0 && cmp(v, b[j + 1]) < 0); if (i >= 0) out[i].docs.push(d); else if ('default' in a) other.docs.push(d); else fail(`$bucket: ${show(v)} is outside the boundaries and there is no default`); }
          const outp = a.output || { count: { $sum: 1 } }; docs = [...out, ...(other.docs.length ? [other] : [])].filter(g => g.docs.length).map(g => { const o = { _id: g._id }; for (const [f, acc] of Object.entries(outp)) o[f] = accumulate(acc, g.docs); return o; }); break; }
        case '$out': case '$merge': { const target = typeof a === 'string' ? a : a.into || a.coll; this.data[target] = docs.map(clone); break; }
        default: fail(`Unknown pipeline stage ${name}`);
      }
      stages.push({ name, spec: a, in: before, out: docs.map(clone) });
    }
    return { docs, stages };
  }
  // run shell code: every top-level expression's value becomes one output
  run(code) {
    const outs = []; const self = this;
    const stmts = splitStatements(code);
    const ctx = { db: this.dbProxy(), ObjectId: h => new ObjectId(h), ISODate: s => new Date(s ?? Date.now()), Date, NumberInt: Number, NumberLong: Number, NumberDecimal: Number,
      print: (...a) => outs.push({ kind: 'print', value: a.map(x => typeof x === 'string' ? x : show(x)).join(' ') }),
      printjson: x => outs.push({ kind: 'value', value: x }) };
    ctx.console = { log: ctx.print };
    const body = stmts.map((s, i) => {
      const t = s.text.trim();
      if (/^show\s+(collections|tables)\b/.test(t)) return `__out(db.getCollectionNames(), ${i});`;
      if (/^show\s+dbs\b/.test(t)) return `__out(['test'], ${i});`;
      if (/^use\s+\w+/.test(t)) return `__out('switched to db (there is one database here: test)', ${i});`;
      if (/^(const|let|var|function|if|for|while|do|try|class|\{|return)\b/.test(t)) return t + ';';
      return `__out((${t}\n), ${i});`;
    }).join('\n');
    let fn;
    try { fn = new Function(...Object.keys(ctx), '__out', '"use strict";\n' + body); }
    catch (e) { return [{ kind: 'error', msg: 'Syntax error: ' + e.message }]; }
    try {
      fn(...Object.values(ctx), (v, i) => {
        const src = stmts[i].text.trim();
        if (v instanceof Cursor) { const r = v.exec(); outs.push({ kind: 'docs', src, value: r.docs }); }
        else if (v instanceof AggResult) outs.push({ kind: 'pipeline', src, value: v.docs, stages: v.stages });
        else if (v && v.queryPlanner) outs.push({ kind: 'explain', src, value: v });
        else outs.push({ kind: 'value', src, value: v });
      });
    } catch (e) { outs.push({ kind: 'error', msg: e instanceof MongoError ? e.message : (e.name === 'TypeError' ? 'TypeError: ' + e.message : e.message) }); if (!(e instanceof MongoError) && !(e instanceof TypeError) && !(e instanceof ReferenceError) && !(e instanceof SyntaxError)) console.error(e); }
    return outs;
  }
}
function bindVars(e, vars) { if (typeof e === 'string' && e.startsWith('$$')) { const [v, ...r] = e.slice(2).split('.'); if (v in vars) return { $literal: r.length ? getPath(vars[v], r.join('.')) : vars[v] }; return e; }
  if (Array.isArray(e)) return e.map(x => bindVars(x, vars)); if (isObj(e)) { const o = {}; for (const k in e) o[k] = bindVars(e[k], vars); return o; } return e; }
function accumulate(acc, docs) {
  const [op, a] = Object.entries(acc)[0] || [];
  const vals = () => docs.map(d => expr(a, d, { ROOT: d }));
  switch (op) {
    case '$sum': return vals().reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);
    case '$avg': { const ns = vals().filter(v => typeof v === 'number'); return ns.length ? ns.reduce((s, v) => s + v, 0) / ns.length : null; }
    case '$min': { const vs = vals().filter(v => v != null); return vs.length ? vs.reduce((m, v) => cmp(v, m) < 0 ? v : m) : null; }
    case '$max': { const vs = vals().filter(v => v != null); return vs.length ? vs.reduce((m, v) => cmp(v, m) > 0 ? v : m) : null; }
    case '$push': return vals();
    case '$addToSet': { const out = []; for (const v of vals()) if (!out.some(x => eq(x, v))) out.push(v); return out; }
    case '$first': return docs.length ? expr(a, docs[0], { ROOT: docs[0] }) : null;
    case '$last': return docs.length ? expr(a, docs[docs.length - 1], { ROOT: docs[docs.length - 1] }) : null;
    case '$count': return docs.length;
    case '$stdDevPop': case '$stdDevSamp': { const ns = vals().filter(v => typeof v === 'number'); const n = ns.length; if (n < (op === '$stdDevSamp' ? 2 : 1)) return null; const m = ns.reduce((s, v) => s + v, 0) / n; return Math.sqrt(ns.reduce((s, v) => s + (v - m) ** 2, 0) / (op === '$stdDevSamp' ? n - 1 : n)); }
  }
  fail(`Unknown accumulator ${op} (use $sum, $avg, $min, $max, $push, $addToSet, $first, $last, $count)`);
}
// split shell code into top-level statements: at ";" or at a line break that does not continue the expression
export function splitStatements(code) {
  const out = []; let depth = 0, start = 0, i = 0, q = null;
  const push = end => { const text = code.slice(start, end); if (text.trim()) out.push({ text, start }); start = end + 1; };
  const prevSig = j => { while (j >= 0 && /\s/.test(code[j])) j--; return code[j]; };
  const nextSig = j => { while (j < code.length && /\s/.test(code[j])) j++; if (code.startsWith('//', j)) { const e = code.indexOf('\n', j); return e < 0 ? undefined : nextSig(e + 1); } return code[j]; };
  for (; i < code.length; i++) {
    const c = code[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '/' && code[i + 1] === '/') { const e = code.indexOf('\n', i); code = code.slice(0, i) + ' '.repeat((e < 0 ? code.length : e) - i) + (e < 0 ? '' : code.slice(e)); i = (e < 0 ? code.length : e) - 1; continue; }
    if (c === '/' && code[i + 1] === '*') { const e = code.indexOf('*/', i + 2); const end = e < 0 ? code.length : e + 2; code = code.slice(0, i) + ' '.repeat(end - i) + code.slice(end); i = end - 1; continue; }
    if (c === '/' && depth >= 0 && /[(,=:[!&|?{};]|^$/.test(prevSig(i - 1) || '')) { // a regex literal
      let j = i + 1, cls = false; for (; j < code.length && code[j] !== '\n'; j++) { if (code[j] === '\\') { j++; continue; } if (code[j] === '[') cls = true; else if (code[j] === ']') cls = false; else if (code[j] === '/' && !cls) break; } i = j; continue; }
    if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--;
    else if (depth === 0 && c === ';') push(i);
    else if (depth === 0 && c === '\n') { const p = prevSig(i - 1), n = nextSig(i + 1); if (p && n && !/[,(\[{.+\-*/=&|?:<>!]/.test(p) && !/[.)\]},?:+\-*/=&|]/.test(n)) push(i); }
  }
  push(code.length);
  return out.map(s => ({ text: s.text.replace(/\s+$/, ''), start: s.start })).filter(s => s.text.trim());
}
// mongo-shell style text for a value: ObjectId('...'), ISODate('...'), unquoted keys
export function show(v, ind = '', wide = 70) {
  if (v === undefined) return 'undefined'; if (v === null) return 'null';
  if (v instanceof ObjectId) return `ObjectId('${v.$oid}')`; if (v instanceof Date) return `ISODate('${isNaN(v) ? 'Invalid' : v.toISOString()}')`; if (v instanceof RegExp) return String(v);
  if (typeof v === 'string') return JSON.stringify(v).replace(/^"|"$/g, "'").replace(/\\"/g, '"');
  if (typeof v !== 'object') return String(v);
  const key = k => /^[A-Za-z_$][\w$]*$/.test(k) ? k : `'${k}'`;
  const parts = Array.isArray(v) ? v.map(x => show(x, ind + '  ', wide)) : Object.entries(v).map(([k, x]) => key(k) + ': ' + show(x, ind + '  ', wide));
  const [o, c] = Array.isArray(v) ? ['[', ']'] : ['{', '}'];
  if (!parts.length) return o + c;
  const flat = o + ' ' + parts.join(', ') + ' ' + c;
  if (flat.length + ind.length <= wide && !flat.includes('\n')) return flat;
  return o + '\n' + parts.map(p => ind + '  ' + p).join(',\n') + '\n' + ind + c;
}
// the data box: a JS object literal of collections, with ObjectId() and ISODate() allowed
export function parseData(text) {
  try { const v = new Function('ObjectId', 'ISODate', 'NumberInt', 'NumberLong', '"use strict"; return (' + (text.trim() || '{}') + '\n)')(h => new ObjectId(h), s => new Date(s), Number, Number);
    if (!isObj(v)) fail('The data must be an object: { collectionName: [ {...}, {...} ] }'); return v; }
  catch (e) { if (e instanceof MongoError) throw e; fail('The data is not valid: ' + e.message); }
}
