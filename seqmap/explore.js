// Explore: questions you ask a call graph while clicking through it (who calls this, what does it call, what is this type).
// No drawing here; the bench renders the answers as clickable lists, the CLI could print them.
import { roleOf, methodTypes } from './core.js';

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
export function overview(graph) {
  const by = {};
  for (const t of graph.types.values()) {
    if (!t.file) continue;
    const r = roleOf(graph, t.fqn);
    (by[r] = by[r] || []).push({ id: t.fqn, name: t.name, kind: t.kind, facade: !!t.facade, file: t.file.path, methods: t.methods.filter(m => !m.external && !m.ctor).length });
  }
  for (const k in by) by[k].sort((a, b) => a.name.localeCompare(b.name));
  const ex = exploreIndex(graph);
  // entry points: methods of controllers, and project methods nothing in the project calls that call into it
  const entries = [];
  for (const m of graph.methods.values()) {
    if (m.external || m.ctor || !m.fn) continue;
    const r = roleOf(graph, m.owner.fqn);
    const called = (ex.callers.get(m.id) || []).length > 0, calls = (graph.edges.get(m.id) || []).some(e => !e.external && e.targets.length);
    if (r === 'controller' && !m.isPrivate) entries.push({ id: m.id, display: m.display, role: r, controller: true, file: m.file, line: m.line });
    else if (!called && calls && !m.isPrivate && r !== 'data') entries.push({ id: m.id, display: m.display, role: r, controller: false, file: m.file, line: m.line });
  }
  entries.sort((a, b) => (b.controller - a.controller) || a.display.localeCompare(b.display));
  return { byRole: by, entries };
}
