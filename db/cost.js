// Query cost estimation with the textbook model (Silberschatz, Korth, Sudarshan: Database System Concepts, ch. 15-16).
// Costs are counted in block transfers (tT each) and seeks (tS each); time = transfers·tT + seeks·tS.
// Statistics come from a small text format (see STATS_HELP) or are measured from the SQL tab's tables.
import { Database, parseQuery, exprStr, conjuncts, andAll, opLabel } from './sql.js';

export const STATS_HELP = `block 4096        -- B: bytes per disk block
count time        -- minimize time (transfers·tT + seeks·tS), or: count transfers
memory 12         -- M: buffer blocks for one operator
seek 4            -- tS: ms per seek
transfer 0.1      -- tT: ms per block transfer

table student rows 10000 width 200      -- n_r tuples, l_r bytes per tuple (or: blocks 500)
  id distinct 10000 key index btree clustered height 3
  dept distinct 50 width 20 index btree height 2
  year distinct 5 min 1 max 5`;

const L2 = Math.log;
const ceil = Math.ceil, floor = Math.floor, max = Math.max, min = Math.min;
export const fmt = (x, d = 2) => x == null || !isFinite(x) ? String(x) : Math.abs(x) >= 1e15 ? x.toExponential(3) : (Math.round(x * 10 ** d) / 10 ** d).toLocaleString('en-US', { maximumFractionDigits: d });
// log base b of x, rounded up, never below 0
const clog = (x, b) => x <= 1 ? 0 : ceil(L2(x) / L2(b) - 1e-9);

/* ---------------- statistics ---------------- */
export function parseStats(text) {
  const S = { B: 4096, M: 12, tS: 4, tT: 0.1, bb: 1, metric: 'time', tables: new Map(), errors: [] };
  let cur = null;
  text.split('\n').forEach((raw, ln) => {
    const line = raw.replace(/(--|#|\/\/).*$/, '').trim(); if (!line) return;
    const w = line.split(/[\s,=:()]+/).filter(Boolean); const kw = w[0].toLowerCase();
    const num = (k) => { const i = w.findIndex(x => x.toLowerCase() === k); if (i < 0) return null; const v = Number(w[i + 1]); if (!isFinite(v)) S.errors.push(`Line ${ln + 1}: "${k}" needs a number`); return isFinite(v) ? v : null; };
    const g = { block: 'B', blocksize: 'B', memory: 'M', buffers: 'M', m: 'M', seek: 'tS', ts: 'tS', transfer: 'tT', tt: 'tT', bb: 'bb', bufferblocks: 'bb' };
    if (g[kw] && w.length >= 2 && !/^\s/.test(raw)) { const v = Number(w[1]); if (isFinite(v) && v > 0) S[g[kw]] = v; else S.errors.push(`Line ${ln + 1}: ${kw} needs a positive number`); return; }
    if (kw === 'count' && !/^\s/.test(raw)) { S.metric = /transfer|block|io/i.test(w[1] || '') ? 'transfers' : 'time'; return; }
    if (kw === 'table' || kw === 'relation') {
      if (!w[1]) { S.errors.push(`Line ${ln + 1}: table needs a name`); return; }
      cur = { name: w[1], n: num('rows') ?? num('n') ?? num('tuples') ?? 1000, l: num('width') ?? num('l') ?? num('bytes') ?? null, b: num('blocks') ?? num('b') ?? null, f: num('factor') ?? num('f') ?? null, attrs: new Map() };
      S.tables.set(cur.name.toLowerCase(), cur); return;
    }
    if (!cur) { S.errors.push(`Line ${ln + 1}: "${w[0]}" is not a setting; attributes go under a "table" line`); return; }
    const low = w.map(x => x.toLowerCase());
    const a = { name: w[0], V: num('distinct') ?? num('v') ?? null, min: num('min'), max: num('max'), width: num('width') ?? num('w'), key: low.includes('key') || low.includes('unique') || low.includes('primary'), index: null };
    if (low.includes('index') || low.includes('btree') || low.includes('hash')) a.index = { type: low.includes('hash') ? 'hash' : 'btree', clustered: low.includes('clustered') || low.includes('primary'), h: num('height') ?? num('h') ?? (low.includes('hash') ? 1 : 3) };
    if (a.key && a.V == null) a.V = cur.n;
    cur.attrs.set(a.name.toLowerCase(), a);
  });
  for (const t of S.tables.values()) {
    if (t.l == null) { const ws = [...t.attrs.values()].map(a => a.width).filter(x => x != null); t.l = ws.length ? ws.reduce((s, x) => s + x, 0) : 100; }
    if (t.f == null) t.f = max(1, floor(S.B / t.l));
    if (t.b == null) t.b = ceil(t.n / t.f);
    for (const a of t.attrs.values()) { if (a.V == null) a.V = t.n; a.V = min(a.V, t.n) || 1; if (a.width == null) a.width = max(1, Math.round(t.l / max(1, t.attrs.size))); }
  }
  return S;
}

/* ---------------- formulas ---------------- */
// each returns {tr, sk, text:[lines]} so the page can show the formula with the numbers put in
export const F = {
  linear(b, onKey) { return onKey ? { tr: b / 2, sk: 1, text: [`A1 linear scan, equality on a key: on average half the blocks`, `transfers = b_r / 2 = ${fmt(b)} / 2 = ${fmt(b / 2)}, seeks = 1`] }
    : { tr: b, sk: 1, text: [`A1 linear scan: read every block`, `transfers = b_r = ${fmt(b)}, seeks = 1`] }; },
  index(ix, eq, onKey, nMatch, bMatch) {
    const h = ix.h;
    if (ix.type === 'hash') { const fetch = ix.clustered ? bMatch : nMatch; return { tr: 1 + fetch, sk: 1 + fetch, text: [`hash index on the attribute: 1 bucket read, then ${ix.clustered ? 'b (blocks with matches)' : 'n (one block per match)'} = ${fmt(fetch)}`, `transfers = seeks = 1 + ${fmt(fetch)} = ${fmt(1 + fetch)}`] }; }
    if (eq && onKey) return { tr: h + 1, sk: h + 1, text: [`A2/A4 B+ tree, equality on a key: walk the tree, read one record`, `transfers = seeks = h_i + 1 = ${h} + 1 = ${h + 1}`] };
    if (ix.clustered) return { tr: h + bMatch, sk: h + 1, text: [`${eq ? 'A3' : 'A5'} clustering B+ tree index, ${eq ? 'equality on a non-key' : 'comparison'}: walk the tree, then read the matching blocks one after another`, `transfers = h_i + b = ${h} + ${fmt(bMatch)} = ${fmt(h + bMatch)}, seeks = h_i + 1 = ${h + 1}`] };
    return { tr: h + nMatch, sk: h + nMatch, text: [`${eq ? 'A4' : 'A6'} secondary B+ tree index, ${eq ? 'equality on a non-key' : 'comparison'}: every match may sit in another block`, `transfers = seeks = h_i + n = ${h} + ${fmt(nMatch)} = ${fmt(h + nMatch)}`] };
  },
  sort(b, M, bb = 1) {
    if (b <= M) return { tr: b, sk: 1, passes: 0, text: [`fits in memory (b = ${fmt(b)} ≤ M = ${M}): read once, sort in memory`, `transfers = ${fmt(b)}, seeks = 1`] };
    const runs = ceil(b / M), fan = max(2, floor(M / bb) - 1), passes = clog(b / M, fan);
    const tr = b * (2 * passes + 1), sk = 2 * runs + ceil(b / bb) * (2 * passes - 1);
    return { tr, sk, passes, text: [`external merge sort: ⌈b/M⌉ = ⌈${fmt(b)}/${M}⌉ = ${runs} runs, merge passes ⌈log_${fan}(b/M)⌉ = ${passes}`,
      `transfers = b(2·passes + 1) = ${fmt(b)}·(2·${passes} + 1) = ${fmt(tr)}`, `seeks = 2⌈b/M⌉ + ⌈b/b_b⌉(2·passes − 1) = 2·${runs} + ${fmt(ceil(b / bb))}·${2 * passes - 1} = ${fmt(sk)}`] };
  },
  nlj(nr, br, bs) { return { tr: nr * bs + br, sk: nr + br, text: [`nested-loop join (tuple at a time), worst case`, `transfers = n_r·b_s + b_r = ${fmt(nr)}·${fmt(bs)} + ${fmt(br)} = ${fmt(nr * bs + br)}`, `seeks = n_r + b_r = ${fmt(nr + br)}`] }; },
  bnlj(br, bs, M) {
    if (br <= M - 2) return { tr: br + bs, sk: 2, text: [`block nested-loop join: the outer fits in memory (b_r ≤ M − 2), each input is read once`, `transfers = b_r + b_s = ${fmt(br + bs)}, seeks = 2`] };
    const chunks = ceil(br / (M - 2));
    return { tr: chunks * bs + br, sk: 2 * chunks, text: [`block nested-loop join, M − 2 = ${M - 2} blocks for the outer: ⌈b_r/(M−2)⌉ = ⌈${fmt(br)}/${M - 2}⌉ = ${fmt(chunks)} passes over the inner`,
      `transfers = ⌈b_r/(M−2)⌉·b_s + b_r = ${fmt(chunks)}·${fmt(bs)} + ${fmt(br)} = ${fmt(chunks * bs + br)}`, `seeks = 2⌈b_r/(M−2)⌉ = ${fmt(2 * chunks)}`] };
  },
  inlj(nr, br, c) { return { tr: br + nr * c.tr, sk: br + nr * c.sk, text: [`indexed nested-loop join: read the outer, look every outer tuple up in the inner's index (c = ${fmt(c.tr)} transfers, ${fmt(c.sk)} seeks)`,
    `transfers = b_r + n_r·c = ${fmt(br)} + ${fmt(nr)}·${fmt(c.tr)} = ${fmt(br + nr * c.tr)}`, `seeks = b_r + n_r·c = ${fmt(br)} + ${fmt(nr)}·${fmt(c.sk)} = ${fmt(br + nr * c.sk)}`] }; },
  merge(br, bs, bb = 1) { const sk = ceil(br / bb) + ceil(bs / bb); return { tr: br + bs, sk, text: [`merge join on sorted inputs: read each once`, `transfers = b_r + b_s = ${fmt(br + bs)}, seeks = ⌈b_r/b_b⌉ + ⌈b_s/b_b⌉ = ${fmt(sk)}`] }; },
  hash(br, bs, M, bb = 1) {
    // s is the build input (the smaller one)
    if (bs <= M - 2) return { tr: br + bs, sk: 2, text: [`hash join: the build input fits in memory (b_s ≤ M − 2), no partitioning`, `transfers = b_r + b_s = ${fmt(br + bs)}, seeks = 2`] };
    const nh = ceil(bs / M);
    if (nh < M) { const tr = 3 * (br + bs) + 4 * nh, sk = 2 * (ceil(br / bb) + ceil(bs / bb)) + 2 * nh;
      return { tr, sk, text: [`hash join: n_h = ⌈b_s/M⌉ = ${nh} partitions, no recursive partitioning (n_h < M)`, `transfers = 3(b_r + b_s) + 4·n_h = 3·${fmt(br + bs)} + 4·${nh} = ${fmt(tr)}`, `seeks = 2(⌈b_r/b_b⌉ + ⌈b_s/b_b⌉) + 2·n_h = ${fmt(sk)}`] }; }
    const fan = max(2, floor(M / bb) - 1), passes = max(1, ceil(L2(bs) / L2(fan) - 1));
    const tr = 2 * (br + bs) * passes + br + bs, sk = 2 * (ceil(br / bb) + ceil(bs / bb)) * passes;
    return { tr, sk, text: [`hash join with recursive partitioning: ⌈log_${fan}(b_s) − 1⌉ = ${passes} partitioning passes`, `transfers = 2(b_r + b_s)·passes + b_r + b_s = ${fmt(tr)}`, `seeks = 2(⌈b_r/b_b⌉ + ⌈b_s/b_b⌉)·passes = ${fmt(sk)}`] };
  },
};
// what is minimized: time (transfers·tT + seeks·tS), or only block transfers when the stats say "count transfers"
export const timeOf = (c, S) => S.metric === 'transfers' ? c.tr : c.tr * S.tT + c.sk * S.tS;

/* ---------------- estimation ---------------- */
// attrs: Map 'alias.col' -> {V, min, max, width, key, index, base:{table, n}}
function findAttr(attrs, c) {
  if (c.t) return attrs.get(`${c.t}.${c.n}`.toLowerCase()) || null;
  const hits = [...attrs.entries()].filter(([k]) => k.split('.').pop() === c.n.toLowerCase());
  return hits.length === 1 ? hits[0][1] : null;
}
const constOf = e => e.k === 'num' ? e.v : e.k === 'str' ? e.v : e.k === 'un' && e.op === '-' && e.e.k === 'num' ? -e.e.v : undefined;
// selectivity of a condition: {s, why}
export function selectivity(e, attrs, n) {
  const g = (s, why) => ({ s: max(0, min(1, s)), why });
  if (e.k === 'bin' && e.op === 'AND') { const a = selectivity(e.l, attrs, n), b = selectivity(e.r, attrs, n); return g(a.s * b.s, `${a.why} · ${b.why}`); }
  if (e.k === 'bin' && e.op === 'OR') { const a = selectivity(e.l, attrs, n), b = selectivity(e.r, attrs, n); return g(1 - (1 - a.s) * (1 - b.s), `1 − (1 − ${fmt(a.s, 4)})(1 − ${fmt(b.s, 4)})`); }
  if (e.k === 'un' && e.op === 'NOT') { const a = selectivity(e.e, attrs, n); return g(1 - a.s, `1 − ${fmt(a.s, 4)}`); }
  if (e.k === 'bin' && ['=', '<>', '<', '<=', '>', '>='].includes(e.op)) {
    let col = e.l, val = e.r, op = e.op;
    if (col.k !== 'col' && e.r.k === 'col') { col = e.r; val = e.l; op = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' }[op] || op; }
    if (col.k === 'col') {
      const A = findAttr(attrs, col); const name = exprStr(col);
      if (val.k === 'col') { const B = findAttr(attrs, val); if (op === '=') { const V = max(A?.V || n, B?.V || n); return g(1 / V, `1/max(V(${name}), V(${exprStr(val)})) = 1/${fmt(V)}`); } return g(1 / 2, `½ (two columns compared, no better guess)`); }
      const v = constOf(val);
      if (!A) return g(op === '=' ? 0.1 : op === '<>' ? 0.9 : 0.5, `no statistics for ${name}: guess ${op === '=' ? '1/10' : op === '<>' ? '9/10' : '½'}`);
      if (op === '=') return A.key ? g(1 / n, `${name} is a key: 1/n = 1/${fmt(n)}`) : g(1 / A.V, `1/V(${name}) = 1/${fmt(A.V)}`);
      if (op === '<>') return g(1 - 1 / A.V, `1 − 1/V(${name}) = 1 − 1/${fmt(A.V)}`);
      if (typeof v === 'number' && A.min != null && A.max != null && A.max > A.min) {
        const lo = op === '<' || op === '<='; const s = lo ? (v - A.min) / (A.max - A.min) : (A.max - v) / (A.max - A.min);
        return g(s, lo ? `(v − min)/(max − min) = (${v} − ${A.min})/(${A.max} − ${A.min})` : `(max − v)/(max − min) = (${A.max} − ${v})/(${A.max} − ${A.min})`);
      }
      return g(1 / 2, `no min / max for ${name}: guess ½`);
    }
  }
  if (e.k === 'between' && e.e.k === 'col') { const A = findAttr(attrs, e.e); const lo = constOf(e.lo), hi = constOf(e.hi);
    if (A && A.min != null && A.max != null && typeof lo === 'number' && typeof hi === 'number' && A.max > A.min) { const s = (hi - lo) / (A.max - A.min); return g(e.not ? 1 - s : s, `${e.not ? '1 − ' : ''}(hi − lo)/(max − min) = (${hi} − ${lo})/(${A.max} − ${A.min})`); }
    return g(e.not ? 0.75 : 0.25, `no min / max: guess ${e.not ? '¾' : '¼'}`); }
  if (e.k === 'in' && e.list && e.e.k === 'col') { const A = findAttr(attrs, e.e); const V = A ? A.V : 10; const s = min(1, e.list.length / V); return g(e.not ? 1 - s : s, `${e.not ? '1 − ' : ''}k/V = ${e.list.length}/${fmt(V)}`); }
  if (e.k === 'like') return g(e.not ? 0.9 : 0.1, `LIKE: guess ${e.not ? '9/10' : '1/10'}`);
  if (e.k === 'isnull') return g(e.not ? 0.9 : 0.1, `IS ${e.not ? 'NOT ' : ''}NULL: guess ${e.not ? '9/10' : '1/10'}`);
  return g(0.5, `${exprStr(e).slice(0, 30)}: no statistics, guess ½`);
}
function blocks(n, l, S) { const f = max(1, floor(S.B / max(1, l))); return { f, b: max(n > 0 ? 1 : 0, ceil(n / f)) }; }
function scaleV(attrs, n) { const out = new Map(); for (const [k, a] of attrs) out.set(k, { ...a, V: max(1, min(a.V, Math.round(n) || 1)) }); return out; }

export function estimate(sqlText, S, opts = {}) {
  const q = parseQuery(sqlText);
  const db = new Database();
  for (const t of S.tables.values()) db.tables.set(t.name.toLowerCase(), { name: t.name, cols: [...t.attrs.values()].map(a => ({ name: a.name, k: a.name.toLowerCase() })), pk: [], uniques: [], fks: [], checks: [], rows: [] });
  const plan = db.plan(q, { db, ctes: new Map() }, true);
  const E = new Estimator(S, db, opts);
  const est = E.node(plan);
  const res = { plan, est, total: E.total(plan), S, notes: E.notes };
  // join order: search left-deep orders when the FROM part is only inner joins of tables
  const from = findFrom(plan);
  if (from && from.node.op === 'join') {
    const leaves = [], conds = []; let ok = true;
    (function walk(n) { if (n.op === 'join') { if (!['inner', 'cross'].includes(n.jtype)) ok = false; conds.push(...conjuncts(n.cond)); n.kids.forEach(walk); } else if (n.op === 'scan' && n.src === 'table') leaves.push(n); else ok = false; })(from.node);
    if (ok && leaves.length >= 2 && leaves.length <= 8) {
      const dp = E.joinOrder(leaves, conds);
      res.dp = dp;
      if (dp.best && dp.best.time < E.total(from.node).time - 1e-9) {
        const alt = replaceFrom(plan, from.node, dp.best.node); const E2 = new Estimator(S, db, opts); E2.node(alt);
        res.better = { plan: alt, total: E2.total(alt), order: dp.best.label };
      }
    }
  }
  return res;
}
function findFrom(n, parent) { if (n.op === 'join' || n.op === 'scan') return { node: n, parent }; for (const k of n.kids || []) { if (n.op === 'subquery') return null; const f = findFrom(k, n); if (f) return f; } return null; }
function replaceFrom(n, from, repl) { if (n === from) return repl; const c = { ...n }; if (n.kids) c.kids = n.kids.map(k => replaceFrom(k, from, repl)); return c; }

class Estimator {
  constructor(S, db, opts) { this.S = S; this.db = db; this.opts = opts; this.notes = []; }
  total(node) { let tr = 0, sk = 0; (function walk(n) { if (n.est) { tr += n.est.tr; sk += n.est.sk; } (n.kids || []).forEach(walk); })(node); return { tr, sk, time: timeOf({ tr, sk }, this.S) }; }
  set(node, e) { e.time = timeOf(e, this.S); e.f = blocks(e.n, e.l, this.S).f; e.b = e.b ?? blocks(e.n, e.l, this.S).b;
    if (this.opts.materialize && node.parentBlocking) { e.tr += e.b; e.sk += 1; e.lines.push(`write the result for the next operator: +${fmt(e.b)} transfers, +1 seek`); e.time = timeOf(e, this.S); }
    node.est = e; return e; }
  node(n) {
    const S = this.S; (n.kids || []).forEach(k => { k.parentBlocking = n.op !== 'project' && n.op !== 'limit' && n.op !== 'filter' && n.op !== 'having'; });
    switch (n.op) {
      case 'one': return this.set(n, { n: 1, l: 1, attrs: new Map(), tr: 0, sk: 0, lines: [] });
      case 'scan': return this.scan(n);
      case 'subquery': { const k = this.node(n.kids[0]); const attrs = new Map(); for (const [key, a] of k.attrs) attrs.set(`${n.alias}.${key.split('.').pop()}`.toLowerCase(), a);
        return this.set(n, { n: k.n, l: k.l, attrs, tr: 0, sk: 0, lines: [`rename to ${n.alias}`] }); }
      case 'join': return this.join(n);
      case 'filter': case 'having': { const k = this.node(n.kids[0]); const s = selectivity(n.cond, k.attrs, k.n); const out = k.n * s.s;
        return this.set(n, { n: out, l: k.l, attrs: scaleV(k.attrs, out), tr: 0, sk: 0, lines: [`n = ${fmt(k.n)} · ${s.why} = ${fmt(out)}`, 'applied on the fly as rows pass (no extra I/O)'] }); }
      case 'group': {
        const k = this.node(n.kids[0]); let groups = 1; const why = [];
        for (const b of n.by) { const A = b.k === 'col' ? findAttr(k.attrs, b) : null; const V = A ? A.V : max(1, k.n / 10); groups *= V; why.push(`V(${exprStr(b)}) = ${fmt(V)}`); }
        groups = n.by.length ? min(groups, k.n) : 1;
        const attrs = new Map(); for (const b of n.by) { const A = b.k === 'col' ? findAttr(k.attrs, b) : null; if (A) attrs.set(exprStr(b).toLowerCase(), A); }
        const l = n.by.reduce((s, b) => s + ((b.k === 'col' && findAttr(k.attrs, b)?.width) || 8), 0) + 8 * new Set(n.aggs.map(a => exprStr(a))).size;
        const kb = k.b; const lines = [n.by.length ? `groups = ${why.join(' · ')} (at most n) = ${fmt(groups)}` : 'no GROUP BY: one row'];
        let c = { tr: 0, sk: 0 };
        if (n.by.length && kb > S.M) { c = F.sort(kb, S.M, S.bb); lines.push('sort the input by the group columns (it does not fit in memory):', ...c.text); }
        else lines.push(n.by.length ? `the groups fit in memory (b = ${fmt(kb)} ≤ M = ${S.M}): hash them while reading, no extra I/O` : 'computed while reading, no extra I/O');
        return this.set(n, { n: groups, l, attrs, tr: c.tr, sk: c.sk, lines });
      }
      case 'project': { const k = this.node(n.kids[0]); let l = 0; const attrs = new Map();
        for (const it of n.items) { if (it.star) { l = k.l; for (const [a, v] of k.attrs) attrs.set(a, v); continue; } const A = it.e.k === 'col' ? findAttr(k.attrs, it.e) : null; l += A ? A.width : 8; if (A) attrs.set((it.alias || exprStr(it.e)).toLowerCase(), A); }
        return this.set(n, { n: k.n, l: max(1, min(l, k.l || l)), attrs, tr: 0, sk: 0, lines: [`keep ${n.items.length} column${n.items.length > 1 ? 's' : ''}: tuple width ${fmt(l)} bytes (π does not remove duplicates)`] }); }
      case 'distinct': { const k = this.node(n.kids[0]); let V = 1; for (const a of k.attrs.values()) V *= a.V; const out = min(k.n, V || k.n);
        const lines = [`distinct rows ≤ product of V of the columns = ${fmt(out)}`]; let c = { tr: 0, sk: 0 };
        if (k.b > S.M) { c = F.sort(k.b, S.M, S.bb); lines.push('sort to find duplicates:', ...c.text); } else lines.push('fits in memory: no extra I/O');
        return this.set(n, { n: out, l: k.l, attrs: scaleV(k.attrs, out), tr: c.tr, sk: c.sk, lines }); }
      case 'sort': { const k = this.node(n.kids[0]); const c = F.sort(k.b, S.M, S.bb); return this.set(n, { n: k.n, l: k.l, attrs: k.attrs, tr: k.b > S.M ? c.tr : 0, sk: k.b > S.M ? c.sk : 0, lines: k.b > S.M ? c.text : [`fits in memory (b = ${fmt(k.b)} ≤ M = ${S.M}): sorted in memory, no extra I/O`] }); }
      case 'limit': { const k = this.node(n.kids[0]); const out = n.n == null ? k.n : min(k.n, Number(n.n)); return this.set(n, { n: out, l: k.l, attrs: k.attrs, tr: 0, sk: 0, lines: [`first ${n.n ?? 'all'} rows`] }); }
      case 'setop': { const [a, b] = n.kids.map(k => this.node(k)); let out; const lines = [];
        if (n.kind === 'UNION') out = n.all ? a.n + b.n : a.n + b.n; else if (n.kind === 'INTERSECT') out = min(a.n, b.n); else out = a.n;
        lines.push(`${n.kind}: at most ${fmt(out)} rows`); let tr = 0, sk = 0;
        if (!n.all) { for (const x of [a, b]) if (x.b > S.M) { const c = F.sort(x.b, S.M, S.bb); tr += c.tr; sk += c.sk; lines.push('sort one side to remove duplicates:', ...c.text); } lines.push(`then merge: read both, ${fmt(a.b + b.b)} transfers`); tr += a.b + b.b; sk += 2; }
        return this.set(n, { n: out, l: max(a.l, b.l), attrs: a.attrs, tr, sk, lines }); }
      case 'window': { const k = this.node(n.kids[0]); const c = F.sort(k.b, S.M, S.bb); const big = k.b > S.M;
        return this.set(n, { n: k.n, l: k.l + 8 * n.fns.length, attrs: k.attrs, tr: big ? c.tr : 0, sk: big ? c.sk : 0, lines: [`window functions: sort by PARTITION BY / ORDER BY${big ? ':' : ' in memory, no I/O'}`, ...(big ? c.text : [])] }); }
      case 'values': return this.set(n, { n: n.rows.length, l: 8 * n.rows[0].length, attrs: new Map(), tr: 0, sk: 0, lines: [`${n.rows.length} rows written in the query, no I/O`] });
    }
    return this.set(n, { n: 1, l: 8, attrs: new Map(), tr: 0, sk: 0, lines: ['not estimated'] });
  }
  base(n) {
    const S = this.S;
    if (n.src === 'cte') { const p = this.db.plan(n.cte.q, { db: this.db, ctes: new Map() }, true); const e = this.node(p); const attrs = new Map(); for (const [k, a] of e.attrs) attrs.set(`${n.alias}.${k.split('.').pop()}`.toLowerCase(), a); return { name: n.name, n: e.n, l: e.l, b: e.b, f: e.f, attrs, table: null }; }
    const t = S.tables.get(n.name.toLowerCase()); if (!t) throw new Error(`No statistics for table ${n.name}. Add a "table ${n.name} rows …" line.`);
    const attrs = new Map(); for (const a of t.attrs.values()) attrs.set(`${n.alias}.${a.name}`.toLowerCase(), { ...a, base: t });
    return { name: t.name, n: t.n, l: t.l, b: t.b, f: t.f, attrs, table: t };
  }
  scan(n) {
    const S = this.S, T = this.base(n);
    const lines = [`${T.name}: n = ${fmt(T.n)} tuples, l = ${fmt(T.l)} B, f = ⌊B/l⌋ = ⌊${S.B}/${fmt(T.l)}⌋ = ${T.f}, b = ⌈n/f⌉ = ${fmt(T.b)}`];
    if (!n.filter) { return this.set(n, { n: T.n, l: T.l, b: T.b, attrs: T.attrs, tr: 0, sk: 0, lines: [...lines, 'read by the operator above (its formula counts the reading)'], access: 'pipelined', base: T }); }
    const s = selectivity(n.filter, T.attrs, T.n); const out = T.n * s.s; const bOut = blocks(out, T.l, S).b;
    lines.push(`σ ${exprStr(n.filter)}: n = ${fmt(T.n)} · ${s.why} = ${fmt(out)} tuples`);
    // access paths: linear scan, or an index on one of the conditions
    const conds = conjuncts(n.filter); const options = [];
    const keyEq = conds.some(c => c.k === 'bin' && c.op === '=' && ((c.l.k === 'col' && constOf(c.r) !== undefined && findAttr(T.attrs, c.l)?.key) || (c.r.k === 'col' && constOf(c.l) !== undefined && findAttr(T.attrs, c.r)?.key)));
    options.push({ name: 'linear scan', ...F.linear(T.b, keyEq && conds.length === 1) });
    for (const c of conds) {
      let col = null, eq = false, cs = null;
      if (c.k === 'bin' && ['=', '<', '<=', '>', '>='].includes(c.op)) { if (c.l.k === 'col' && constOf(c.r) !== undefined) col = c.l; else if (c.r.k === 'col' && constOf(c.l) !== undefined) col = c.r; eq = c.op === '='; }
      if (c.k === 'between' && c.e.k === 'col') col = c.e;
      if (!col) continue; const A = findAttr(T.attrs, col); if (!A || !A.index) continue;
      if (A.index.type === 'hash' && !eq) continue;
      cs = selectivity(c, T.attrs, T.n); const nm = max(1, T.n * cs.s), bm = max(1, ceil(nm / T.f));
      options.push({ name: `${A.index.type === 'hash' ? 'hash' : A.index.clustered ? 'clustering B+ tree' : 'secondary B+ tree'} index on ${A.name}`, ...F.index(A.index, eq, A.key, nm, bm), note: `matches through the index: n = ${fmt(nm)}, b = ${fmt(bm)}` + (conds.length > 1 ? '; the other conditions are checked on the fetched rows' : '') });
    }
    options.forEach(o => o.time = timeOf(o, S)); options.sort((a, b) => a.time - b.time);
    const best = options[0];
    lines.push(`access path: ${best.name}`, ...best.text); if (best.note) lines.push(best.note);
    return this.set(n, { n: out, l: T.l, b: bOut, attrs: scaleV(T.attrs, out), tr: best.tr, sk: best.sk, lines, options, access: best.name, base: T });
  }
  join(n) {
    const S = this.S; const [L, R] = n.kids; const r = this.node(L), s = this.node(R);
    const lines = []; const conds = conjuncts(n.cond);
    const la = new Set([...r.attrs.keys()]), ra = new Set([...s.attrs.keys()]);
    const side = (c) => { const k = c.t ? `${c.t}.${c.n}`.toLowerCase() : null; if (k) return la.has(k) ? 'l' : ra.has(k) ? 'r' : null;
      const lk = [...la].some(x => x.endsWith('.' + c.n.toLowerCase())), rk = [...ra].some(x => x.endsWith('.' + c.n.toLowerCase())); return lk && !rk ? 'l' : rk && !lk ? 'r' : null; };
    const equi = [], other = [];
    for (const c of conds) { if (c.k === 'bin' && c.op === '=' && c.l.k === 'col' && c.r.k === 'col') { const a = side(c.l), b = side(c.r);
      if (a === 'l' && b === 'r') { equi.push({ l: c.l, r: c.r, c }); continue; } if (a === 'r' && b === 'l') { equi.push({ l: c.r, r: c.l, c }); continue; } } other.push(c); }
    let out = r.n * s.n; const why = [`n_r · n_s = ${fmt(r.n)} · ${fmt(s.n)}`];
    for (const e of equi) { const A = findAttr(r.attrs, e.l), B = findAttr(s.attrs, e.r); const V = max(A?.V || 1, B?.V || 1);
      out /= V; why.push(`/ max(V(${exprStr(e.l)}), V(${exprStr(e.r)})) = / ${fmt(V)}`); }
    for (const c of other) { const sl = selectivity(c, new Map([...r.attrs, ...s.attrs]), r.n * s.n); out *= sl.s; why.push(`· ${sl.why}`); }
    if (n.jtype === 'left') { out = max(out, r.n); why.push('(left join keeps every left row)'); }
    if (n.jtype === 'right') { out = max(out, s.n); why.push('(right join keeps every right row)'); }
    if (n.jtype === 'full') { out = max(out, r.n + s.n - min(r.n, s.n)); why.push('(full join keeps every row of both)'); }
    const l = r.l + s.l; lines.push(`size: ${why.join(' ')} = ${fmt(out)} tuples, l = ${fmt(r.l)} + ${fmt(s.l)} = ${fmt(l)} B`);
    const br = max(1, r.b), bs = max(1, s.b); const options = [];
    lines.push(`inputs: r = ${opShort(L)} (n_r = ${fmt(r.n)}, b_r = ${fmt(br)}), s = ${opShort(R)} (n_s = ${fmt(s.n)}, b_s = ${fmt(bs)}), M = ${S.M}`);
    const outerOk = !['left', 'right', 'full'].includes(n.jtype);
    options.push({ name: 'nested-loop join, r outer', ...F.nlj(r.n, br, bs) });
    options.push({ name: 'block nested-loop join, r outer', ...F.bnlj(br, bs, S.M) });
    if (outerOk) options.push({ name: 'block nested-loop join, s outer', ...F.bnlj(bs, br, S.M), swap: true });
    if (equi.length) {
      // indexed nested loop: the inner is a table with an index on the join column
      const tryIdx = (outer, inner, innerNode, col, swap) => { if (innerNode.op !== 'scan' || !inner.base) return;
        const A = findAttr(this.base(innerNode).attrs, col); if (!A || !A.index) return;
        const T = inner.base; const nm = A.key ? 1 : max(1, T.n / A.V); const c = F.index(A.index, true, A.key, nm, max(1, ceil(nm / T.f)));
        const o = F.inlj(outer.n, max(1, outer.b), c); o.text.unshift(`lookup c in ${T.name}.${A.name} (${A.index.type}${A.index.clustered ? ', clustered' : ''}): ${c.text[c.text.length - 1]}`);
        if (innerNode.filter) o.text.push(`the condition ${exprStr(innerNode.filter)} on ${T.name} is checked on the fetched rows`);
        options.push({ name: `indexed nested-loop join, index on ${T.name}.${A.name}`, ...o, swap, inlj: innerNode }); };
      tryIdx(r, s, R, equi[0].r, false); if (outerOk) tryIdx(s, r, L, equi[0].l, true);
      // merge join: sort what is not sorted already
      const sorted = (node, col) => node.op === 'scan' && !node.filter && findAttr(this.base(node).attrs, col)?.index?.clustered && findAttr(this.base(node).attrs, col)?.index?.type === 'btree';
      const m = F.merge(br, bs, S.bb); const mo = { name: 'merge join', tr: m.tr, sk: m.sk, text: [] };
      for (const [x, b, node, col, nm] of [[r, br, L, equi[0].l, 'r'], [s, bs, R, equi[0].r, 's']]) {
        if (sorted(node, col)) { mo.text.push(`${nm} is already sorted on ${exprStr(col)} (clustering index)`); continue; }
        const c = F.sort(b, S.M, S.bb); mo.tr += c.tr; mo.sk += c.sk; mo.text.push(`sort ${nm} on ${exprStr(col)}:`, ...c.text.map(t => '  ' + t)); }
      mo.text.push(...m.text, `total transfers = ${fmt(mo.tr)}, seeks = ${fmt(mo.sk)}`); options.push(mo);
      const buildS = bs <= br || !outerOk; const h = buildS ? F.hash(br, bs, S.M, S.bb) : F.hash(bs, br, S.M, S.bb);
      options.push({ name: `hash join, build on ${buildS ? 's' : 'r'}`, ...h, text: [`build input = the smaller one (${buildS ? 's' : 'r'}), probe with the other`, ...h.text] });
    }
    options.forEach(o => o.time = timeOf(o, S)); options.sort((a, b) => a.time - b.time);
    const best = options[0];
    lines.push(`chosen: ${best.name}`, ...best.text);
    if (best.inlj) { const ie = best.inlj.est; if (ie && (ie.tr || ie.sk)) { lines.push(`(the inner is not scanned on its own: its ${fmt(ie.tr)} transfers drop out)`); ie.tr = 0; ie.sk = 0; ie.time = 0; ie.lines.push('reached through the index of the join above'); } }
    return this.set(n, { n: out, l, attrs: scaleV(new Map([...r.attrs, ...s.attrs]), out), tr: best.tr, sk: best.sk, lines, options, algo: best.name });
  }
  // Selinger-style search over left-deep join orders (dynamic programming over subsets)
  joinOrder(leaves, conds) {
    const N = leaves.length, rows = [];
    const aliasesOf = mask => leaves.filter((_, i) => mask & (1 << i)).map(l => l.alias.toLowerCase());
    const refsOf = c => { const out = new Set(); const walk = e => { if (!e || typeof e !== 'object') return; if (e.k === 'col') { if (e.t) out.add(e.t.toLowerCase()); else { const o = leaves.find(l => this.base(l).attrs.has(`${l.alias}.${e.n}`.toLowerCase())); if (o) out.add(o.alias.toLowerCase()); } return; } Object.values(e).forEach(v => Array.isArray(v) ? v.forEach(walk) : v && typeof v === 'object' && walk(v)); }; walk(c); return out; };
    const cr = conds.map(c => ({ c, refs: refsOf(c) }));
    const best = new Map();
    const fresh = l => ({ ...l, est: undefined, kids: undefined });
    leaves.forEach((l, i) => { const node = fresh(l); this.node(node); best.set(1 << i, { node, label: l.alias, ...this.total(node) }); });
    for (let size = 2; size <= N; size++) {
      for (let mask = 1; mask < (1 << N); mask++) {
        if (popcount(mask) !== size) continue;
        let bestHere = null; const tried = [];
        for (let i = 0; i < N; i++) { if (!(mask & (1 << i))) continue; const rest = mask & ~(1 << i); const left = best.get(rest); if (!left) continue;
          const la = new Set(aliasesOf(rest)), all = new Set(aliasesOf(mask)); const a = leaves[i].alias.toLowerCase();
          const jc = cr.filter(x => x.refs.has(a) && [...x.refs].every(r => all.has(r)) && [...x.refs].some(r => la.has(r))).map(x => x.c);
          const connected = jc.length > 0;
          const node = { op: 'join', jtype: jc.length ? 'inner' : 'cross', cond: andAll(jc), kids: [cloneTree(left.node), fresh(leaves[i])] };
          this.node(node); const tot = this.total(node);
          const cand = { node, label: `(${left.label} ⋈ ${leaves[i].alias})`, ...tot, n: node.est.n, connected };
          tried.push(cand);
          if (!bestHere || (cand.connected && !bestHere.connected) || (cand.connected === bestHere.connected && cand.time < bestHere.time)) bestHere = cand;
        }
        if (bestHere) { best.set(mask, bestHere); rows.push({ set: aliasesOf(mask).join(', '), order: bestHere.label, n: bestHere.n, tr: bestHere.tr, sk: bestHere.sk, time: bestHere.time, algo: bestHere.node.est.algo, tried: tried.length, cross: !bestHere.connected }); }
      }
    }
    return { rows, best: best.get((1 << N) - 1) };
  }
}
function popcount(x) { let c = 0; while (x) { c += x & 1; x >>= 1; } return c; }
function cloneTree(n) { const c = { ...n }; if (n.est) c.est = { ...n.est, lines: n.est.lines.slice() }; if (n.kids) c.kids = n.kids.map(cloneTree); return c; }
function opShort(n) { return n.op === 'scan' ? (n.filter ? `σ(${n.alias})` : n.alias) : n.op === 'join' ? 'the join below' : opLabel(n).slice(0, 30); }
