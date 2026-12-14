// Explore: questions you ask a call graph while clicking through it (who calls this, what does it call, what is this type).
// No drawing here; the bench renders the answers as clickable lists and maps (layerMap, methodMap, typeMap: nodes in
// columns plus edges, ordered so few lines cross), the CLI could print them.
import { roleOf, methodTypes } from './core.js';
import { lexMask } from './usages.js';

const short = id => String(id).replace(/^(ext|prim|tvar):/, '').split('.').pop();
export const typeText = r => !r ? '' : (r.n || '?').split('.').pop() + (r.args && r.args.length ? '<' + r.args.map(typeText).join(', ') + '>' : '');
const idText = r => !r ? '' : short(r.id) + (r.args && r.args.length ? '<' + r.args.map(idText).join(', ') + '>' : '');
const refIds = (r, acc = []) => { if (!r) return acc; acc.push(r.id); for (const a of r.args || []) refIds(a, acc); return acc; };

// reverse edges and "which methods use this type", built once per graph
export function exploreIndex(graph) {
  if (graph._ex) return graph._ex;
  const callers = new Map(), usedBy = new Map();
  for (const [from, es] of graph.edges) for (const e of es) for (const t of e.targets) {
    if (!callers.has(t.id)) callers.set(t.id, []);
    const l = callers.get(t.id); if (!l.some(x => x.from === from && x.line === e.line)) l.push({ from, line: e.line });
  }
  for (const m of graph.methods.values()) {
    if (m.external || !m.fn) continue;
    const mt = methodTypes(graph, m);
    for (const id of [...mt.params, ...mt.ret]) { if (!usedBy.has(id)) usedBy.set(id, new Set()); usedBy.get(id).add(m.id); }
  }
  graph._ex = { callers, usedBy };
  return graph._ex;
}

const methodRef = (graph, id, changes) => {
  const m = graph.methods.get(id); if (!m) return { id, display: short(id), external: true };
  return { id, display: m.ctor ? 'new ' + m.owner.name : m.display, name: m.name, owner: m.owner.fqn, ownerName: m.owner.name, role: roleOf(graph, m.owner.fqn), external: !!m.external,
    abstract: !!m.abstract, ctor: !!m.ctor, hasCalls: !!(graph.edges.get(id) || []).some(e => !e.external && e.targets.length), hasLib: !!(graph.edges.get(id) || []).some(e => e.external), diff: changes ? changes.methods.get(id) || null : null, file: m.file, line: m.line };
};

// one method: signature, where it is, what it takes and returns, every call it makes (in order), and who calls it
export function methodInfo(graph, id, { libraries = false, changes = null } = {}) {
  const m = graph.methods.get(id); if (!m) return null;
  const ex = exploreIndex(graph), env = m.fn ? [m.owner, m.fn] : null;
  const typed = r => { if (!r || !env) return { text: r ? typeText(r) : '', ids: [] }; const R = graph.resolveRef(r, m.owner, m.fn); return { text: R ? idText(R) : typeText(r), ids: R ? refIds(R).filter(x => graph.types.has(x)) : [] }; };
  const params = (m.params || []).map(p => ({ n: p.n, ...typed(p.t) }));
  const ret = m.fn && m.fn.ret && !m.fn.ret.k ? typed(m.fn.ret) : null;
  const calls = [];
  for (const e of graph.edges.get(id) || []) {
    if (e.external && !libraries) continue;
    if (!e.targets.length) continue;
    const label = `${e.name}(${e.args || ''})`;
    // one row per call site; several targets = possible implementations
    const prev = calls.find(c => c.line === e.line && c.name === e.name && c.args === e.args);
    const targets = e.targets.map(t => ({ ...methodRef(graph, t.id, changes), obj: t.obj, objName: short(t.obj) }));
    if (prev) { for (const t of targets) if (!prev.targets.some(x => x.id === t.id)) prev.targets.push(t); prev.dispatch = true; continue; }
    calls.push({ line: e.line, name: e.name, args: e.args || '', label, dispatch: !!e.dispatch && targets.length > 1, external: !!e.external, noImpl: !!e.noImpl,
      via: e.ctx ? e.ctx.label : null, declared: e.declared ? methodRef(graph, e.declared, changes) : null, targets });
  }
  const callers = (ex.callers.get(id) || []).map(c => ({ ...methodRef(graph, c.from, changes), atLine: c.line }));
  // an abstract / interface method: what implements it
  const impls = [];
  if (!m.external && (m.abstract || m.owner.kind === 'interface')) for (const x of graph.methods.values())
    if (!x.external && x !== m && x.name === m.name && x.params.length === m.params.length && !x.abstract && graph.ancestors(x.owner.fqn).includes(m.owner.fqn)) impls.push(methodRef(graph, x.id, changes));
  // and the reverse: the declaration this method implements or overrides
  const overrides = [];
  if (!m.external) for (const a of graph.ancestors(m.owner.fqn)) { if (a === m.owner.fqn) continue; const t = graph.types.get(a); if (!t) continue;
    for (const x of t.methods) if (x.name === m.name && x.params.length === m.params.length) overrides.push(methodRef(graph, x.id, changes)); }
  return { ...methodRef(graph, id, changes), sig: m.sig, endLine: m.fn ? m.fn.endLine || m.fn.line : null, params, ret, calls, callers, impls, overrides,
    ownerKind: m.owner.kind, isStatic: !!m.isStatic, annotations: m.fn ? m.fn.annotations || [] : [] };
}

// one type: fields (and what types they hold), methods, super and sub types, the methods that take or return it
export function typeInfo(graph, fqn, { changes = null } = {}) {
  const t = graph.types.get(fqn); if (!t) return null;
  const ex = exploreIndex(graph);
  const fields = [...t.fields.values()].map(f => {
    let text = '', ids = [];
    if (f.t && f.t.k === 'type') { const R = graph.resolveRef(f.t.t, t, null); text = R ? idText(R) : typeText(f.t.t); ids = R ? refIds(R).filter(x => graph.types.has(x)) : []; }
    else if (f.t && f.t.k === 'lit') text = f.t.t;
    return { n: f.n, text, ids, line: f.line, isStatic: !!f.isStatic, property: !!f.property, diff: changes && changes.fields && changes.fields.get(fqn) ? changes.fields.get(fqn).get(f.n) || null : null };
  });
  const methods = t.methods.filter(m => !m.external).map(m => methodRef(graph, m.id, changes)).sort((a, b) => (a.line || 0) - (b.line || 0));
  const supers = t.supers.map(s => ({ id: s.id, name: idText(s), inProject: graph.types.has(s.id) }));
  const subs = t.subs.map(s => ({ id: s.fqn, name: s.name, inProject: true }));
  const usedBy = [...(ex.usedBy.get(fqn) || [])].map(id => methodRef(graph, id, changes));
  // fields of other types that hold this one
  const heldBy = [];
  for (const o of graph.types.values()) { if (o === t) continue;
    for (const f of o.fields.values()) if (f.t && f.t.k === 'type') { const R = graph.resolveRef(f.t.t, o, null); if (R && refIds(R).includes(fqn)) heldBy.push({ id: o.fqn, name: o.name, field: f.n }); } }
  return { fqn, name: t.name, kind: t.kind, role: roleOf(graph, fqn), file: t.file ? t.file.path : null, line: t.line, annotations: t.annotations || [], facade: !!t.facade,
    constants: (t.decl && t.decl.constants) || [], fields, removedFields: changes && changes.removedFields && changes.removedFields.get(fqn) ? [...changes.removedFields.get(fqn)] : [], methods, supers, subs, usedBy, heldBy, diff: changes && changes.types ? changes.types.get(fqn) || null : null };
}

// where to start: the project's types by role, entry points (controllers) first, each with its public methods
export function overview(graph, { keep = null } = {}) {
  const by = {};
  for (const t of graph.types.values()) {
    if (!t.file || (keep && !keep(t.fqn))) continue;
    const r = roleOf(graph, t.fqn);
    (by[r] = by[r] || []).push({ id: t.fqn, name: t.name, kind: t.kind, facade: !!t.facade, file: t.file.path, methods: t.methods.filter(m => !m.external && !m.ctor).length });
  }
  for (const k in by) by[k].sort((a, b) => a.name.localeCompare(b.name));
  const ex = exploreIndex(graph);
  // entry points: methods of controllers, and project methods nothing in the project calls that call into it
  const entries = [];
  for (const m of graph.methods.values()) {
    if (m.external || m.ctor || !m.fn || (keep && !keep(m.owner.fqn))) continue;
    const r = roleOf(graph, m.owner.fqn);
    const called = (ex.callers.get(m.id) || []).length > 0, calls = (graph.edges.get(m.id) || []).some(e => !e.external && e.targets.length);
    if (r === 'controller' && !m.isPrivate) entries.push({ id: m.id, display: m.display, role: r, controller: true, file: m.file, line: m.line });
    else if (!called && calls && !m.isPrivate && r !== 'data') entries.push({ id: m.id, display: m.display, role: r, controller: false, file: m.file, line: m.line });
  }
  entries.sort((a, b) => (b.controller - a.controller) || a.display.localeCompare(b.display));
  return { byRole: by, entries };
}

// ---------------- maps ----------------
const ownerOfM = (graph, id) => { const m = graph.methods.get(id); return m && !m.external ? m.owner.fqn : null; };
const typeRef = (graph, fqn, changes) => { const t = graph.types.get(fqn); return { id: fqn, name: t ? t.name : short(fqn), kind: t ? (t.facade ? 'module' : t.kind) : 'library', role: roleOf(graph, fqn), inProject: !!t,
  methods: t ? t.methods.filter(m => !m.external && !m.ctor).length : 0, diff: changes && changes.types ? changes.types.get(fqn) || null : null }; };
// type -> type call counts (the concrete class a call lands on, else the declaring one)
function typeCalls(graph) {
  if (graph._tc) return graph._tc;
  const pair = new Map(), deg = new Map();
  for (const [from, es] of graph.edges) { const a = ownerOfM(graph, from); if (!a) continue;
    for (const e of es) { if (e.external) continue;
      for (const t of e.targets) { const b = t.obj && graph.types.has(t.obj) ? t.obj : ownerOfM(graph, t.id); if (!b || b === a) continue;
        const k = a + '\n' + b; pair.set(k, (pair.get(k) || 0) + 1); deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1); } } }
  graph._tc = { pair, deg }; return graph._tc;
}
// put each column's nodes in the order of their neighbours (a few barycenter sweeps), so fewer lines cross
function untangle(cols, edges) {
  const pos = new Map(); const index = () => cols.forEach(c => c.nodes.forEach((n, i) => pos.set(n.id, i / Math.max(1, c.nodes.length - 1))));
  const nb = new Map(); for (const e of edges) { for (const [x, y] of [[e.a, e.b], [e.b, e.a]]) { if (!nb.has(x)) nb.set(x, []); nb.get(x).push({ y, w: e.n || 1 }); } }
  index();
  for (let sweep = 0; sweep < 4; sweep++) for (const c of (sweep % 2 ? [...cols].reverse() : cols)) {
    if (c.fixed) continue;
    const bc = n => { const l = (nb.get(n.id) || []).filter(x => pos.has(x.y)); if (!l.length) return pos.get(n.id); const w = l.reduce((a, x) => a + x.w, 0); return l.reduce((a, x) => a + pos.get(x.y) * x.w, 0) / w; };
    const keyed = c.nodes.map(n => ({ n, k: bc(n) })); keyed.sort((p, q) => p.k - q.k); c.nodes = keyed.map(x => x.n); index();
  }
  return cols;
}

// the whole project by layer: controllers / routes -> services -> ... -> data, each type a box, calls between types as lines
// -> { cols: [{ role, nodes: [typeRef + { deg }], more }], edges: [{ a, b, n }] }
export function layerMap(graph, { perCol = 14, changes = null, keep = null } = {}) {
  const { pair, deg } = typeCalls(graph);
  const ORDER = ['controller', 'ui', 'service', 'other', 'integration', 'repository', 'data'];
  const by = {};
  for (const t of graph.types.values()) { if (!t.file || (keep && !keep(t.fqn))) continue; const r = roleOf(graph, t.fqn); (by[r] = by[r] || []).push({ ...typeRef(graph, t.fqn, changes), deg: deg.get(t.fqn) || 0 }); }
  // roles say little (most code is 'other', typical for C++ and plain Python): lay the code out by who calls whom instead
  const code = ORDER.filter(r => r !== 'data').reduce((n, r) => n + (by[r] ? by[r].length : 0), 0);
  if (by.other && code > 6 && by.other.length / code > 0.6) return depthMap(graph, by, pair, perCol);
  const cols = ORDER.filter(r => by[r] && by[r].length).map(role => {
    const all = by[role].sort((a, b) => b.deg - a.deg || a.name.localeCompare(b.name));
    const linked = all.filter(n => n.deg > 0), pick = (linked.length ? linked : all).slice(0, perCol);
    return { role, nodes: pick, more: all.length - pick.length, total: all.length };
  });
  const shown = new Set(cols.flatMap(c => c.nodes.map(n => n.id)));
  const edges = [];
  for (const [k, n] of pair) { const [a, b] = k.split('\n'); if (shown.has(a) && shown.has(b)) edges.push({ a, b, n }); }
  return { cols: untangle(cols, edges), edges };
}

// layers by calls: a type sits one column right of the furthest type that calls it (cycles cut), data types last
function depthMap(graph, by, pair, perCol) {
  const nodes = new Map(); for (const r in by) if (r !== 'data') for (const n of by[r]) nodes.set(n.id, n);
  const out = new Map(), inc = new Map();
  for (const [k, n] of pair) { const [a, b] = k.split('\n'); if (!nodes.has(a) || !nodes.has(b)) continue; if (!out.has(a)) out.set(a, []); out.get(a).push(b); inc.set(b, (inc.get(b) || 0) + n); }
  const depth = new Map(), state = new Map();
  // longest path from the types nothing calls, cycles cut where the walk meets a type it is still inside
  const visit = (id, d) => { if (state.get(id) === 1 || (depth.has(id) && depth.get(id) >= d) || d > 12) return; state.set(id, 1); depth.set(id, d); for (const b of out.get(id) || []) visit(b, d + 1); state.set(id, 2); };
  const roots = [...nodes.keys()].filter(id => !inc.has(id) && out.has(id));
  for (const r of roots) visit(r, 0);
  for (const id of nodes.keys()) if (!depth.has(id) && out.has(id)) visit(id, 0);
  const MAXL = 5, cols = [];
  for (const [id, d] of depth) { const l = Math.min(d, MAXL - 1); (cols[l] = cols[l] || []).push(nodes.get(id)); }
  const title = l => l === 0 ? 'Calls in first' : l === MAXL - 1 ? `Layer ${l + 1} and deeper` : `Layer ${l + 1}`;
  const C = cols.map((list, l) => { list = (list || []).sort((a, b) => b.deg - a.deg || a.name.localeCompare(b.name)); return { role: 'layer', title: title(l), nodes: list.slice(0, perCol), more: Math.max(0, list.length - perCol), total: list.length }; }).filter(c => c.nodes.length);
  if (by.data && by.data.length) { const all = by.data.sort((a, b) => b.deg - a.deg || a.name.localeCompare(b.name)), pick = all.filter(n => n.deg > 0).slice(0, perCol); if (pick.length) C.push({ role: 'data', nodes: pick, more: all.length - pick.length, total: all.length }); }
  const shown = new Set(C.flatMap(c => c.nodes.map(n => n.id))), edges = [];
  for (const [k, n] of pair) { const [a, b] = k.split('\n'); if (shown.has(a) && shown.has(b)) edges.push({ a, b, n }); }
  return { byCalls: true, cols: untangle(C, edges), edges };
}

// one method in the middle, who calls it on the left (two levels), what it calls on the right (two levels)
// -> { center, cols: [{ level, nodes, more }], edges: [{ a, b, n, alt }] }
export function methodMap(graph, id, { depth = 2, per = 9, libraries = false, changes = null } = {}) {
  const m = graph.methods.get(id); if (!m) return null;
  const ex = exploreIndex(graph);
  const level = new Map([[id, 0]]), edges = new Map(), cols = new Map([[0, [id]]]);
  const addE = (a, b, alt) => { const k = a + '\n' + b; const e = edges.get(k); if (e) e.n++; else edges.set(k, { a, b, n: 1, alt: !!alt }); };
  const more = new Map();
  const place = (x, l) => { if (level.has(x)) return level.get(x) === l || (l > 0 ? level.get(x) > 0 : level.get(x) < 0) || level.get(x) === 0; const c = cols.get(l) || []; if (c.length >= per) { more.set(l, (more.get(l) || 0) + 1); return false; } c.push(x); cols.set(l, c); level.set(x, l); return true; };
  // callees
  let front = [id];
  for (let d = 1; d <= depth; d++) { const next = [];
    for (const f of front) for (const e of graph.edges.get(f) || []) {
      if (e.external && !libraries) continue;
      for (const t of e.targets) { const known = level.has(t.id); if (place(t.id, d)) { addE(f, t.id, e.targets.length > 1); if (!known) next.push(t.id); } } }
    front = next; }
  // callers
  front = [id];
  for (let d = 1; d <= depth; d++) { const next = [];
    for (const f of front) for (const c of ex.callers.get(f) || []) { const known = level.has(c.from); if (place(c.from, -d)) { addE(c.from, f); if (!known) next.push(c.from); } }
    front = next; }
  const levels = [...cols.keys()].sort((a, b) => a - b);
  const out = levels.map(l => ({ level: l, fixed: l === 0, nodes: cols.get(l).map(x => methodRef(graph, x, changes)), more: more.get(l) || 0 }));
  const E = [...edges.values()].filter(e => level.has(e.a) && level.has(e.b));
  return { center: methodRef(graph, id, changes), cols: untangle(out, E), edges: E };
}

// one type in the middle: its super types above and sub types below; types that call it or hold it on the left,
// types it calls or holds on the right
// -> { center, supers, subs, left: [{ ...typeRef, n, fields }], right: [{ ...typeRef, n, fields }] }
export function typeMap(graph, fqn, { per = 10, changes = null } = {}) {
  const t = graph.types.get(fqn); if (!t) return null;
  const { pair } = typeCalls(graph);
  const left = new Map(), right = new Map();
  const bump = (map, id, n, field) => { if (!map.has(id)) map.set(id, { ...typeRef(graph, id, changes), n: 0, fields: [] }); const x = map.get(id); x.n += n; if (field) x.fields.push(field); };
  for (const [k, n] of pair) { const [a, b] = k.split('\n'); if (b === fqn) bump(left, a, n); if (a === fqn) bump(right, b, n); }
  for (const f of t.fields.values()) if (f.t && f.t.k === 'type') { const R = graph.resolveRef(f.t.t, t, null); for (const id of R ? refIds(R) : []) if (id !== fqn && graph.types.has(id)) bump(right, id, 0, f.n); }
  for (const o of graph.types.values()) { if (o === t) continue;
    for (const f of o.fields.values()) if (f.t && f.t.k === 'type') { const R = graph.resolveRef(f.t.t, o, null); if (R && refIds(R).includes(fqn)) bump(left, o.fqn, 0, f.n); } }
  const supers = new Set(graph.ancestors(fqn)); supers.delete(fqn);
  for (const s of [...supers, ...t.subs.map(x => x.fqn)]) { left.delete(s); right.delete(s); }
  const top = (map) => { const l = [...map.values()].sort((a, b) => (b.n + b.fields.length) - (a.n + a.fields.length) || a.name.localeCompare(b.name)); return { list: l.slice(0, per), more: Math.max(0, l.length - per) }; };
  const L = top(left), R = top(right);
  return { center: typeRef(graph, fqn, changes), supers: t.supers.map(s => graph.types.has(s.id) ? typeRef(graph, s.id, changes) : { id: s.id, name: idText(s), role: 'library', inProject: false, kind: 'library' }),
    subs: t.subs.slice(0, per).map(s => typeRef(graph, s.fqn, changes)), subsMore: Math.max(0, t.subs.length - per), left: L.list, leftMore: L.more, right: R.list, rightMore: R.more };
}

// ---------------- finding things in a large project ----------------
const inDir = (p, dir) => !dir || p === dir || (p && p.startsWith(dir + '/'));
// a view filter: a folder (path prefix) and roles switched off -> { active, type(fqn), path(p), method(id) }
export function scopeFilter(graph, { dir = '', off = [] } = {}) {
  const offS = new Set(off || []), active = !!dir || offS.size > 0;
  const type = fqn => { const t = graph.types.get(fqn); if (!t || !t.file) return false; return inDir(t.file.path, dir) && !offS.has(roleOf(graph, fqn)); };
  return { active, dir, off: [...offS], type, path: p => inDir(p, dir), method: id => { const m = graph.methods.get(id); return !!m && !m.external && type(m.owner.fqn); } };
}
// every folder that holds analyzed code, with how many code files are under it
export function folders(graph) {
  if (graph._dirs) return graph._dirs;
  const n = new Map();
  for (const p of graph.sources.keys()) { const parts = p.split('/'); for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); n.set(d, (n.get(d) || 0) + 1); } }
  graph._dirs = [...n].map(([dir, files]) => ({ dir, files })).sort((a, b) => a.dir.localeCompare(b.dir));
  return graph._dirs;
}
// is s[i] the start of a word: after a separator, a lower -> upper step (camelCase) or a letter <-> digit step
const isB = (s, i) => i === 0 || !/[A-Za-z0-9]/.test(s[i - 1]) || (/[A-Z]/.test(s[i]) && /[a-z]/.test(s[i - 1])) || (/[0-9]/.test(s[i]) !== /[0-9]/.test(s[i - 1]));
// fuzzy match of one query term against a name -> { score, at: [matched indices] } or null.
// whole name > prefix > start of a word > anywhere > initials and other letters in order (ordSvc, os -> OrderService)
export function fuzzy(q, s) {
  if (!q) return { score: 0, at: [] };
  s = String(s || ''); const ql = q.toLowerCase(), sl = s.toLowerCase();
  const i = sl.indexOf(ql);
  if (i >= 0) {
    // a later occurrence at a word start beats an earlier one inside a word
    let j = i; if (!isB(s, i)) for (let x = sl.indexOf(ql, i + 1); x >= 0; x = sl.indexOf(ql, x + 1)) if (isB(s, x)) { j = x; break; }
    const at = Array.from({ length: ql.length }, (_, k) => j + k);
    return { score: (sl === ql ? 1000 : j === 0 ? 900 : isB(s, j) ? 800 : 600) + (s.slice(j, j + q.length) === q ? 20 : 0) - j * 0.5 - s.length * 0.2, at };
  }
  const at = []; let prev = -1, sc = 0;
  for (const c of ql) {
    let pos = -1;
    if (prev >= 0 && sl[prev + 1] === c) pos = prev + 1;
    else { for (let x = prev + 1; x < sl.length; x++) if (sl[x] === c && isB(s, x)) { pos = x; break; } if (pos < 0) pos = sl.indexOf(c, prev + 1); }
    if (pos < 0) return null;
    sc += pos === prev + 1 && prev >= 0 ? 5 : isB(s, pos) ? 8 : 0;
    if (!(pos === prev + 1) && !isB(s, pos)) sc -= Math.min(6, pos - prev);
    at.push(pos); prev = pos;
  }
  return { score: 300 + sc * 8 / ql.length - s.length * 0.2, at };
}
// what search looks through: types, methods, files and folders (built once per project)
export function searchIndex(graph) {
  if (graph._si) return graph._si;
  const items = [];
  for (const t of graph.types.values()) if (t.file) items.push({ k: 't', id: t.fqn, name: t.name, full: t.fqn, path: t.file.path, line: t.line, role: roleOf(graph, t.fqn), kind: t.facade ? 'module' : t.kind });
  for (const m of graph.methods.values()) if (!m.external && !m.ctor && m.fn) items.push({ k: 'm', id: m.id, name: m.name, full: m.display, path: m.file, line: m.line, role: roleOf(graph, m.owner.fqn), owner: m.owner.fqn });
  // fields and constants: a class's fields, a module's top-level constants and variables (opens where they are used)
  for (const t of graph.types.values()) if (t.file && t.fields) for (const [n, f] of t.fields) items.push({ k: 'v', id: 'fd:' + t.fqn + '#' + n, name: n, full: t.name + '.' + n, path: t.file.path, line: f.line || t.line, role: roleOf(graph, t.fqn), owner: t.fqn, konst: /^[A-Z][A-Z0-9_]+$/.test(n) });
  for (const p of graph.sources.keys()) items.push({ k: 'f', id: p, name: p.split('/').pop(), full: p, path: p });
  for (const d of folders(graph)) items.push({ k: 'd', id: d.dir, name: d.dir.split('/').pop(), full: d.dir, path: d.dir, files: d.files });
  graph._si = items; return items;
}
const KW = { t: 8, m: 0, f: 4, d: 2, v: -2 };
// search by name: every term must match the name, the dotted name (Owner.method) or, for terms with a '/', the path
// -> [{ ...item, score, at }] best first. kinds: which of t m f d; keep: an item filter (the scope)
export function search(graph, query, { kinds = 'tmfdv', keep = null, limit = 60 } = {}) {
  const terms = String(query || '').trim().split(/\s+/).filter(Boolean); if (!terms.length) return [];
  const out = [];
  for (const it of searchIndex(graph)) {
    if (!kinds.includes(it.k) || (keep && !keep(it))) continue;
    let score = 0, at = null, ok = true;
    for (const [i, q] of terms.entries()) {
      let best = null;
      if (q.includes('/')) { const r = fuzzy(q, it.path); if (r) best = { score: r.score - 100 }; }
      else {
        const r = fuzzy(q, it.name); if (r) best = { score: r.score, at: i === terms.length - 1 || !at ? r.at : null };
        if (q.includes('.') || !best) { const f = fuzzy(q, it.full); if (f && (!best || f.score - 60 > best.score)) best = { score: f.score - 60 }; }
        if (!best && terms.length > 1) { const pp = fuzzy(q, it.path); if (pp && pp.score >= 600) best = { score: pp.score - 300 }; }
      }
      if (!best) { ok = false; break; }
      score += best.score; if (best.at && !at) at = best.at;
    }
    if (ok) out.push({ ...it, score: score + KW[it.k], at: at || [] });
  }
  out.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.full.localeCompare(b.full));
  return out.slice(0, limit);
}
// text in the code: case only matters when the query has a capital letter -> [{ path, line, col, len, text }]
export function searchText(graph, query, { keep = null, limit = 200 } = {}) {
  const q = String(query || ''); if (q.trim().length < 2) return { hits: [], files: 0, more: false };
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), /[A-Z]/.test(q) ? 'g' : 'gi');
  const hits = []; let files = 0, more = false;
  for (const [path, text] of graph.sources) {
    if (keep && !keep(path)) continue;
    re.lastIndex = 0; if (!re.test(text)) continue; files++;
    if (hits.length >= limit) { more = true; continue; }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < limit; i++) { re.lastIndex = 0; const m = re.exec(lines[i]); if (m) hits.push({ path, line: i + 1, col: m.index, len: m[0].length, text: lines[i] }); }
    if (hits.length >= limit) more = true;
  }
  return { hits, files, more };
}
// the innermost method around a line of a file, and the type a file is mainly about
export function methodAtLine(graph, path, line) {
  let best = null;
  for (const m of graph.methods.values()) { if (m.external || m.file !== path || !m.fn) continue; const a = m.fn.line, b = m.fn.endLine || a;
    if (a <= line && line <= b && (!best || b - a < best.b - best.a)) best = { id: m.id, a, b }; }
  return best && best.id;
}
export function fileType(graph, path) {
  const ts = [...graph.types.values()].filter(t => t.file && t.file.path === path); if (!ts.length) return null;
  const base = path.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
  return (ts.find(t => t.name.toLowerCase() === base) || ts.find(t => t.facade) || ts.sort((a, b) => (a.line || 0) - (b.line || 0))[0]).fqn;
}

// the project as folders: one group per folder (and per file) directly inside dir, how big each is, what it is made of,
// its main types, and which groups it uses / is used by (calls between types, and types taken, returned or held)
// -> { dir, groups: [{ key, name, kind: 'dir' | 'file', files, types: [{ id, name, role, deg }], roles: { role: n }, out: [{ key, n, outside }], in: [...] }] }
export function folderMap(graph, { dir = '', keep = null } = {}) {
  const { pair, deg } = typeCalls(graph);
  const ex = exploreIndex(graph);
  const pre = dir ? dir + '/' : '';
  // the group of a path: the folder (or file) right under dir; outside dir: that path cut one level below where it leaves dir
  const groupOf = p => {
    if (!p) return null;
    if (!dir || p.startsWith(pre)) { const rest = p.slice(pre.length), i = rest.indexOf('/'); return i < 0 ? { key: pre + rest, kind: 'file' } : { key: pre + rest.slice(0, i), kind: 'dir' }; }
    const a = p.split('/'), b = dir.split('/'); let k = 0; while (k < b.length && a[k] === b[k]) k++;
    return { key: a.slice(0, k + 1).join('/') + (k + 1 < a.length ? '' : ''), kind: k + 1 < a.length ? 'dir' : 'file', outside: true };
  };
  const G = new Map(), gOfType = new Map();
  const grp = (g) => { if (!G.has(g.key)) G.set(g.key, { key: g.key, name: g.key.split('/').pop(), kind: g.kind, files: new Set(), types: [], roles: {}, out: new Map(), in: new Map() }); return G.get(g.key); };
  for (const p of graph.sources.keys()) { const g = groupOf(p); if (g && !g.outside) grp(g).files.add(p); }
  for (const t of graph.types.values()) {
    if (!t.file) continue; const g = groupOf(t.file.path); if (!g) continue; gOfType.set(t.fqn, g);
    if (g.outside || (keep && !keep(t.fqn))) continue;
    const role = roleOf(graph, t.fqn), x = grp(g);
    x.types.push({ id: t.fqn, name: t.name, role, deg: deg.get(t.fqn) || 0, facade: !!t.facade, methods: t.methods.filter(m => !m.external && !m.ctor).length });
    x.roles[role] = (x.roles[role] || 0) + 1;
  }
  const link = (a, b, n) => { const A = gOfType.get(a), B = gOfType.get(b); if (!A || !B || A.key === B.key) return;
    if (!A.outside && G.has(A.key)) { const o = G.get(A.key).out; o.set(B.key, { key: B.key, n: (o.get(B.key)?.n || 0) + n, outside: !!B.outside, kind: B.kind }); }
    if (!B.outside && G.has(B.key)) { const o = G.get(B.key).in; o.set(A.key, { key: A.key, n: (o.get(A.key)?.n || 0) + n, outside: !!A.outside, kind: A.kind }); } };
  for (const [k, n] of pair) { const [a, b] = k.split('\n'); link(a, b, n); }
  // types taken / returned by a method use that type's group too (data types barely get calls)
  for (const [tid, ms] of ex.usedBy) for (const mid of ms) { const m = graph.methods.get(mid); if (m && !m.external) link(m.owner.fqn, tid, 1); }
  const groups = [...G.values()].filter(g => g.files.size || g.types.length).map(g => ({ ...g, files: g.files.size, types: g.types.sort((a, b) => b.deg - a.deg || a.name.localeCompare(b.name)),
    out: [...g.out.values()].sort((a, b) => b.n - a.n), in: [...g.in.values()].sort((a, b) => b.n - a.n) }));
  // order: groups that use others before the ones they use (longest path over the 'uses' links inside dir, cycles cut)
  const inside = new Map(groups.map(g => [g.key, g])), depth = new Map(), state = new Map();
  const visit = (k, d) => { if (state.get(k) === 1 || (depth.get(k) ?? -1) >= d || d > 30) return; state.set(k, 1); depth.set(k, d);
    for (const o of inside.get(k).out) if (inside.has(o.key)) visit(o.key, d + 1); state.set(k, 2); };
  for (const g of groups) if (!g.in.some(i => inside.has(i.key))) visit(g.key, 0);
  for (const g of groups) if (!depth.has(g.key)) visit(g.key, 0);
  groups.sort((a, b) => (depth.get(a.key) - depth.get(b.key)) || (a.kind === b.kind ? 0 : a.kind === 'dir' ? -1 : 1) || (b.types.length - a.types.length) || a.name.localeCompare(b.name));
  for (const g of groups) g.level = depth.get(g.key) || 0;
  return { dir, groups };
}

// ---- which file uses which: calls, types a method takes or returns, the classes a class extends. Map 'a\nb' -> how many ----
export function fileDeps(graph) {
  if (graph._fd) return graph._fd;
  const D = new Map(), add = (a, b, n = 1) => { if (!a || !b || a === b) return; const k = a + '\n' + b; D.set(k, (D.get(k) || 0) + n); };
  const fileOfT = fqn => { const t = graph.types.get(fqn); return t && t.file ? t.file.path : null; };
  for (const [from, es] of graph.edges) { const m = graph.methods.get(from); if (!m || m.external) continue;
    for (const e of es) { if (e.external) continue;
      for (const t of e.targets) { const tm = graph.methods.get(t.id); add(m.file, t.obj && graph.types.has(t.obj) ? fileOfT(t.obj) : tm && !tm.external ? tm.file : null); } } }
  const ex = exploreIndex(graph);
  for (const [tid, ms] of ex.usedBy) for (const mid of ms) { const m = graph.methods.get(mid); if (m && !m.external) add(m.file, fileOfT(tid)); }
  if (graph.ancestors) for (const t of graph.types.values()) if (t.file && !t.facade) for (const a of graph.ancestors(t.fqn) || []) add(t.file.path, fileOfT(a.fqn || a));
  // imports of project modules / classes, and type names written in the code (a field's type, Limits.MAX, new Cart())
  const files = new Map(); for (const t of graph.types.values()) if (t.file) files.set(t.file.path, t.file);
  for (const [path, fm] of files) {
    for (const re of fm.reexports || []) if (re.from && graph.types.has(re.from)) add(path, fileOfT(re.from));
    for (const im of fm.imports || []) for (const k of [im.module, im.path, (im.path || '').replace(/\.[^.]*$/, '')]) if (k && graph.types.has(k)) { add(path, fileOfT(k)); break; }
    if (!graph.refAt) continue; const text = graph.sources.get(path) || ''; if (text.length > 300000) continue;
    const seen = new Set(); for (const m of codeOnly(text, path).matchAll(/\b[A-Z][A-Za-z0-9_]*\b/g)) { if (seen.has(m[0])) continue; seen.add(m[0]);
      const r = graph.refAt(m[0], path); if (r && r.k === 't') add(path, fileOfT(r.id)); }
  }
  graph._fd = D; return D;
}

// ---- what a file is, in a word: a React component, a page, a hook, an API client, a service, an entity... ----
const FK = {
  entry: 'App entry', shell: 'App shell (providers, router)', page: 'Page / route', component: 'React component', hook: 'Hook', store: 'Store / state', api: 'API client',
  controller: 'Controller / API', service: 'Service', repository: 'Repository', integration: 'Client / messaging', data: 'Entity / DTO', enum: 'Enum',
  model: 'Domain class', view: 'View / UI', types: 'Types', util: 'Utilities', barrel: 'Index (re-exports)', error: 'Error type', mapper: 'Mapper', config: 'Configuration', tooling: 'Build / dev tooling', test: 'Test / mocks', other: 'Other' };
export const FILE_KINDS = FK;
const TEST_FILE = /(^|\/)src\/(test|androidTest|testFixtures|integrationTest)\/|(^|\/)(__tests__|__mocks__|mocks?|tests?|testing|e2e|cypress|playwright)\/|(^|\/)mock[-_.][^/]*$|\.(test|spec|stories|story)\.[mc]?[jt]sx?$|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$|(Test|Tests|IT|Spec)\.(java|kt)$/;
export function fileKind(graph, path) {
  const k = kindOf(graph, path); return { k, label: FK[k] }; }
// the types and functions of each file, built once per project
const BYFILE = new WeakMap();
function byFile(graph) { let X = BYFILE.get(graph); if (X) return X; X = { types: new Map(), fns: new Map(), kind: new Map() };
  for (const t of graph.types.values()) if (t.file) { if (!X.types.has(t.file.path)) X.types.set(t.file.path, []); X.types.get(t.file.path).push(t); }
  for (const m of graph.methods.values()) if (!m.external && m.fn) { if (!X.fns.has(m.file)) X.fns.set(m.file, []); X.fns.get(m.file).push(m); }
  BYFILE.set(graph, X); return X; }
// the code without its strings, comments and regex literals (blanked, so positions stay), for looking for calls in it
function codeOnly(text, path) {
  if (text.length > 400000) return text;
  const lang = /\.py$/.test(path) ? 'python' : /\.[mc]?[jt]sx?$/.test(path) ? 'tsx' : /\.kts?$/.test(path) ? 'kotlin' : 'java', mask = lexMask(text, lang);
  let out = ''; for (let i = 0; i < text.length; i++) out += mask[i] && text[i] !== '\n' ? ' ' : text[i]; return out;
}
function kindOf(graph, path) { const X = byFile(graph); if (!X.kind.has(path)) X.kind.set(path, kindOf0(graph, path, X)); return X.kind.get(path); }
function kindOf0(graph, path, X) {
  if (TEST_FILE.test(path)) return 'test';
  if (/(^|\/)(\.storybook|scripts|generators|tools|\.husky|\.github)\/|(^|\/)(plopfile|gulpfile|Gruntfile|webpack|vite|rollup|babel|jest|vitest|eslint|prettier|commitlint|lint-staged)\b[^/]*$|(^|\/)\.[\w-]+rc(\.[mc]?[jt]s|\.json)?$|(^|\/)(setup|manage|conftest)\.py$/.test(path)) return 'tooling';
  const text = graph.sources.get(path) || '', base = path.split('/').pop(), code = codeOnly(text, path);
  if (/\b(createRoot|hydrateRoot|ReactDOM\.render|createApp|bootstrapApplication|platformBrowserDynamic)\s*\(/.test(code) || /^(main|index)\.[mc]?[jt]sx?$/.test(base) && /\brender\s*\(/.test(code)) return 'entry';
  if (/@SpringBootApplication\b|\bpublic\s+static\s+void\s+main\s*\(|^\s*fun\s+main\s*\(|\bint\s+main\s*\(/m.test(code) || /^if\s+__name__\s*==\s*['"]__main__['"]/m.test(text)) return 'entry';   // __main__ is itself a string: on the raw text, at the start of a line
  if (/(^|\/)(config|configs|configuration|settings)\/|\.config\.[mc]?[jt]s$|(Config|Configuration|Properties|Settings)\.(java|kt|py)$|(^|\/)settings\.py$/.test(path)) return 'config';
  // nothing but export ... from ...: an index that gathers a folder
  if (/^\s*(?:(?:export\s+(?:\*|\{[^}]*\}|type\s+\{[^}]*\})\s+from\s+['"][^'"]+['"];?|\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)+$/.test(text)) return 'barrel';
  const ts = X.types.get(path) || [];
  // C++: a .cpp that holds the bodies of a class declared in its header is what that class is
  { const away = new Map(); let here = 0;
    for (const m of X.fns.get(path) || []) { const p = m.owner.file && m.owner.file.path; if (p && p !== path) away.set(p, (away.get(p) || 0) + 1); else here++; }
    const top = [...away].sort((a, b) => b[1] - a[1])[0];
    if (top && !ts.some(t => !t.facade) && top[1] >= here) return kindOf(graph, top[0]); }
  if (!ts.length) return 'other';
  const main = graph.types.get(fileType(graph, path)) || ts[0], ann = ts.flatMap(t => t.annotations || []);
  if (ann.includes('Configuration') || ann.includes('ConfigurationProperties')) return 'config';
  const js = /\.[mc]?[jt]sx?$/.test(path), hasFns = (X.fns.get(path) || []).length > 0;
  if (ann.includes('Page')) return 'page';
  if (js && /(^|\/)(app|App|root|Root)\.[jt]sx$|(^|\/)app\/index\.[jt]sx$|(^|\/)(providers?|router|routes?|app-?router|app-?providers?)\.[jt]sx?$/.test(path)) return 'shell';
  if (js && /(store|slice|atoms?|reducer|context)s?\.[mc]?[jt]sx?$|(^|\/)(stores?|state|slices|atoms)\//i.test(path) && !ann.includes('Component')) return 'store';
  if (js && hasFns && !/(^|\/)types?\//.test(path) && (/(^|\/)api\/|api[-_]?client|http[-_]?client|(^|\/)(api|http|fetcher)\.[mc]?[jt]s$/.test(path) || ann.includes('HttpClient'))) return 'api';
  if (ann.includes('Component')) return 'component';
  if (ann.includes('Hook')) return 'hook';
  if (ann.includes('Store')) return 'store';
  const real = ts.filter(t => !t.facade), fns = X.fns.get(path) || [];
  // a JS / TS / Python module: only types and interfaces, or helpers
  if (main.facade) { if (real.length && !fns.some(m => m.owner.facade)) return real.every(t => t.kind === 'enum') ? 'enum' : 'types';
    if (/(^|\/)(utils?|helpers?|lib|shared|common)\//.test(path) || /(utils?|helpers?)\.[mc]?[jt]s$/.test(base)) return 'util';
    if (!fns.length && real.length) return 'types'; }
  const r = roleOf(graph, main.fqn), nm = main.name;
  if (/(Exception|Error)$/.test(nm)) return 'error';
  if (/(Mapper|Converter|Assembler|Transformer)$/.test(nm)) return 'mapper';
  if (/(Utils?|Helpers?|Tools)$/.test(nm) || /(^|\/)(utils?|helpers?)\//.test(path)) return 'util';
  if (r === 'controller') return 'controller'; if (r === 'ui') return 'component'; if (r === 'service') return 'service'; if (r === 'repository') return 'repository'; if (r === 'integration') return 'integration';
  if (r === 'data') return main.kind === 'enum' ? 'enum' : js ? 'types' : 'data';
  if (main.facade && fns.length) return /(^|\/)(api|services?|clients?)\//.test(path) ? 'api' : 'util';
  // a screen, a renderer, a widget (outside JS / TS, where components are found by their JSX)
  if (!js && !main.facade && /(^|\/)(views?|ui|gui|widgets?|screens?|render(ers?|ing)?|presentation)\//i.test(path)) return 'view';
  // a class of the domain: has state, and other classes take, return or hold it
  if (!main.facade && main.fields && main.fields.size && (exploreIndex(graph).usedBy.get(main.fqn) || new Set()).size) return 'model';
  return 'other';
}
export function fileKinds(graph, { keepFile: keep = null } = {}) {
  const out = new Map();
  for (const path of graph.sources.keys()) { if (keep && !keep(path)) continue; const k = kindOf(graph, path); if (!out.has(k)) out.set(k, []); out.get(k).push(path); }
  for (const l of out.values()) l.sort();
  return out;
}

// ---- where to start: the ways in (app entry, HTTP endpoints, pages, listeners and jobs, programs), each with how much
// it sets in motion, biggest first; then the pieces everything leans on ----
const LISTEN = /^(KafkaListener|RabbitListener|JmsListener|SqsListener|EventListener|TransactionalEventListener|StreamListener|Scheduled|Incoming|Consumer|Subscribe|MessageMapping|Job|Task|Cron|Celery\.task|shared_task|task)$/;
const MAP_RE = /@(Get|Post|Put|Delete|Patch|Request)Mapping\s*(?:\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)")?|@(GET|POST|PUT|DELETE|PATCH)\b|@Path\s*\(\s*"([^"]*)"|@(?:\w+\.)?(get|post|put|delete|patch|route|api_route)\s*\(\s*['"]([^'"]*)['"]/;
export function startHere(graph, { keep = null, keepFile = null, limit = 400 } = {}) {
  const ex = exploreIndex(graph), o = overview(graph, { keep });
  const R = new Map();
  const reach = id => { if (R.has(id)) return R.get(id); const seen = new Set([id]), q = [id], roles = new Set(), data = new Set();
    while (q.length && seen.size < limit) { const x = q.shift();
      for (const e of graph.edges.get(x) || []) for (const t of e.targets) { const tm = graph.methods.get(t.id); if (!tm || tm.external || seen.has(t.id)) continue; seen.add(t.id); q.push(t.id); roles.add(roleOf(graph, tm.owner.fqn)); } }
    const r = { n: seen.size - 1, roles: ROLE_ORDER.filter(x => roles.has(x)), more: seen.size >= limit }; R.set(id, r); return r; };
  const lines = new Map(), srcLine = (path, l) => { if (!lines.has(path)) lines.set(path, (graph.sources.get(path) || '').split(/\r?\n/)); return lines.get(path)[l - 1] || ''; };
  const httpOf = m => { // GET /orders/{id}: the method's mapping (on the lines above it) under its class's mapping
    let verb = null, p = null;
    for (let l = m.fn.line; l >= Math.max(1, m.fn.line - 6); l--) { const x = srcLine(m.file, l).match(MAP_RE); if (!x) continue;
      verb = (x[1] && x[1] !== 'Request' ? x[1] : x[3] || x[5] || (x[1] === 'Request' ? 'ANY' : null) || '').toUpperCase() || null; p = x[2] ?? x[4] ?? x[6] ?? ''; break; }
    if (verb == null && p == null) return null;
    const t = m.owner; let base = '';
    if (t && t.line) for (let l = t.line; l >= Math.max(1, t.line - 6); l--) { const x = srcLine(m.file, l).match(/@RequestMapping\s*\(\s*(?:(?:value|path)\s*=\s*)?\{?\s*"([^"]*)"|@Path\s*\(\s*"([^"]*)"/); if (x) { base = x[1] ?? x[2] ?? ''; break; } }
    const full = ('/' + [base, p].filter(Boolean).join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
    return (verb && verb !== 'API_ROUTE' && verb !== 'ROUTE' ? verb + ' ' : '') + full; };
  const groups = { entry: [], http: [], page: [], listen: [], main: [], other: [] };
  let TAGS = null; const tags = () => { if (TAGS) return TAGS; TAGS = new Set(); for (const [p, t] of graph.sources) if (/\.[mc]?[jt]sx$/.test(p)) for (const x of t.matchAll(/<([A-Z][\w$]*)[\s/>]/g)) TAGS.add(x[1]); return TAGS; };
  const seen = new Set();
  for (const e of o.entries) { const m = graph.methods.get(e.id); if (!m || !m.fn || seen.has(e.id)) continue; seen.add(e.id);
    const ann = m.fn.annotations || [], lis = ann.find(a => LISTEN.test(a.split('.').pop()));
    const it = { id: e.id, display: e.display, file: m.file, line: m.fn.line, role: e.role, ...reach(e.id) };
    if (/^(main|__main__)$/.test(m.name) || (m.name === 'run' && /Application$/.test(m.owner.name))) groups.main.push({ ...it, label: 'program start' });
    else if (lis) groups.listen.push({ ...it, label: '@' + lis.split('.').pop() });
    else if ((m.owner.annotations || []).includes('Page') && (m.fn.jsx || /^(loader|action|clientLoader|clientAction|getServerSideProps|getStaticProps|generateMetadata)$/.test(m.name)))
      groups.page.push({ ...it, label: (m.fn.jsx ? '' : m.name + ' of ') + '/' + m.file.replace(/^.*(?:^|\/)(?:pages|routes|views|screens|app)\//, '').replace(/\.[mc]?[jt]sx?$/, '').replace(/(^|\/)(index|page)$/, '') });
    else if (kindOf(graph, m.file) === 'test' || kindOf(graph, m.file) === 'tooling') continue;
    else if (m.fn.jsx && tags().has(m.name)) continue;   // a component rendered as <Name/> somewhere the call graph does not see (main.tsx, a route table)
    // a controller method with no mapping of its own is an endpoint only in Spring (the mapping can sit on the class)
    else { const h = httpOf(m); if (h || (e.controller && /^(java|kt)$/.test((m.file.split('.').pop() || '')))) groups.http.push({ ...it, label: h || 'endpoint' });
      else groups.other.push({ ...it, label: e.controller ? 'public, nothing calls it' : 'nothing calls it' }); } }
  // files that start the app (createRoot, main): not methods, so as files
  for (const path of graph.sources.keys()) { if (keepFile && !keepFile(path)) continue; if (kindOf(graph, path) !== 'entry') continue;
    const text = graph.sources.get(path) || '', ln = (text.slice(0, Math.max(0, text.search(/\b(createRoot|hydrateRoot|ReactDOM\.render|createApp|bootstrapApplication|SpringApplication\.run|__main__|main\s*\()/))).match(/\n/g) || []).length + 1;
    groups.entry.push({ file: path, line: ln, label: /createRoot|hydrateRoot|ReactDOM\.render/.test(text) ? 'renders the React app' : /SpringApplication|@SpringBootApplication/.test(text) ? 'starts the Spring app' : 'starts the program' }); }
  for (const k of ['http', 'page', 'listen', 'main', 'other']) groups[k].sort((a, b) => b.n - a.n || a.display.localeCompare(b.display));
  // what everything leans on: the most used components, services, data types
  const core = [];
  const used = new Map(); for (const [mid, cs] of ex.callers) { const m = graph.methods.get(mid); if (!m || m.external) continue; const t = m.owner.fqn; if (!used.has(t)) used.set(t, new Set());
    for (const c of cs) { const f = graph.methods.get(c.from); if (f && f.owner.fqn !== t) used.get(t).add(f.owner.fqn); } }
  for (const [id, s] of ex.usedBy) { if (!graph.types.has(id)) continue; if (!used.has(id)) used.set(id, new Set()); for (const mid of s) { const f = graph.methods.get(mid); if (f && f.owner.fqn !== id) used.get(id).add(f.owner.fqn); } }
  for (const [id, s] of used) { const t = graph.types.get(id); if (!t || !t.file || (keep && !keep(t.fqn))) continue; if (s.size < 2) continue;
    core.push({ id, name: t.name, role: roleOf(graph, id), kind: kindOf(graph, t.file.path), file: t.file.path, users: s.size, facade: !!t.facade }); }
  core.sort((a, b) => b.users - a.users);
  return { groups, core: core.slice(0, 40), counts: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])) };
}
const ROLE_ORDER = ['controller', 'ui', 'service', 'other', 'integration', 'repository', 'data'];
