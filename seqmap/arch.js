// Architecture views of a whole project, for whoever has to see it from above and change it:
//   dataView: the data / domain classes against who creates, reads, updates and deletes them (classes or entry points)
//   whatIf:   a drafted change (move files or folders, remove files, cut a dependency) and what it does to the
//             project's modules: dependencies added and dropped, cycles made and broken, the files to touch, what breaks
// Nothing here draws; the bench renders the answers.
import { lifecycle } from './lifecycle.js';
import { roleOf } from './core.js';
import { exploreIndex, fileDeps, fileKind, startHere } from './explore.js';

const ROLE_ORDER = ['controller', 'ui', 'service', 'integration', 'repository', 'other', 'data', 'library'];
const isTest = (graph, path) => !!path && fileKind(graph, path).k === 'test';
const fileOfT = (graph, fqn) => { const t = graph.types.get(fqn); return t && t.file ? t.file.path : null; };

// ---------------------------------------------------------------------------------------------------------------
// the data view: rows are the data and domain classes, columns who touches them, a cell the letters C R U D
// (and P: only passes one along); every letter keeps the lines it comes from
// ---------------------------------------------------------------------------------------------------------------
export const CRUD = { C: 'creates', R: 'reads', U: 'changes', D: 'deletes', P: 'passes along' };
const letterOf = (stage, e) => stage === 'born' ? (e.how === 'loaded' ? 'R' : 'C') : stage === 'changed' ? 'U' : stage === 'read' ? 'R'
  : stage === 'ended' ? (e.how === 'deleted' ? 'D' : 'U') : stage === 'passed' ? 'P' : null;
const EV_CAP = 25;

// the main type of each file (named like the file, else the first one)
function mainTypes(graph) {
  const by = new Map(); for (const t of graph.types.values()) if (t.file && !t.facade) { if (!by.has(t.file.path)) by.set(t.file.path, []); by.get(t.file.path).push(t); }
  const out = new Map(); for (const [p, ts] of by) { const base = p.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
    out.set(p, (ts.find(t => t.simple.toLowerCase() === base) || ts.sort((a, b) => (a.line || 0) - (b.line || 0))[0]).fqn); }
  return out;
}
// which classes are data: entities, DTOs, records, data classes, and the domain classes that hold state others use
export function dataTypes(graph, { keep = null, tests = false } = {}) {
  const main = mainTypes(graph), out = [];
  for (const t of graph.types.values()) {
    if (!t.file || t.facade || t.kind === 'enum' || (keep && !keep(t.fqn)) || (!tests && isTest(graph, t.file.path))) continue;
    const role = roleOf(graph, t.fqn), k = fileKind(graph, t.file.path).k;
    if (role === 'data' || ((k === 'model' || k === 'data') && (main.get(t.file.path) === t.fqn || t.outer))) out.push(t);
  }
  return out;
}

// reach of a method through the call graph (itself included); a call that could go to many implementations
// (Function.apply, a handler interface) is not followed: it would make every flow reach everything
export const FAN = 3;
function reachOf(graph, id, limit) { const seen = new Set([id]), q = [id];
  while (q.length && seen.size < limit) { const x = q.shift();
    for (const e of graph.edges.get(x) || []) if (e.targets.length <= FAN) for (const t of e.targets) { const m = graph.methods.get(t.id); if (!m || m.external || seen.has(t.id)) continue; seen.add(t.id); q.push(t.id); } }
  return seen; }

// each class's lifecycle, once per project (the data view asks for many, in both of its modes)
const LC = new WeakMap();
const lifeOf = (graph, fqn) => { let M = LC.get(graph); if (!M) LC.set(graph, M = new Map()); if (!M.has(fqn)) M.set(fqn, lifecycle(graph, fqn, { cap: 400 })); return M.get(fqn); };

// the data view as a job: step(ms) reads data classes for about that long and says whether it is done, so a page
// can do it between frames on a big project (each class means a search through the whole project)
// -> job { total, done, step(ms) -> bool, result() }
export function dataViewJob(graph, { by = 'class', keep = null, tests = false, maxRows = 80, maxCols = 40, reach = 3000 } = {}) {
  const types = dataTypes(graph, { keep, tests });
  const rows = [], cells = new Map(), colInfo = new Map();
  const put = (ri, ck, L, e) => { const k = ri + '|' + ck; let c = cells.get(k); if (!c) cells.set(k, c = {}); const s = c[L] || (c[L] = { n: 0, ev: [] });
    s.n++; if (s.ev.length < EV_CAP && !s.ev.some(x => x.path === e.path && x.line === e.line)) s.ev.push(e); };
  // the columns an event belongs to
  let colsOf;
  if (by === 'entry') {
    const S = startHere(graph), entries = [];
    for (const g of ['http', 'listen', 'page', 'main', 'other']) for (const x of S.groups[g] || []) if (x.id) entries.push({ ...x, group: g });
    entries.sort((a, b) => (b.n || 0) - (a.n || 0)); const pick = entries.slice(0, maxCols * 2);
    const at = new Map();   // method -> entry keys whose calls reach it
    for (const x of pick) { for (const mid of reachOf(graph, x.id, reach)) { if (!at.has(mid)) at.set(mid, []); at.get(mid).push(x.id); }
      const m = graph.methods.get(x.id); colInfo.set(x.id, { key: x.id, k: 'm', name: x.display, label: x.label, group: x.group, role: m ? roleOf(graph, m.owner.fqn) : 'other', file: x.file, line: x.line }); }
    colsOf = e => e.where && e.where.k === 'm' ? at.get(e.where.id) || [] : [];
  } else {
    colsOf = e => { if (!e.where || e.where.k !== 'm') return []; const m = graph.methods.get(e.where.id); if (!m || m.external) return [];
      if (!tests && isTest(graph, m.file)) return [];
      const o = m.owner; if (!colInfo.has(o.fqn)) colInfo.set(o.fqn, { key: o.fqn, k: 't', name: o.name, role: o.facade ? 'other' : roleOf(graph, o.fqn), file: o.file ? o.file.path : m.file, line: o.line || 1, facade: !!o.facade });
      return [o.fqn]; };
  }
  // an event that comes through a call of `via` from `where`: only when that call is not one of many possible targets
  // (a converter's apply() is not called by every class that calls apply() on some Function)
  const sure = new Map(), direct = (whereId, viaId) => { const k = whereId + '>' + viaId; if (sure.has(k)) return sure.get(k);
    const es = (graph.edges.get(whereId) || []).filter(e => e.targets.some(t => t.id === viaId));
    const ok = !es.length || es.some(e => e.targets.length <= FAN); sure.set(k, ok); return ok; };
  const one = t => {
    const L = lifeOf(graph, t.fqn); if (!L) return;
    const ri = rows.length, row = { id: t.fqn, name: t.name, role: roleOf(graph, t.fqn), kind: t.kind, file: t.file.path, line: t.line, n: { C: 0, R: 0, U: 0, D: 0, P: 0 } };
    rows.push(row);
    for (const stage of ['born', 'changed', 'read', 'ended', 'passed']) for (const e of L.stages[stage]) {
      const Lt = letterOf(stage, e); if (!Lt) continue;
      if (e.viaId && e.where && e.where.k === 'm' && !direct(e.where.id, e.viaId)) continue;
      const ev = { path: e.path, line: e.line, text: e.text || '', how: e.how || stage, via: e.via || null, where: e.where || null, fields: e.fields || null };
      for (const ck of colsOf(e)) { if (by !== 'entry' && ck === t.fqn) continue; put(ri, ck, Lt, ev); }
      row.n[Lt]++;
    } };
  let i = 0;
  const job = { total: types.length, done: 0,
    step(ms = 30) { const until = Date.now() + ms; while (i < types.length) { one(types[i++]); job.done = i; if (Date.now() >= until) break; } return i >= types.length; },
    result() {
  // columns: the busiest, grouped by layer; rows: the most touched first
  const colRows = new Map(), colWrites = new Map(), rowCols = new Map(), rowWriters = new Map();
  for (const [k, c] of cells) { const [ri, ck] = [+k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)];
    colRows.set(ck, (colRows.get(ck) || 0) + 1); rowCols.set(ri, (rowCols.get(ri) || 0) + 1);
    if (c.C || c.U || c.D) { colWrites.set(ck, (colWrites.get(ck) || 0) + 1); rowWriters.set(ri, (rowWriters.get(ri) || 0) + 1); } }
  let cols = [...colInfo.values()].filter(c => colRows.get(c.key));
  cols.sort((a, b) => (colRows.get(b.key) || 0) - (colRows.get(a.key) || 0));
  const moreCols = Math.max(0, cols.length - maxCols); cols = cols.slice(0, maxCols);
  if (by !== 'entry') cols.sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || (colRows.get(b.key) || 0) - (colRows.get(a.key) || 0) || a.name.localeCompare(b.name));
  for (const c of cols) { c.rows = colRows.get(c.key) || 0; c.writes = colWrites.get(c.key) || 0; }
  rows.forEach((r, i) => { r.i = i; r.cols = rowCols.get(i) || 0; r.writers = rowWriters.get(i) || 0; });
  let shown = rows.filter(r => r.cols).sort((a, b) => b.cols - a.cols || a.name.localeCompare(b.name));
  const untouched = rows.filter(r => !r.cols).map(r => ({ id: r.id, name: r.name, file: r.file, line: r.line }));
  const moreRows = Math.max(0, shown.length - maxRows); shown = shown.slice(0, maxRows);
  // worth a look: data changed from many places, and classes that change many kinds of data
  const hot = [];
  for (const r of shown) if (r.writers >= 3) hot.push({ k: 'row', id: r.id, name: r.name, n: r.writers, text: `${r.name} is created, changed or deleted in ${r.writers} ${by === 'entry' ? 'flows' : 'classes'}` });
  for (const c of cols) if (c.writes >= 4) hot.push({ k: 'col', id: c.key, name: c.name, n: c.writes, text: `${c.name} creates, changes or deletes ${c.writes} kinds of data` });
  hot.sort((a, b) => b.n - a.n);
  return { by, rows: shown, cols, cells, moreRows, moreCols, untouched, hot: hot.slice(0, 8), total: types.length }; } };
  return job;
}
// -> { by, rows: [{ id, name, role, file, line, n: {C,R,U,D,P}, writers, cols, i }], cols: [{ key, name, role, file, line, k: 't' | 'm', label, rows, writes }],
//      cells: Map('row index|col key' -> { C: { n, ev: [...] }, ... }), moreRows, moreCols, untouched, hot, total }
export function dataView(graph, opts = {}) { const j = dataViewJob(graph, opts); while (!j.step(1e9)); return j.result(); }
export const cellOf = (D, row, col) => D.cells.get(row.i + '|' + col.key) || null;

// ---------------------------------------------------------------------------------------------------------------
// what if: a drafted change and what it does to the modules
//   changes: [{ kind: 'move', from: 'path/file.ts' | 'folder', to: 'folder' }, { kind: 'remove', path }, { kind: 'cut', a, b }]
// ---------------------------------------------------------------------------------------------------------------
const norm = p => String(p || '').trim().replace(/^\.?\/+/, '').replace(/\/+$/, '');
const under = (p, f) => !!f && (p === f || p.startsWith(f + '/'));

// the folders as levels: a folder with no files and one subfolder is one step with it (src/main/java/com/shop)
function moduleFn(paths, depth) {
  const root = { kids: new Map(), files: 0 };
  for (const p of paths) { const parts = p.split('/'); parts.pop(); let n = root; for (const x of parts) { if (!n.kids.has(x)) n.kids.set(x, { kids: new Map(), files: 0 }); n = n.kids.get(x); } n.files++; }
  const memo = new Map();
  return p => { if (memo.has(p)) return memo.get(p); const parts = p.split('/'); parts.pop(); let n = root, i = 0, lvl = 0; const acc = [];
    while (i < parts.length && lvl < depth) { n = n.kids.get(parts[i]); acc.push(parts[i]); i++;
      while (n && n.files === 0 && n.kids.size === 1 && i < parts.length) { n = n.kids.get(parts[i]); acc.push(parts[i]); i++; }
      lvl++; }
    const m = acc.length ? acc.join('/') + '/' : '(root)'; memo.set(p, m); return m; };
}
// strongly connected groups of two or more (Tarjan)
function cycles(nodes, edges) {
  const adj = new Map(nodes.map(n => [n, []])); for (const [a, b] of edges) { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b); }
  let idx = 0; const I = new Map(), low = new Map(), on = new Set(), st = [], out = [];
  const visit = v => { I.set(v, idx); low.set(v, idx); idx++; st.push(v); on.add(v);
    for (const w of adj.get(v) || []) { if (!I.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), I.get(w))); }
    if (low.get(v) === I.get(v)) { const c = []; let w; do { w = st.pop(); on.delete(w); c.push(w); } while (w !== v); if (c.length > 1) out.push(c.sort()); } };
  for (const v of adj.keys()) if (!I.has(v)) visit(v);
  return out;
}
// the lines in files of A that use files of B: calls, types taken or returned, extends, imports / includes
export function evidence(graph, A, B, cap = 300) {
  const out = [], seen = new Set(), lines = new Map();
  const lineOf = (path, l) => { if (!lines.has(path)) lines.set(path, (graph.sources.get(path) || '').split(/\r?\n/)); return (lines.get(path)[l - 1] || '').trim(); };
  const push = (path, line, how) => { const k = path + ':' + line; if (seen.has(k) || out.length >= cap) return; seen.add(k); out.push({ path, line, how, text: lineOf(path, line) }); };
  for (const [from, es] of graph.edges) { const m = graph.methods.get(from); if (!m || m.external || !A.has(m.file)) continue;
    for (const e of es) for (const t of e.targets) { const tm = graph.methods.get(t.id), tf = t.obj && graph.types.has(t.obj) ? fileOfT(graph, t.obj) : tm && !tm.external ? tm.file : null;
      if (tf && B.has(tf)) push(m.file, e.line, 'calls ' + (tm ? (tm.ctor ? 'new ' + tm.owner.name : tm.owner.name + '.' + tm.name) : t.id)); } }
  for (const [tid, ms] of exploreIndex(graph).usedBy) { const tf = fileOfT(graph, tid); if (!tf || !B.has(tf)) continue;
    for (const mid of ms) { const m = graph.methods.get(mid); if (m && !m.external && m.fn && A.has(m.file)) push(m.file, m.fn.line, 'takes or returns ' + graph.types.get(tid).name); } }
  for (const t of graph.types.values()) { if (!t.file || t.facade || !A.has(t.file.path)) continue;
    for (const a of (graph.ancestors && graph.ancestors(t.fqn)) || []) { const id = a.fqn || a, f = fileOfT(graph, id); if (f && B.has(f) && id !== t.fqn) push(t.file.path, t.line, 'extends ' + graph.types.get(id).name); } }
  const bases = [...new Set([...B].map(p => p.split('/').pop().replace(/\.[^.]+$/, '')).filter(b => /^[\w.-]+$/.test(b)))].slice(0, 400);
  if (bases.length) { const re = new RegExp(`\\b(${bases.map(b => b.replace(/[.-]/g, '\\$&')).join('|')})\\b`);
    for (const p of A) { const text = graph.sources.get(p); if (!text) continue; const ls = text.split(/\r?\n/);
      for (let i = 0; i < ls.length && i < 400; i++) { const l = ls[i]; if (!/^\s*(import\b|from\s+\S+\s+import\b|#\s*include\b|using\b|export\s.*\bfrom\b|(const|let|var)\s.*\brequire\s*\()/.test(l)) continue;
        const mt = l.match(re); if (mt) { const same = [...B].filter(f => f.split('/').pop().replace(/\.[^.]+$/, '') === mt[1]), target = same.find(f => l.includes(f.split('/').pop())) || same[0]; if (target) push(p, i + 1, 'imports ' + target.split('/').pop()); } } } }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}

const LANG_MOVE = {
  java: 'its package line and the imports in the files that use it (classes of its old package now need an import too)',
  kotlin: 'its package line and the imports in the files that use it',
  cpp: 'the #include paths in the files that include it (and its include guard)',
  python: 'the imports in the files that use it, and its own relative imports',
  ts: 'the import paths in the files that use it, and its own relative imports', tsx: 'the import paths in the files that use it, and its own relative imports' };
const LANG_OWN = { java: 'its package line', kotlin: 'its package line', cpp: 'its include guard and its own relative #includes', python: 'its own relative imports', ts: 'its own relative imports', tsx: 'its own relative imports' };
const langOfPath = (graph, p) => { for (const t of graph.types.values()) if (t.file && t.file.path === p) return t.file.lang; return /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/.test(p) ? 'cpp' : /\.py$/.test(p) ? 'python' : /\.kts?$/.test(p) ? 'kotlin' : /\.java$/.test(p) ? 'java' : 'ts'; };

// -> { depth, modules, edges: [{ a, b, before, after, st: 'new' | 'gone' | 'more' | 'less' | 'same' }], cyclesBefore, cyclesAfter, made, broke,
//      moved: [{ from, to }], removed: [path], touch: [{ path, to, why }], broken: [{ path, line, how, text }], cuts: [{ a, b, ev }], unknown: [change] }
export function whatIf(graph, changes, { depth = 1 } = {}) {
  const all = [...graph.sources.keys()], C = (changes || []).map(c => ({ ...c, from: norm(c.from), to: norm(c.to), path: norm(c.path), a: norm(c.a), b: norm(c.b) }));
  const unknown = C.filter(c => { const p = c.kind === 'move' ? c.from : c.kind === 'remove' ? c.path : null;
    if (c.kind === 'cut') { const ps = [...all, ...C.filter(x => x.kind === 'move').map(x => (x.to ? x.to + '/' : '') + x.from.split('/').pop())]; return !ps.some(f => under(f, c.a)) || !ps.some(f => under(f, c.b)); }
    return !p || !all.some(f => under(f, p)); });
  const live = C.filter(c => !unknown.includes(c));
  const mapPath = p => { let q = p;
    for (const c of live) {
      if (c.kind === 'move' && under(q, c.from)) { const head = c.from.split('/').pop(); q = (c.to ? c.to + '/' : '') + head + q.slice(c.from.length); }
      else if (c.kind === 'remove' && under(q, c.path)) return null; }
    return q; };
  const after = new Map(all.map(p => [p, mapPath(p)]));
  const mod = moduleFn([...all, ...[...after.values()].filter(Boolean)], Math.max(1, depth));
  const cutOf = (a, b) => live.some(c => c.kind === 'cut' && under(a, c.a) && under(b, c.b));
  const D = fileDeps(graph), before = new Map(), aft = new Map(), bump = (M, a, b, n) => { if (a === b) return; const k = a + '\n' + b; M.set(k, (M.get(k) || 0) + n); };
  const broken = new Set();   // [from file, to file] where the target is removed
  for (const [k, n] of D) { const i = k.indexOf('\n'), a = k.slice(0, i), b = k.slice(i + 1); if (!after.has(a) || !after.has(b)) continue;
    bump(before, mod(a), mod(b), n);
    const a2 = after.get(a), b2 = after.get(b); if (!a2) continue;
    if (!b2) { broken.add(a + '\n' + b); continue; }
    if (cutOf(a2, b2)) continue;   // a cut speaks about the new layout
    bump(aft, mod(a2), mod(b2), n); }
  const keys = new Set([...before.keys(), ...aft.keys()]), edges = [];
  for (const k of keys) { const [a, b] = k.split('\n'), x = before.get(k) || 0, y = aft.get(k) || 0;
    edges.push({ a, b, before: x, after: y, st: !x ? 'new' : !y ? 'gone' : y > x ? 'more' : y < x ? 'less' : 'same' }); }
  edges.sort((p, q) => p.a.localeCompare(q.a) || p.b.localeCompare(q.b));
  const modsB = new Set(all.map(mod)), modsA = new Set([...after.values()].filter(Boolean).map(mod));
  const cyclesBefore = cycles([...modsB], [...before.keys()].map(k => k.split('\n'))), cyclesAfter = cycles([...modsA], [...aft.keys()].map(k => k.split('\n')));
  const sig = c => c.join(' ⇄ '), bS = new Set(cyclesBefore.map(sig)), aS = new Set(cyclesAfter.map(sig));
  const nB = new Map(), nA = new Map(); for (const p of all) nB.set(mod(p), (nB.get(mod(p)) || 0) + 1); for (const q of after.values()) if (q) nA.set(mod(q), (nA.get(mod(q)) || 0) + 1);
  const modules = [...new Set([...modsB, ...modsA])].sort().map(m => ({ id: m, before: nB.get(m) || 0, after: nA.get(m) || 0 }));
  // the files to touch: moved ones, the files that use them, the ones that lose what they use
  const touch = new Map(), why = (p, w, to) => { if (!touch.has(p)) touch.set(p, { path: p, to: to || null, why: [] }); const T = touch.get(p); if (to) T.to = to; if (!T.why.includes(w)) T.why.push(w); };
  const users = new Map(); for (const k of D.keys()) { const i = k.indexOf('\n'), a = k.slice(0, i), b = k.slice(i + 1); if (!users.has(b)) users.set(b, new Set()); users.get(b).add(a); }
  const moved = [], removed = [];
  for (const [p, q] of after) {
    if (q === null) { removed.push(p); continue; }
    if (q === p) continue; moved.push({ from: p, to: q });
    why(p, 'moved: update ' + (LANG_OWN[langOfPath(graph, p)] || 'its imports'), q);
    const dir = x => x.slice(0, x.lastIndexOf('/') + 1);
    for (const u of users.get(p) || []) { const u2 = after.get(u); if (u2 === null) continue;
      if (u2 !== u && dir(u) === dir(p) && dir(u2) === dir(q)) continue;   // moved along with it: still next to each other
      why(u, 'uses ' + p.split('/').pop() + ', which moves: update its import / include'); } }
  for (const k of broken) { const [a, b] = k.split('\n'); why(a, 'uses ' + b.split('/').pop() + ', which is removed'); }
  const brokenLines = []; if (broken.size) { const A = new Set([...broken].map(k => k.split('\n')[0])), B = new Set(removed); for (const e of evidence(graph, A, B)) brokenLines.push(e); }
  const cuts = live.filter(c => c.kind === 'cut').map(c => { const A = new Set(all.filter(p => after.get(p) && under(after.get(p), c.a))), B = new Set(all.filter(p => after.get(p) && under(after.get(p), c.b)));
    const ev = evidence(graph, A, B); for (const e of ev) why(e.path, `uses ${c.b.split('/').pop() || c.b} (the cut dependency)`);
    return { a: c.a, b: c.b, ev }; });
  const langs = [...new Set(moved.map(m => langOfPath(graph, m.from)))];
  return { depth, modules, edges, cyclesBefore, cyclesAfter, made: cyclesAfter.filter(c => !bS.has(sig(c))), broke: cyclesBefore.filter(c => !aS.has(sig(c))),
    moved, removed, touch: [...touch.values()].sort((a, b) => a.path.localeCompare(b.path)), broken: brokenLines, cuts, unknown, moveHow: langs.map(l => ({ lang: l, how: LANG_MOVE[l] || 'the imports' })) };
}

export const changeText = c => c.kind === 'move' ? `Move \`${norm(c.from)}\` into \`${norm(c.to) || '(root)'}/\`` : c.kind === 'remove' ? `Remove \`${norm(c.path)}\`` : c.kind === 'cut' ? `\`${norm(c.a)}\` stops using \`${norm(c.b)}\`` : '?';

// the module map after the change as Mermaid: new dependencies thick, dropped ones dashed, modules in a cycle red
export function whatIfMermaid(R) {
  const id = new Map(); R.modules.forEach((m, i) => id.set(m.id, 'm' + i));
  const inCycle = new Set(R.cyclesAfter.flat()), out = ['flowchart LR'];
  for (const m of R.modules) if (m.after || m.before) out.push(`  ${id.get(m.id)}["${m.id.replace(/"/g, "'")}${m.after ? '' : ' (removed)'}"]`);
  const ls = []; let i = 0;
  for (const e of R.edges) { const a = id.get(e.a), b = id.get(e.b); if (!a || !b) continue;
    if (e.st === 'gone') { out.push(`  ${a} -. "dropped" .-> ${b}`); ls.push([i++, 'stroke:#999,stroke-dasharray:4 3']); }
    else if (e.st === 'new') { out.push(`  ${a} == "new · ${e.after}" ==> ${b}`); ls.push([i++, 'stroke:#16a34a,stroke-width:3px']); }
    else { out.push(`  ${a} -- "${e.after}" --> ${b}`); i++; } }
  for (const m of inCycle) out.push(`  style ${id.get(m)} stroke:#dc2626,stroke-width:2px`);
  for (const [n, s] of ls) out.push(`  linkStyle ${n} ${s}`);
  return out.join('\n');
}

// the proposal as Markdown: what changes, what it does to the architecture, the work, and a task list for Claude
export function whatIfMarkdown(R, changes, { title = 'Proposal', note = '', forClaude = false } = {}) {
  const L = [];
  L.push(`# ${title}`, '');
  if (note) L.push(note.trim(), '');
  L.push('## Changes', '', ...changes.map(c => '- ' + changeText(c)), '');
  const nw = R.edges.filter(e => e.st === 'new'), gone = R.edges.filter(e => e.st === 'gone');
  L.push('## What it does to the architecture', '', `Modules are folders at level ${R.depth}.`, '');
  L.push(`- ${nw.length} new dependencies between modules${nw.length ? ': ' + nw.map(e => `\`${e.a}\` → \`${e.b}\` (${e.after})`).join(', ') : ''}`);
  L.push(`- ${gone.length} dependencies dropped${gone.length ? ': ' + gone.map(e => `\`${e.a}\` → \`${e.b}\``).join(', ') : ''}`);
  L.push(`- Cycles between modules: ${R.cyclesBefore.length} before, ${R.cyclesAfter.length} after` + (R.broke.length ? `; broken: ${R.broke.map(c => c.join(' ⇄ ')).join('; ')}` : '') + (R.made.length ? `; **new: ${R.made.map(c => c.join(' ⇄ ')).join('; ')}**` : ''));
  L.push(`- Files to touch: ${R.touch.length} (${R.moved.length} moved, ${R.removed.length} removed)`, '');
  L.push('```mermaid', whatIfMermaid(R), '```', '');
  if (R.touch.length) { L.push('## Files to touch', ''); for (const t of R.touch) L.push(`- ${forClaude ? '[ ] ' : ''}\`${t.path}\`${t.to ? ` → \`${t.to}\`` : ''}: ${t.why.join('; ')}`); L.push(''); }
  if (R.broken.length) { L.push('## Uses of removed files', ''); for (const e of R.broken) L.push(`- \`${e.path}:${e.line}\` ${e.how}: \`${e.text.slice(0, 120)}\``); L.push(''); }
  for (const c of R.cuts) { L.push(`## Where \`${c.a}\` uses \`${c.b}\``, ''); if (!c.ev.length) L.push('Nothing found: it already does not.'); for (const e of c.ev) L.push(`- \`${e.path}:${e.line}\` ${e.how}: \`${e.text.slice(0, 120)}\``); L.push(''); }
  if (forClaude) L.push('## How to do it', '', '- Do the changes above, keeping behaviour the same; then build and run the tests.',
    '- Put a `// TODO: review claude\'s boilerplate` comment (`#` in Python) above every part you change, so it can be reviewed line by line.',
    '- Do not change anything outside the files listed unless the build needs it; say which ones and why.', '');
  return L.join('\n');
}
