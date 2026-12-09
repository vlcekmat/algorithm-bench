// A small property graph database with Cypher (the Neo4j query language), for the browser.
// Nodes have labels and properties, relationships have one type, a direction and properties.
// Supported: MATCH / OPTIONAL MATCH (with variable-length paths and shortestPath), WHERE, WITH, RETURN,
// ORDER BY, SKIP, LIMIT, UNWIND, CREATE, MERGE, SET, REMOVE, DELETE / DETACH DELETE, UNION, CREATE INDEX,
// aggregation (count, sum, avg, min, max, collect), list comprehensions and many functions.
// Every clause is recorded with its rows and "db hits" (a count of node / relationship / property reads,
// like Neo4j's PROFILE) so a query can be stepped through.

export class CypherError extends Error {}
const fail = m => { throw new CypherError(m); };

/* ---------------- tokens ---------------- */
const OPS = ['<>', '<=', '>=', '=~', '->', '<-', '..', '+=', '(', ')', '[', ']', '{', '}', ',', '.', ':', '|', '-', '<', '>', '=', '+', '*', '/', '%', '^', ';', '$'];
function tokenize(src) {
  const out = []; let i = 0; const n = src.length;
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    const pos = i;
    if (c === "'" || c === '"') { let s = ''; i++; for (;;) { if (i >= n) fail('A string is missing its closing quote'); const d = src[i]; if (d === '\\') { const e = src[i + 1]; s += e === 'n' ? '\n' : e === 't' ? '\t' : e; i += 2; continue; } if (d === c) { i++; break; } s += d; i++; } out.push({ t: 'str', v: s, pos }); continue; }
    if (c === '`') { const e = src.indexOf('`', i + 1); if (e < 0) fail('A `name` is missing its closing backtick'); out.push({ t: 'id', v: src.slice(i + 1, e), q: true, pos }); i = e + 1; continue; }
    if (/[0-9]/.test(c)) { const m = /^\d+(\.\d+)?([eE][-+]?\d+)?/.exec(src.slice(i)); let s = m[0]; if (src.startsWith('..', i + s.length - (m[1] ? m[1].length : 0)) && m[1]) s = s.slice(0, s.indexOf('.')); out.push({ t: 'num', v: Number(s), pos }); i += s.length; continue; }
    if (/[A-Za-z_À-￿]/.test(c)) { const m = /^[A-Za-z_À-￿][\wÀ-￿]*/.exec(src.slice(i)); out.push({ t: 'id', v: m[0], u: m[0].toUpperCase(), pos }); i += m[0].length; continue; }
    const op = OPS.find(o => src.startsWith(o, i)); if (!op) fail(`Unexpected character "${c}"`);
    out.push({ t: 'op', v: op, pos }); i += op.length;
  }
  out.push({ t: 'eof', pos: n }); return out;
}
const CLAUSE = new Set(['MATCH', 'OPTIONAL', 'WHERE', 'WITH', 'RETURN', 'ORDER', 'SKIP', 'LIMIT', 'UNWIND', 'CREATE', 'MERGE', 'SET', 'REMOVE', 'DELETE', 'DETACH', 'UNION', 'ON', 'CALL']);
const AGG = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COLLECT', 'STDEV', 'STDEVP', 'PERCENTILECONT']);

/* ---------------- parser ---------------- */
class Parser {
  constructor(src) { this.src = src; this.t = tokenize(src); this.i = 0; }
  peek(k = 0) { return this.t[this.i + k]; } next() { return this.t[this.i++]; }
  isKw(...w) { const t = this.peek(); return t.t === 'id' && !t.q && w.includes(t.u); }
  isKwAt(k, ...w) { const t = this.peek(k); return t && t.t === 'id' && !t.q && w.includes(t.u); }
  eatKw(...w) { return this.isKw(...w) ? this.next().u : null; }
  kw(w) { if (!this.eatKw(w)) this.err(`expected ${w}`); }
  isOp(o, k = 0) { const t = this.peek(k); return t.t === 'op' && t.v === o; }
  eatOp(o) { if (this.isOp(o)) { this.i++; return true; } return false; }
  op(o) { if (!this.eatOp(o)) this.err(`expected "${o}"`); }
  err(m) { const t = this.peek(); const line = this.src.slice(0, t.pos).split('\n').length; fail(`Line ${line}: ${m}, near ${t.t === 'eof' ? 'the end' : '"' + this.src.slice(t.pos, t.pos + 16).split('\n')[0] + '"'}`); }
  name(what = 'a name') { const t = this.peek(); if (t.t !== 'id') this.err('expected ' + what); this.i++; return t.v; }

  script() { const out = []; while (this.peek().t !== 'eof') { if (this.eatOp(';')) continue; const start = this.peek().pos; const q = this.union(); q.text = this.src.slice(start, this.peek().pos).trim(); out.push(q); if (!this.eatOp(';') && this.peek().t !== 'eof') this.err('expected ";" or a clause'); } return out; }
  union() { let q = this.query(); while (this.eatKw('UNION')) { const all = !!this.eatKw('ALL'); q = { union: true, all, left: q, right: this.query() }; } return q; }
  query() {
    if (this.isKw('CREATE') && this.isKwAt(1, 'INDEX', 'CONSTRAINT')) { this.i += 2; const what = this.t[this.i - 1].u; let name = null; if (!this.isKw('FOR', 'ON', 'IF')) name = this.name(); if (this.eatKw('IF')) { this.kw('NOT'); this.kw('EXISTS'); }
      if (this.eatKw('ON')) { this.op(':'); const label = this.name(); this.op('('); const prop = this.name(); this.op(')'); return { index: { label, prop, name } }; }
      this.kw('FOR'); this.op('('); this.name(); this.op(':'); const label = this.name(); this.op(')'); this.kw(what === 'INDEX' ? 'ON' : 'REQUIRE'); this.op('('); this.name(); this.op('.'); const prop = this.name(); this.op(')'); if (what !== 'INDEX') { this.kw('IS'); this.kw('UNIQUE'); } return { index: { label, prop, name, unique: what !== 'INDEX' } }; }
    const clauses = [];
    for (;;) {
      if (this.isKw('MATCH') || (this.isKw('OPTIONAL') && this.isKwAt(1, 'MATCH'))) { const optional = !!this.eatKw('OPTIONAL'); this.kw('MATCH'); const patterns = this.patterns(); const where = this.eatKw('WHERE') ? this.expr() : null; clauses.push({ k: 'match', optional, patterns, where }); continue; }
      if (this.eatKw('UNWIND')) { const e = this.expr(); this.kw('AS'); clauses.push({ k: 'unwind', e, as: this.name() }); continue; }
      if (this.isKw('WITH', 'RETURN')) { const w = this.next().u; const p = this.projection(); if (w === 'WITH') { p.where = this.eatKw('WHERE') ? this.expr() : null; clauses.push({ k: 'with', ...p }); continue; } clauses.push({ k: 'return', ...p }); break; }
      if (this.eatKw('CREATE')) { clauses.push({ k: 'create', patterns: this.patterns() }); continue; }
      if (this.eatKw('MERGE')) { const pattern = this.pattern(); const onCreate = [], onMatch = []; while (this.isKw('ON')) { this.next(); const w = this.eatKw('CREATE', 'MATCH') || this.err('expected ON CREATE or ON MATCH'); this.kw('SET'); (w === 'CREATE' ? onCreate : onMatch).push(...this.setItems()); } clauses.push({ k: 'merge', pattern, onCreate, onMatch }); continue; }
      if (this.eatKw('SET')) { clauses.push({ k: 'set', items: this.setItems() }); continue; }
      if (this.eatKw('REMOVE')) { const items = []; do { const v = this.name('a variable'); if (this.eatOp('.')) items.push({ v, prop: this.name() }); else { const labels = []; while (this.eatOp(':')) labels.push(this.name()); items.push({ v, labels }); } } while (this.eatOp(',')); clauses.push({ k: 'remove', items }); continue; }
      if (this.isKw('DELETE', 'DETACH')) { const detach = !!this.eatKw('DETACH'); this.kw('DELETE'); const es = [this.expr()]; while (this.eatOp(',')) es.push(this.expr()); clauses.push({ k: 'delete', detach, es }); continue; }
      if (this.isKw('WHERE')) this.err('WHERE must follow MATCH, OPTIONAL MATCH or WITH');
      if (this.isKw('CALL')) this.err('CALL (procedures) is not supported here');
      break;
    }
    if (!clauses.length) this.err('expected MATCH, CREATE, MERGE, UNWIND, WITH or RETURN');
    return { clauses };
  }
  projection() {
    const p = { distinct: !!this.eatKw('DISTINCT'), items: [], star: false, order: null, skip: null, limit: null };
    if (this.eatOp('*')) { p.star = true; if (!this.eatOp(',')) return this.tail(p); }
    do { const start = this.peek().pos; const e = this.expr(); const text = this.src.slice(start, this.peek().pos).trim(); const alias = this.eatKw('AS') ? this.name('an alias') : null; p.items.push({ e, alias, text }); } while (this.eatOp(','));
    return this.tail(p);
  }
  tail(p) {
    if (this.eatKw('ORDER')) { this.kw('BY'); p.order = []; do { const e = this.expr(); const d = this.eatKw('DESC', 'DESCENDING', 'ASC', 'ASCENDING'); p.order.push({ e, desc: d === 'DESC' || d === 'DESCENDING' }); } while (this.eatOp(',')); }
    if (this.eatKw('SKIP')) p.skip = this.expr(); if (this.eatKw('LIMIT')) p.limit = this.expr(); return p;
  }
  setItems() { const items = []; do { const v = this.name('a variable');
    if (this.eatOp('.')) { const prop = this.name(); this.op('='); items.push({ v, prop, e: this.expr() }); }
    else if (this.eatOp('+=')) items.push({ v, merge: true, e: this.expr() });
    else if (this.eatOp('=')) items.push({ v, replace: true, e: this.expr() });
    else if (this.isOp(':')) { const labels = []; while (this.eatOp(':')) labels.push(this.name()); items.push({ v, labels }); }
    else this.err('expected n.prop = value, n += {...} or n:Label'); } while (this.eatOp(',')); return items; }
  patterns() { const a = [this.pattern()]; while (this.eatOp(',')) a.push(this.pattern()); return a; }
  pattern() {
    let pathVar = null, shortest = null;
    if (this.peek().t === 'id' && this.isOp('=', 1)) { pathVar = this.next().v; this.i++; }
    if (this.isKw('SHORTESTPATH', 'ALLSHORTESTPATHS') && this.isOp('(', 1)) { shortest = this.next().u === 'SHORTESTPATH' ? 'single' : 'all'; this.op('('); const p = this.chain(); this.op(')'); return { pathVar, shortest, elems: p }; }
    return { pathVar, shortest, elems: this.chain() };
  }
  chain() { const elems = [this.nodeP()]; while (this.isOp('-') || this.isOp('<-') || this.isOp('<')) { elems.push(this.relP()); elems.push(this.nodeP()); } return elems; }
  nodeP() {
    this.op('('); const n = { v: null, labels: [], props: null };
    if (this.peek().t === 'id') n.v = this.next().v;
    while (this.eatOp(':')) { n.labels.push(this.name('a label')); while (this.eatOp('|')) n.labels.push(this.name('a label')); }
    if (this.isOp('{')) n.props = this.mapLit();
    if (this.eatKw('WHERE')) n.where = this.expr();
    this.op(')'); return n;
  }
  relP() {
    let left = false; if (this.eatOp('<-')) left = true; else if (this.eatOp('<')) { left = true; this.op('-'); } else this.op('-');
    const r = { v: null, types: [], props: null, varLen: null, dir: 'both' };
    if (this.eatOp('[')) {
      if (this.peek().t === 'id') r.v = this.next().v;
      if (this.eatOp(':')) { r.types.push(this.name('a relationship type')); while (this.eatOp('|')) { this.eatOp(':'); r.types.push(this.name('a relationship type')); } }
      if (this.eatOp('*')) { let mn = 1, mx = Infinity; if (this.peek().t === 'num') { mn = this.next().v; mx = mn; } if (this.eatOp('..')) { mx = this.peek().t === 'num' ? this.next().v : Infinity; } r.varLen = { min: mn, max: mx }; }
      if (this.isOp('{')) r.props = this.mapLit();
      if (this.eatKw('WHERE')) r.where = this.expr();
      this.op(']');
    }
    let right = false; if (this.eatOp('->')) right = true; else { this.op('-'); if (this.eatOp('>')) right = true; }
    if (left && right) this.err('a relationship cannot point both ways');
    r.dir = right ? 'out' : left ? 'in' : 'both'; return r;
  }
  mapLit() { this.op('{'); const m = []; if (!this.eatOp('}')) { do { const k = this.peek().t === 'str' ? this.next().v : this.name('a key'); this.op(':'); m.push([k, this.expr()]); } while (this.eatOp(',')); this.op('}'); } return { k: 'map', m }; }

  expr() { return this.or(); }
  or() { let l = this.xor(); while (this.eatKw('OR')) l = { k: 'bin', op: 'OR', l, r: this.xor() }; return l; }
  xor() { let l = this.and(); while (this.eatKw('XOR')) l = { k: 'bin', op: 'XOR', l, r: this.and() }; return l; }
  and() { let l = this.not(); while (this.eatKw('AND')) l = { k: 'bin', op: 'AND', l, r: this.not() }; return l; }
  not() { if (this.eatKw('NOT')) return { k: 'not', e: this.not() }; return this.cmp(); }
  cmp() {
    let l = this.add();
    for (;;) {
      const t = this.peek();
      if (t.t === 'op' && ['=', '<>', '<', '<=', '>', '>=', '=~'].includes(t.v)) { this.i++; l = { k: 'bin', op: t.v, l, r: this.add() }; continue; }
      if (this.eatKw('IS')) { const not = !!this.eatKw('NOT'); this.kw('NULL'); l = { k: 'isnull', e: l, not }; continue; }
      if (this.eatKw('IN')) { l = { k: 'bin', op: 'IN', l, r: this.add() }; continue; }
      if (this.isKw('STARTS') && this.isKwAt(1, 'WITH')) { this.i += 2; l = { k: 'bin', op: 'STARTS WITH', l, r: this.add() }; continue; }
      if (this.isKw('ENDS') && this.isKwAt(1, 'WITH')) { this.i += 2; l = { k: 'bin', op: 'ENDS WITH', l, r: this.add() }; continue; }
      if (this.eatKw('CONTAINS')) { l = { k: 'bin', op: 'CONTAINS', l, r: this.add() }; continue; }
      return l;
    }
  }
  add() { let l = this.mul(); for (;;) { if (this.isOp('-') && !this.looksLikeRel()) { this.i++; l = { k: 'bin', op: '-', l, r: this.mul() }; } else if (this.eatOp('+')) l = { k: 'bin', op: '+', l, r: this.mul() }; else return l; } }
  looksLikeRel() { return this.isOp('[', 1) || this.isOp('-', 1) || this.isOp('>', 1) || this.isOp('->', 1); }
  mul() { let l = this.pow(); for (;;) { const t = this.peek(); if (t.t === 'op' && ['*', '/', '%'].includes(t.v)) { this.i++; l = { k: 'bin', op: t.v, l, r: this.pow() }; } else return l; } }
  pow() { let l = this.unary(); if (this.eatOp('^')) l = { k: 'bin', op: '^', l, r: this.pow() }; return l; }
  unary() { if (this.eatOp('-')) return { k: 'neg', e: this.unary() }; if (this.eatOp('+')) return this.unary(); return this.postfix(); }
  postfix() {
    let e = this.primary();
    for (;;) {
      if (this.isOp('.') && this.peek(1).t === 'id') { this.i++; e = { k: 'prop', e, p: this.next().v }; continue; }
      if (this.isOp(':') && e.k === 'var') { const labels = []; while (this.eatOp(':')) labels.push(this.name()); e = { k: 'haslabel', e, labels }; continue; }
      if (this.eatOp('[')) { if (this.eatOp('..')) { const hi = this.expr(); this.op(']'); e = { k: 'slice', e, lo: null, hi }; continue; }
        const a = this.expr(); if (this.eatOp('..')) { const hi = this.isOp(']') ? null : this.expr(); this.op(']'); e = { k: 'slice', e, lo: a, hi }; continue; } this.op(']'); e = { k: 'index', e, i: a }; continue; }
      return e;
    }
  }
  primary() {
    const t = this.peek();
    if (t.t === 'num') { this.i++; return { k: 'lit', v: t.v }; }
    if (t.t === 'str') { this.i++; return { k: 'lit', v: t.v }; }
    if (this.isOp('{')) return this.mapLit();
    if (this.eatOp('$')) { const n = this.name(); return { k: 'param', n }; }
    if (this.isOp('[')) { this.i++;
      // list comprehension: [x IN list WHERE cond | expr]
      if (this.peek().t === 'id' && this.isKwAt(1, 'IN')) { const v = this.next().v; this.i++; const list = this.expr(); const where = this.eatKw('WHERE') ? this.expr() : null; const map = this.eatOp('|') ? this.expr() : null; this.op(']'); return { k: 'comp', v, list, where, map }; }
      if (this.isOp('(')) { const save = this.i; try { const p = this.pattern(); if (p.elems.length > 1 && (this.eatOp('|') || this.isOp(']'))) { const map = this.t[this.i - 1].v === '|' ? this.expr() : null; this.op(']'); return { k: 'patcomp', p, map }; } } catch (_) {} this.i = save; }
      const items = []; if (!this.eatOp(']')) { do items.push(this.expr()); while (this.eatOp(',')); this.op(']'); } return { k: 'list', items }; }
    if (this.isOp('(')) {
      // a pattern used as a condition: WHERE (a)-[:KNOWS]->(b)
      const save = this.i; try { const p = this.pattern(); if (p.elems.length > 1) return { k: 'patpred', p }; } catch (_) {} this.i = save;
      this.op('('); const e = this.expr(); this.op(')'); return e;
    }
    if (t.t !== 'id') this.err('expected a value');
    if (!t.q) {
      if (this.eatKw('TRUE')) return { k: 'lit', v: true }; if (this.eatKw('FALSE')) return { k: 'lit', v: false }; if (this.eatKw('NULL')) return { k: 'lit', v: null };
      if (this.eatKw('CASE')) { const base = this.isKw('WHEN') ? null : this.expr(); const whens = []; while (this.eatKw('WHEN')) { const c = this.expr(); this.kw('THEN'); whens.push([c, this.expr()]); } const els = this.eatKw('ELSE') ? this.expr() : null; this.kw('END'); return { k: 'case', base, whens, els }; }
      if ((t.u === 'EXISTS') && this.isOp('{', 1)) { this.i += 2; this.eatKw('MATCH'); const p = this.pattern(); const where = this.eatKw('WHERE') ? this.expr() : null; this.op('}'); return { k: 'patpred', p, where }; }
      if ((t.u === 'ANY' || t.u === 'ALL' || t.u === 'NONE' || t.u === 'SINGLE') && this.isOp('(', 1) && this.peek(2).t === 'id' && this.isKwAt(3, 'IN')) { this.i += 2; const v = this.next().v; this.i++; const list = this.expr(); this.kw('WHERE'); const cond = this.expr(); this.op(')'); return { k: 'quant', q: t.u, v, list, cond }; }
      if (CLAUSE.has(t.u) && !this.isOp('(', 1)) this.err('expected a value');
    }
    this.i++;
    if (this.eatOp('(')) {
      const name = t.v.toUpperCase(); const f = { k: 'fn', name, args: [], distinct: false };
      if (this.eatKw('DISTINCT')) f.distinct = true;
      if (this.eatOp('*')) { f.star = true; this.op(')'); return f; }
      if (!this.eatOp(')')) { do f.args.push(this.expr()); while (this.eatOp(',')); this.op(')'); }
      return f;
    }
    return { k: 'var', n: t.v };
  }
}
export const parseCypher = src => new Parser(src).script();

/* ---------------- values ---------------- */
const isNode = v => v && typeof v === 'object' && v.__n === true;
const isRel = v => v && typeof v === 'object' && v.__r === true;
const isPath = v => v && typeof v === 'object' && v.__p === true;
function cmp(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return null;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'boolean' && typeof b === 'boolean') return (+a) - (+b);
  if (Array.isArray(a) && Array.isArray(b)) { for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; }
  return null;   // different types can't be ordered: the comparison is null
}
function eq(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return null;
  if (isNode(a) || isRel(a)) return a === b;
  if (Array.isArray(a) && Array.isArray(b)) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) { const e = eq(a[i], b[i]); if (e !== true) return e; } return true; }
  if (typeof a === 'object' && typeof b === 'object' && !isPath(a)) { const ka = Object.keys(a), kb = Object.keys(b); if (ka.length !== kb.length) return false; return ka.every(k => eq(a[k], b[k]) === true); }
  return a === b;
}
// a total order for ORDER BY and DISTINCT (nulls last)
function orderCmp(a, b) { const ra = rankOf(a), rb = rankOf(b); if (ra !== rb) return ra - rb; if (isNode(a) || isRel(a)) return a.id - b.id; const c = cmp(a, b); return c ?? String(a).localeCompare(String(b)); }
const rankOf = v => v === null || v === undefined ? 9 : isNode(v) ? 1 : isRel(v) ? 2 : Array.isArray(v) ? 3 : typeof v === 'string' ? 5 : typeof v === 'boolean' ? 6 : typeof v === 'number' ? 7 : 4;
const keyOf = v => JSON.stringify(v, (k, x) => isNode(x) ? '#n' + x.id : isRel(x) ? '#r' + x.id : isPath(x) ? { p: x.nodes.map(n => n.id), r: x.rels.map(r => r.id) } : x);
const and3 = (a, b) => a === false || b === false ? false : a === null || b === null ? null : true;
const or3 = (a, b) => a === true || b === true ? true : a === null || b === null ? null : false;
const tb = v => v === null || v === undefined ? null : !!v;

/* ---------------- the graph ---------------- */
export class Graph {
  constructor() { this.nodes = []; this.rels = []; this.nextId = 0; this.indexes = []; }
  addNode(labels, props) { const n = { __n: true, id: this.nextId++, labels: [...new Set(labels)], props: clean(props) }; this.nodes.push(n); return n; }
  addRel(type, from, to, props) { if (!type) fail('A new relationship needs exactly one type, like -[:KNOWS]->'); const r = { __r: true, id: this.nextId++, type, from, to, props: clean(props) }; this.rels.push(r); return r; }
  relsOf(n) { return this.rels.filter(r => r.from === n || r.to === n); }

  run(src) {
    let qs; try { qs = parseCypher(src); } catch (e) { return [{ kind: 'error', msg: e.message }]; }
    const out = [];
    for (const q of qs) {
      try { out.push({ ...this.exec(q), text: q.text }); }
      catch (e) { if (!(e instanceof CypherError)) console.error(e); out.push({ kind: 'error', msg: e.message, text: q.text }); break; }
    }
    return out;
  }
  exec(q) {
    if (q.index) { this.indexes.push(q.index); return { kind: 'ok', msg: `Index on :${q.index.label}(${q.index.prop}) created` }; }
    const stats = { nodesCreated: 0, relsCreated: 0, propsSet: 0, nodesDeleted: 0, relsDeleted: 0, labelsAdded: 0 };
    const steps = [];
    const res = this.query(q, stats, steps);
    const changed = Object.entries(stats).filter(([, v]) => v).map(([k, v]) => `${v} ${{ nodesCreated: 'nodes created', relsCreated: 'relationships created', propsSet: 'properties set', nodesDeleted: 'nodes deleted', relsDeleted: 'relationships deleted', labelsAdded: 'labels added' }[k]}`);
    const dbHits = steps.reduce((s, x) => s + (x.dbHits || 0), 0);
    if (!res) return { kind: 'ok', msg: changed.length ? changed.join(', ') : 'Done, nothing changed', steps, dbHits };
    return { kind: 'rows', cols: res.cols, rows: res.rows, srcs: res.srcs, steps, dbHits, msg: changed.join(', ') };
  }
  query(q, stats, steps) {
    if (q.union) { const a = this.query(q.left, stats, steps), b = this.query(q.right, stats, steps);
      if (!a || !b || a.cols.join() !== b.cols.join()) fail('Both sides of UNION must return the same column names');
      let rows = [...a.rows, ...b.rows]; if (!q.all) { const seen = new Set(); rows = rows.filter(r => { const k = keyOf(r); if (seen.has(k)) return false; seen.add(k); return true; }); }
      steps.push({ label: 'UNION' + (q.all ? ' ALL' : ''), rows: rows.length, sample: rows.slice(0, 50), cols: a.cols, dbHits: 0 }); return { cols: a.cols, rows }; }
    let rows = [{}]; let result = null;
    for (const c of q.clauses) {
      const hits = { n: 0 }; const before = rows.length;
      switch (c.k) {
        case 'match': rows = this.match(rows, c, hits); break;
        case 'unwind': rows = rows.flatMap(r => { const v = this.eval(c.e, r, hits); const list = v === null ? [] : Array.isArray(v) ? v : [v]; return list.map(x => ({ ...r, [c.as]: x })); }); break;
        case 'with': rows = this.project(rows, c, hits).binds; if (c.where) rows = rows.filter(r => this.eval(c.where, r, hits) === true); break;
        case 'return': result = this.project(rows, c, hits); rows = result.binds; break;
        case 'create': for (const r of rows) for (const p of c.patterns) this.createPattern(p, r, stats, hits); break;
        case 'merge': rows = rows.flatMap(r => { const m = this.matchPattern(c.pattern, r, new Set(), hits);
          if (m.length) { m.forEach(b => this.setItems(c.onMatch, b, stats, hits)); return m; }
          const b = { ...r }; this.createPattern(c.pattern, b, stats, hits); this.setItems(c.onCreate, b, stats, hits); return [b]; }); break;
        case 'set': for (const r of rows) this.setItems(c.items, r, stats, hits); break;
        case 'remove': for (const r of rows) for (const it of c.items) { const x = r[it.v]; if (!x) continue; if (it.prop) { if (it.prop in x.props) { delete x.props[it.prop]; stats.propsSet++; } } else x.labels = x.labels.filter(l => !it.labels.includes(l)); } break;
        case 'delete': { const gone = new Set();
          for (const r of rows) for (const e of c.es) { const v = this.eval(e, r, hits); for (const x of (Array.isArray(v) ? v : isPath(v) ? [...v.rels, ...v.nodes] : [v])) if (x) gone.add(x); }
          for (const x of gone) if (isRel(x) && this.rels.includes(x)) { this.rels = this.rels.filter(r => r !== x); stats.relsDeleted++; }
          for (const x of gone) if (isNode(x) && this.nodes.includes(x)) { const rs = this.relsOf(x);
            if (rs.length && !c.detach) fail(`Cannot delete node (${x.labels.map(l => ':' + l).join('')} ${x.id}): it still has ${rs.length} relationship${rs.length > 1 ? 's' : ''}. Use DETACH DELETE to delete them too.`);
            this.rels = this.rels.filter(r => !rs.includes(r)); stats.relsDeleted += rs.length; this.nodes = this.nodes.filter(n => n !== x); stats.nodesDeleted++; }
          break; }
      }
      const cols = c.k === 'return' ? result.cols : [...new Set(rows.flatMap(r => Object.keys(r)))];
      steps.push({ label: clauseLabel(c), clause: c, ops: c.k === 'match' ? this.planOf(c) : null, inRows: before, rows: (c.k === 'return' ? result.rows : rows).length, sample: (c.k === 'return' ? result.rows : rows.map(r => cols.map(k => r[k]))).slice(0, 50), cols, dbHits: hits.n, matched: c.k === 'return' ? result.srcs.slice(0, 50) : null });
    }
    return result;
  }
  // which scan a MATCH starts from, like Neo4j's plan: index seek, label scan or all nodes
  planOf(c) {
    return c.patterns.map(p => { const first = p.elems[0]; const ix = first.labels.length && first.props && this.indexes.find(i => first.labels.includes(i.label) && first.props.m.some(([k]) => k === i.prop));
      const start = ix ? `NodeIndexSeek :${ix.label}(${ix.prop})` : first.labels.length ? `NodeByLabelScan :${first.labels[0]}` : 'AllNodesScan';
      const exp = []; for (let i = 1; i < p.elems.length; i += 2) exp.push(p.elems[i].varLen ? `VarLengthExpand(${p.elems[i].types.join('|') || 'any'} *${p.elems[i].varLen.min}..${p.elems[i].varLen.max === Infinity ? '' : p.elems[i].varLen.max})` : `Expand(${p.elems[i].types.join('|') || 'any'})`);
      return [p.shortest ? 'ShortestPath' : null, start, ...exp].filter(Boolean).join(' → '); });
  }
  match(rows, c, hits) {
    const out = [];
    for (const r of rows) {
      let binds = [r];
      for (const p of c.patterns) { const next = []; for (const b of binds) next.push(...this.matchPattern(p, b, b.__used || new Set(), hits)); binds = next; }
      binds = binds.map(b => { const o = { ...b }; delete o.__used; return o; });
      if (c.where) binds = binds.filter(b => this.eval(c.where, b, hits) === true);
      if (!binds.length && c.optional) { const o = { ...r }; for (const p of c.patterns) { for (const e of p.elems) if (e.v && !(e.v in o)) o[e.v] = null; if (p.pathVar) o[p.pathVar] = null; } out.push(o); }
      else out.push(...binds);
    }
    return out;
  }
  // all ways one pattern can match, extending binding b; used: relationships already taken in this MATCH
  matchPattern(p, b, used, hits) {
    let elems = p.elems;
    // start from the end that is already bound (or has a label) when the first node isn't
    const first = elems[0], last = elems[elems.length - 1];
    let reversed = false;
    if (elems.length > 1 && !(first.v && b[first.v]) && ((last.v && b[last.v]) || (!first.labels.length && last.labels.length))) { elems = reverseChain(elems); reversed = true; }
    if (p.shortest) return this.shortest(p, elems, b, hits);
    const results = [];
    const nodeOk = (n, np, bind) => { hits.n++; if (np.labels.length && !np.labels.every(l => n.labels.includes(l))) return false;
      if (np.props) for (const [k, e] of np.props.m) { hits.n++; if (eq(n.props[k], this.eval(e, bind, hits)) !== true) return false; }
      if (np.v && bind[np.v] !== undefined && bind[np.v] !== n) return false;
      if (np.where && this.eval(np.where, { ...bind, ...(np.v ? { [np.v]: n } : {}) }, hits) !== true) return false; return true; };
    const relOk = (r, rp, bind) => { if (rp.types.length && !rp.types.includes(r.type)) return false; if (rp.props) for (const [k, e] of rp.props.m) { hits.n++; if (eq(r.props[k], this.eval(e, bind, hits)) !== true) return false; }
      if (rp.where && this.eval(rp.where, { ...bind, ...(rp.v ? { [rp.v]: r } : {}) }, hits) !== true) return false; return true; };
    const steps = (n, rp) => { const out = []; for (const r of this.rels) { if (rp.dir !== 'in' && r.from === n) out.push([r, r.to]); else if (rp.dir !== 'out' && r.to === n) out.push([r, r.from]); else continue; hits.n++; } return out; };
    const start = elems[0];
    let cands;
    if (start.v && b[start.v] !== undefined) { if (b[start.v] === null) return []; if (!isNode(b[start.v])) fail(`${start.v} is not a node`); cands = [b[start.v]]; }
    else { const ix = start.labels.length && start.props && this.indexes.find(i => start.labels.includes(i.label) && start.props.m.some(([k]) => k === i.prop));
      if (ix) { const want = this.eval(start.props.m.find(([k]) => k === ix.prop)[1], b, hits); cands = this.nodes.filter(n => n.labels.includes(ix.label) && eq(n.props[ix.prop], want) === true); hits.n += cands.length + 1; }
      else if (start.labels.length) { cands = this.nodes.filter(n => n.labels.includes(start.labels[0])); hits.n += 1; }
      else { cands = this.nodes; hits.n += 1; } }
    const walk = (i, node, bind, usedR, pathN, pathR) => {
      if (i === elems.length - 1) { const o = { ...bind, __used: usedR }; if (p.pathVar) { const P = { __p: true, nodes: pathN, rels: pathR }; o[p.pathVar] = reversed ? reversePath(P) : P; } results.push(o); return; }
      const rp = elems[i + 1], np = elems[i + 2];
      if (!rp.varLen) {
        for (const [r, m] of steps(node, rp)) { if (usedR.has(r) || !relOk(r, rp, bind)) continue; if (rp.v && bind[rp.v] !== undefined && bind[rp.v] !== r) continue; if (!nodeOk(m, np, bind)) continue;
          const nb = { ...bind }; if (rp.v) nb[rp.v] = r; if (np.v) nb[np.v] = m; const nu = new Set(usedR); nu.add(r); walk(i + 2, m, nb, nu, [...pathN, m], [...pathR, r]); }
        return;
      }
      const { min, max } = rp.varLen; const cap = max === Infinity ? 15 : max;
      const dfs = (cur, rs, ns, us) => {
        if (rs.length >= min && nodeOk(cur, np, bind)) { const nb = { ...bind }; if (rp.v) nb[rp.v] = reversed ? rs.slice().reverse() : rs.slice(); if (np.v) nb[np.v] = cur; walk(i + 2, cur, nb, us, [...pathN, ...ns], [...pathR, ...rs]); }
        if (rs.length >= cap) return;
        for (const [r, m] of steps(cur, rp)) { if (us.has(r) || !relOk(r, rp, bind)) continue; const nu = new Set(us); nu.add(r); dfs(m, [...rs, r], [...ns, m], nu); }
      };
      dfs(node, [], [], usedR);
    };
    for (const n of cands) { if (!nodeOk(n, start, b)) continue; const nb = { ...b }; if (start.v) nb[start.v] = n; walk(0, n, nb, used, [n], []); if (results.length > 200000) fail('Too many matches (over 200,000): narrow the pattern'); }
    return results;
  }
  shortest(p, elems, b, hits) {
    if (elems.length !== 3) fail('shortestPath takes one relationship: shortestPath((a)-[*]-(b))');
    const [sp, rp, ep] = elems; const { min = 1, max = Infinity } = rp.varLen || { min: 1, max: 1 };
    const pick = np => np.v && b[np.v] !== undefined ? [b[np.v]] : this.nodes.filter(n => { hits.n++; return np.labels.every(l => n.labels.includes(l)) && (!np.props || np.props.m.every(([k, x]) => eq(n.props[k], this.eval(x, b, hits)) === true)); });
    const out = [];
    for (const s of pick(sp)) for (const e of pick(ep)) {
      if (s === e && min > 0) continue;
      // breadth-first search, remembering every way to reach a node at its first depth
      let frontier = [[s, [], [s]]]; const depth = new Map([[s, 0]]); const found = [];
      for (let d = 0; d < Math.min(max, 50) && frontier.length && !found.length; d++) {
        const next = [];
        for (const [n, rs, ns] of frontier) for (const r of this.rels) { hits.n++; let m = null;
          if (rp.dir !== 'in' && r.from === n) m = r.to; else if (rp.dir !== 'out' && r.to === n) m = r.from; if (!m) continue;
          if (rp.types.length && !rp.types.includes(r.type)) continue; if (rs.includes(r)) continue;
          if (depth.has(m) && depth.get(m) < d + 1) continue; depth.set(m, d + 1);
          const item = [m, [...rs, r], [...ns, m]]; if (m === e && rs.length + 1 >= min) found.push(item); else next.push(item); }
        frontier = next;
      }
      for (const [, rs, ns] of (p.shortest === 'single' ? found.slice(0, 1) : found)) { const o = { ...b }; if (sp.v) o[sp.v] = s; if (ep.v) o[ep.v] = e; if (rp.v) o[rp.v] = rs; if (p.pathVar) o[p.pathVar] = { __p: true, nodes: ns, rels: rs }; out.push(o); }
    }
    return out;
  }
  createPattern(p, bind, stats, hits) {
    const nodes = [];
    for (let i = 0; i < p.elems.length; i += 2) { const np = p.elems[i];
      if (np.v && bind[np.v]) { if (np.labels.length || np.props) { if (!isNode(bind[np.v])) fail(`${np.v} is not a node`); } nodes.push(bind[np.v]); continue; }
      const n = this.addNode(np.labels, np.props ? this.evalMap(np.props, bind, hits) : {}); stats.nodesCreated++; stats.propsSet += Object.keys(n.props).length; stats.labelsAdded += n.labels.length;
      if (np.v) bind[np.v] = n; nodes.push(n); }
    const rels = [];
    for (let i = 1; i < p.elems.length; i += 2) { const rp = p.elems[i]; if (rp.varLen) fail('CREATE cannot use variable-length relationships'); if (rp.types.length !== 1) fail('A new relationship needs exactly one type, like -[:KNOWS]->');
      if (rp.dir === 'both') fail('A new relationship needs a direction: use -> or <-');
      const a = nodes[(i - 1) / 2], c = nodes[(i + 1) / 2]; const r = rp.dir === 'out' ? this.addRel(rp.types[0], a, c, rp.props ? this.evalMap(rp.props, bind, hits) : {}) : this.addRel(rp.types[0], c, a, rp.props ? this.evalMap(rp.props, bind, hits) : {});
      stats.relsCreated++; stats.propsSet += Object.keys(r.props).length; if (rp.v) bind[rp.v] = r; rels.push(r); }
    if (p.pathVar) bind[p.pathVar] = { __p: true, nodes, rels };
  }
  setItems(items, r, stats, hits) {
    for (const it of items) { const x = r[it.v]; if (x === null || x === undefined) continue; if (!isNode(x) && !isRel(x)) fail(`${it.v} is not a node or relationship`);
      if (it.prop) { const v = this.eval(it.e, r, hits); if (v === null) delete x.props[it.prop]; else x.props[it.prop] = v; stats.propsSet++; }
      else if (it.labels) { for (const l of it.labels) if (!x.labels.includes(l)) { x.labels.push(l); stats.labelsAdded++; } }
      else { const m = this.eval(it.e, r, hits); const src = isNode(m) || isRel(m) ? m.props : m; if (it.replace) x.props = {}; for (const [k, v] of Object.entries(src || {})) { if (v === null) delete x.props[k]; else x.props[k] = v; stats.propsSet++; } } }
  }
  evalMap(m, b, hits) { const o = {}; for (const [k, e] of m.m) o[k] = this.eval(e, b, hits); return o; }

  // RETURN / WITH: expressions, grouping by the non-aggregate ones, DISTINCT, ORDER BY, SKIP, LIMIT
  project(rows, c, hits) {
    const items = [...(c.star ? Object.keys(rows[0] || {}).filter(k => !k.startsWith('__')).sort().map(k => ({ e: { k: 'var', n: k }, alias: k, text: k })) : []), ...c.items];
    if (!items.length) fail('RETURN * needs at least one variable');
    const cols = items.map(it => it.alias || it.text);
    const aggIdx = items.map(it => hasAgg(it.e));
    let out;
    if (aggIdx.some(Boolean)) {
      const groups = new Map();
      for (const r of rows) { const kv = items.map((it, i) => aggIdx[i] ? null : this.eval(it.e, r, hits)); const k = keyOf(kv); if (!groups.has(k)) groups.set(k, { kv, rows: [] }); groups.get(k).rows.push(r); }
      if (!groups.size && aggIdx.every(Boolean)) groups.set('[]', { kv: items.map(() => null), rows: [] });
      out = [...groups.values()].map(g => { const vals = items.map((it, i) => aggIdx[i] ? this.evalAgg(it.e, g.rows, hits) : g.kv[i]); const bind = { ...(g.rows[0] || {}) }; cols.forEach((n, i) => bind[n] = vals[i]); return { vals, bind, src: g.rows, aggBind: Object.fromEntries(cols.map((n, i) => [n, vals[i]])) }; });
    } else out = rows.map(r => { const vals = items.map(it => this.eval(it.e, r, hits)); const bind = { ...r }; cols.forEach((n, i) => bind[n] = vals[i]); return { vals, bind, src: [r] }; });
    if (c.distinct) { const seen = new Set(); out = out.filter(o => { const k = keyOf(o.vals); if (seen.has(k)) return false; seen.add(k); return true; }); }
    if (c.order) { const keyed = out.map((o, i) => ({ o, i, k: c.order.map(ok => { const textHit = items.findIndex(it => it.text === exprText(ok.e)); if (textHit >= 0) return o.vals[textHit]; return this.eval(ok.e, o.bind, hits); }) }));
      keyed.sort((x, y) => { for (let j = 0; j < c.order.length; j++) { const d = orderCmp(x.k[j], y.k[j]); if (d) return c.order[j].desc ? -d : d; } return x.i - y.i; }); out = keyed.map(x => x.o); }
    const skip = c.skip ? this.eval(c.skip, {}, hits) : 0, lim = c.limit ? this.eval(c.limit, {}, hits) : null;
    out = out.slice(skip, lim == null ? undefined : skip + lim);
    // WITH: only the named columns go on
    const binds = out.map(o => Object.fromEntries(cols.map((n, i) => [n, o.vals[i]])));
    return { cols, rows: out.map(o => o.vals), binds, srcs: out.map(o => o.src) };   // srcs: the matched bindings behind each row
  }
  evalAgg(e, rows, hits) {
    if (e.k === 'fn' && AGG.has(e.name)) {
      if (e.star) return rows.length;
      let vals = rows.map(r => this.eval(e.args[0], r, hits)).filter(v => v !== null && v !== undefined);
      if (e.distinct) { const seen = new Set(); vals = vals.filter(v => { const k = keyOf(v); if (seen.has(k)) return false; seen.add(k); return true; }); }
      switch (e.name) {
        case 'COUNT': return vals.length; case 'COLLECT': return vals;
        case 'SUM': return vals.reduce((s, v) => s + v, 0); case 'AVG': return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
        case 'MIN': return vals.length ? vals.reduce((m, v) => orderCmp(v, m) < 0 ? v : m) : null; case 'MAX': return vals.length ? vals.reduce((m, v) => orderCmp(v, m) > 0 ? v : m) : null;
        case 'STDEV': case 'STDEVP': { const n = vals.length; if (n < 2) return 0; const m = vals.reduce((s, v) => s + v, 0) / n; return Math.sqrt(vals.reduce((s, v) => s + (v - m) ** 2, 0) / (e.name === 'STDEV' ? n - 1 : n)); }
        case 'PERCENTILECONT': { const p = this.eval(e.args[1], {}, hits); const s = vals.slice().sort((a, b) => a - b); if (!s.length) return null; const x = p * (s.length - 1); const lo = Math.floor(x); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (x - lo); }
      }
    }
    // an expression around aggregates, like count(*) * 2: evaluate with the aggregates filled in
    const sub = {}; const rep = x => { if (!x || typeof x !== 'object') return x; if (x.k === 'fn' && AGG.has(x.name)) { const id = '__agg' + Object.keys(sub).length; sub[id] = this.evalAgg(x, rows, hits); return { k: 'var', n: id }; } const o = Array.isArray(x) ? [] : {}; for (const k in x) o[k] = rep(x[k]); return o; };
    return this.eval(rep(e), { ...(rows[0] || {}), ...sub }, hits);
  }
  eval(e, b, hits) {
    switch (e.k) {
      case 'lit': return e.v;
      case 'param': fail(`Parameters ($${e.n}) are not supported here: write the value in the query`);
      case 'var': if (!(e.n in b)) fail(`Variable \`${e.n}\` not defined`); return b[e.n];
      case 'map': return this.evalMap(e, b, hits);
      case 'list': return e.items.map(x => this.eval(x, b, hits));
      case 'prop': { const o = this.eval(e.e, b, hits); if (o === null || o === undefined) return null; hits.n++; if (isNode(o) || isRel(o)) return o.props[e.p] ?? null; if (typeof o === 'object') return o[e.p] ?? null; fail(`Cannot read .${e.p} of ${show(o)}`); }
      case 'haslabel': { const o = this.eval(e.e, b, hits); if (o === null) return null; return e.labels.every(l => isNode(o) ? o.labels.includes(l) : isRel(o) && o.type === l); }
      case 'index': { const o = this.eval(e.e, b, hits), i = this.eval(e.i, b, hits); if (o === null || i === null) return null; if (Array.isArray(o)) return o[i < 0 ? o.length + i : i] ?? null; if (isNode(o) || isRel(o)) return o.props[i] ?? null; return o[i] ?? null; }
      case 'slice': { const o = this.eval(e.e, b, hits); if (o === null) return null; const lo = e.lo ? this.eval(e.lo, b, hits) : 0, hi = e.hi ? this.eval(e.hi, b, hits) : o.length; return o.slice(lo, hi); }
      case 'neg': { const v = this.eval(e.e, b, hits); return v === null ? null : -v; }
      case 'not': { const v = tb(this.eval(e.e, b, hits)); return v === null ? null : !v; }
      case 'isnull': { const v = this.eval(e.e, b, hits); return e.not ? v !== null && v !== undefined : v === null || v === undefined; }
      case 'case': { if (e.base) { const v = this.eval(e.base, b, hits); for (const [w, t] of e.whens) if (eq(v, this.eval(w, b, hits)) === true) return this.eval(t, b, hits); }
        else for (const [w, t] of e.whens) if (this.eval(w, b, hits) === true) return this.eval(t, b, hits); return e.els ? this.eval(e.els, b, hits) : null; }
      case 'comp': { const l = this.eval(e.list, b, hits); if (l === null) return null; return l.filter(x => !e.where || this.eval(e.where, { ...b, [e.v]: x }, hits) === true).map(x => e.map ? this.eval(e.map, { ...b, [e.v]: x }, hits) : x); }
      case 'quant': { const l = this.eval(e.list, b, hits); if (l === null) return null; const t = l.map(x => this.eval(e.cond, { ...b, [e.v]: x }, hits) === true); const n = t.filter(Boolean).length;
        return { ANY: n > 0, ALL: n === l.length, NONE: n === 0, SINGLE: n === 1 }[e.q]; }
      case 'patpred': { const m = this.matchPattern(e.p, b, new Set(), hits); return e.where ? m.some(x => this.eval(e.where, x, hits) === true) : m.length > 0; }
      case 'patcomp': { const m = this.matchPattern(e.p, b, new Set(), hits); return m.map(x => e.map ? this.eval(e.map, x, hits) : x[e.p.pathVar] || { __p: true, nodes: [], rels: [] }); }
      case 'fn': return this.fn(e, b, hits);
      case 'bin': {
        if (e.op === 'AND') return and3(tb(this.eval(e.l, b, hits)), tb(this.eval(e.r, b, hits)));
        if (e.op === 'OR') return or3(tb(this.eval(e.l, b, hits)), tb(this.eval(e.r, b, hits)));
        const l = this.eval(e.l, b, hits), r = this.eval(e.r, b, hits);
        if (e.op === 'XOR') return l === null || r === null ? null : !!l !== !!r;
        if (e.op === 'IN') { if (r === null) return null; if (!Array.isArray(r)) fail('IN needs a list on its right'); let res = false; for (const x of r) { const q = eq(l, x); if (q === true) return true; if (q === null) res = null; } return res; }
        if (l === null || r === null || l === undefined || r === undefined) return null;
        switch (e.op) {
          case '=': return eq(l, r); case '<>': { const q = eq(l, r); return q === null ? null : !q; }
          case '<': { const c = cmp(l, r); return c === null ? null : c < 0; } case '<=': { const c = cmp(l, r); return c === null ? null : c <= 0; }
          case '>': { const c = cmp(l, r); return c === null ? null : c > 0; } case '>=': { const c = cmp(l, r); return c === null ? null : c >= 0; }
          case '=~': return new RegExp('^(?:' + r + ')$').test(String(l));
          case 'STARTS WITH': return typeof l === 'string' && typeof r === 'string' ? l.startsWith(r) : null;
          case 'ENDS WITH': return typeof l === 'string' && typeof r === 'string' ? l.endsWith(r) : null;
          case 'CONTAINS': return typeof l === 'string' && typeof r === 'string' ? l.includes(r) : null;
          case '+': if (Array.isArray(l) || Array.isArray(r)) return [].concat(l, r); if (typeof l === 'string' || typeof r === 'string') return String(l) + String(r); return l + r;
          case '-': return l - r; case '*': return l * r;
          case '/': if (r === 0 && Number.isInteger(l)) fail('/ by zero'); return Number.isInteger(l) && Number.isInteger(r) ? Math.trunc(l / r) : l / r;
          case '%': return l % r; case '^': return Math.pow(l, r);
        }
      }
    }
    fail('Cannot evaluate this expression');
  }
  fn(e, b, hits) {
    if (AGG.has(e.name)) fail(`${e.name.toLowerCase()}() is an aggregate: use it in RETURN or WITH`);
    const a = e.args.map(x => this.eval(x, b, hits)); const x = a[0];
    const nul = x === null || x === undefined;
    switch (e.name) {
      case 'ID': case 'ELEMENTID': return nul ? null : x.id;
      case 'LABELS': return nul ? null : x.labels.slice();
      case 'TYPE': return nul ? null : x.type;
      case 'PROPERTIES': return nul ? null : { ...(x.props || x) };
      case 'KEYS': return nul ? null : Object.keys(x.props || x);
      case 'STARTNODE': return nul ? null : x.from; case 'ENDNODE': return nul ? null : x.to;
      case 'NODES': return nul ? null : x.nodes.slice(); case 'RELATIONSHIPS': case 'RELS': return nul ? null : x.rels.slice();
      case 'LENGTH': return nul ? null : isPath(x) ? x.rels.length : x.length;
      case 'SIZE': return nul ? null : Array.isArray(x) || typeof x === 'string' ? x.length : fail('size() needs a list or a string');
      case 'EXISTS': return !nul;
      case 'COALESCE': return a.find(v => v !== null && v !== undefined) ?? null;
      case 'HEAD': return nul || !x.length ? null : x[0]; case 'LAST': return nul || !x.length ? null : x[x.length - 1]; case 'TAIL': return nul ? null : x.slice(1);
      case 'RANGE': { const [s, t, st = 1] = a; const out = []; for (let i = s; st > 0 ? i <= t : i >= t; i += st) out.push(i); return out; }
      case 'REVERSE': return nul ? null : Array.isArray(x) ? x.slice().reverse() : [...x].reverse().join('');
      case 'TOUPPER': case 'UPPER': return nul ? null : String(x).toUpperCase(); case 'TOLOWER': case 'LOWER': return nul ? null : String(x).toLowerCase();
      case 'TRIM': return nul ? null : String(x).trim(); case 'LTRIM': return nul ? null : String(x).trimStart(); case 'RTRIM': return nul ? null : String(x).trimEnd();
      case 'SUBSTRING': return nul ? null : String(x).substr(a[1], a[2]);
      case 'LEFT': return nul ? null : String(x).slice(0, a[1]); case 'RIGHT': return nul ? null : String(x).slice(-a[1]);
      case 'REPLACE': return nul ? null : String(x).split(a[1]).join(a[2]);
      case 'SPLIT': return nul ? null : String(x).split(a[1]);
      case 'TOSTRING': return nul ? null : String(x);
      case 'TOINTEGER': return nul ? null : (isFinite(parseInt(x)) ? parseInt(x) : null); case 'TOFLOAT': return nul ? null : (isFinite(parseFloat(x)) ? parseFloat(x) : null);
      case 'TOBOOLEAN': return nul ? null : String(x).toLowerCase() === 'true' ? true : String(x).toLowerCase() === 'false' ? false : null;
      case 'ABS': return nul ? null : Math.abs(x); case 'ROUND': return nul ? null : a.length > 1 ? Math.round(x * 10 ** a[1]) / 10 ** a[1] : Math.round(x);
      case 'FLOOR': return nul ? null : Math.floor(x); case 'CEIL': return nul ? null : Math.ceil(x); case 'SQRT': return nul ? null : Math.sqrt(x);
      case 'SIGN': return nul ? null : Math.sign(x); case 'LOG': return nul ? null : Math.log(x); case 'LOG10': return nul ? null : Math.log10(x); case 'EXP': return nul ? null : Math.exp(x);
      case 'RAND': return Math.random(); case 'PI': return Math.PI; case 'E': return Math.E;
      case 'DATE': return nul ? new Date().toISOString().slice(0, 10) : String(x);
      case 'TIMESTAMP': return Date.now();
    }
    fail(`Unknown function ${e.name.toLowerCase()}()`);
  }
}
function clean(p) { const o = {}; for (const [k, v] of Object.entries(p || {})) if (v !== null && v !== undefined) o[k] = v; return o; }
function reverseChain(elems) { const out = elems.slice().reverse(); return out.map(x => x.dir ? { ...x, dir: x.dir === 'out' ? 'in' : x.dir === 'in' ? 'out' : 'both' } : x); }
function reversePath(p) { return { __p: true, nodes: p.nodes.slice().reverse(), rels: p.rels.slice().reverse() }; }
function hasAgg(e) { if (!e || typeof e !== 'object') return false; if (e.k === 'fn' && AGG.has(e.name)) return true; if (e.k === 'comp' || e.k === 'patpred' || e.k === 'patcomp') return false; return Object.values(e).some(v => Array.isArray(v) ? v.some(x => Array.isArray(x) ? x.some(hasAgg) : hasAgg(x)) : v && typeof v === 'object' && hasAgg(v)); }
function exprText(e) { switch (e.k) { case 'var': return e.n; case 'prop': return exprText(e.e) + '.' + e.p; case 'lit': return JSON.stringify(e.v); case 'fn': return e.name.toLowerCase() + '(' + (e.star ? '*' : (e.distinct ? 'DISTINCT ' : '') + e.args.map(exprText).join(', ')) + ')'; default: return '?'; } }
function patText(p) { return (p.pathVar ? p.pathVar + ' = ' : '') + (p.shortest ? (p.shortest === 'single' ? 'shortestPath(' : 'allShortestPaths(') : '') + p.elems.map(x => x.dir !== undefined
  ? `${x.dir === 'in' ? '<-' : '-'}${x.v || x.types.length || x.varLen ? `[${x.v || ''}${x.types.length ? ':' + x.types.join('|') : ''}${x.varLen ? '*' + x.varLen.min + '..' + (x.varLen.max === Infinity ? '' : x.varLen.max) : ''}]` : ''}${x.dir === 'out' ? '->' : '-'}`
  : `(${x.v || ''}${x.labels.map(l => ':' + l).join('')}${x.props ? ' {…}' : ''})`).join('') + (p.shortest ? ')' : ''); }
function clauseLabel(c) {
  switch (c.k) {
    case 'match': return `${c.optional ? 'OPTIONAL ' : ''}MATCH ${c.patterns.map(patText).join(', ')}${c.where ? ' WHERE …' : ''}`;
    case 'unwind': return `UNWIND … AS ${c.as}`;
    case 'with': return `WITH ${c.distinct ? 'DISTINCT ' : ''}${c.star ? '*' : c.items.map(i => i.alias || i.text).join(', ')}${c.where ? ' WHERE …' : ''}`;
    case 'return': return `RETURN ${c.distinct ? 'DISTINCT ' : ''}${c.star ? '*' : c.items.map(i => i.text + (i.alias ? ' AS ' + i.alias : '')).join(', ')}${c.order ? ' ORDER BY …' : ''}${c.limit ? ' LIMIT …' : ''}`;
    case 'create': return 'CREATE ' + c.patterns.map(patText).join(', ');
    case 'merge': return 'MERGE ' + patText(c.pattern);
    case 'set': return 'SET …'; case 'remove': return 'REMOVE …'; case 'delete': return (c.detach ? 'DETACH ' : '') + 'DELETE …';
  }
  return c.k;
}
// Neo4j-browser style text for values
export function show(v) {
  if (v === null || v === undefined) return 'null';
  if (isNode(v)) return `(${v.labels.map(l => ':' + l).join('')}${Object.keys(v.props).length ? ' ' + show(v.props) : ''})`;
  if (isRel(v)) return `[:${v.type}${Object.keys(v.props).length ? ' ' + show(v.props) : ''}]`;
  if (isPath(v)) { let s = show(v.nodes[0]); v.rels.forEach((r, i) => { const fwd = r.from === v.nodes[i]; s += (fwd ? '-' : '<-') + show(r) + (fwd ? '->' : '-') + show(v.nodes[i + 1]); }); return s; }
  if (Array.isArray(v)) return '[' + v.map(show).join(', ') + ']';
  if (typeof v === 'object') return '{' + Object.entries(v).map(([k, x]) => k + ': ' + show(x)).join(', ') + '}';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' && !Number.isInteger(v)) return String(Math.round(v * 1e6) / 1e6);
  return String(v);
}
// every node and relationship a value contains, so the graph view can light them up
export function touched(v, out = { nodes: new Set(), rels: new Set() }) {
  if (isNode(v)) out.nodes.add(v.id); else if (isRel(v)) { out.rels.add(v.id); }
  else if (isPath(v)) { v.nodes.forEach(n => out.nodes.add(n.id)); v.rels.forEach(r => out.rels.add(r.id)); }
  else if (Array.isArray(v)) v.forEach(x => touched(x, out)); else if (v && typeof v === 'object') Object.values(v).forEach(x => touched(x, out));
  return out;
}
export { isNode, isRel, isPath };
