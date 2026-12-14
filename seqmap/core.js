import { typeChange } from './diff.js';
// Language-agnostic half of seqmap: symbol lookup, path search, call tree, diagram model.
// Input is the graph built by a language frontend + resolver (see resolve.js for its shape).

// ---- symbols: "[file:]Class.method[(Type,Type)|/arity]" ----
export function parseSpec(spec) {
  let s = String(spec || '').trim(), file = null, arity = null, params = null;
  const colon = s.lastIndexOf(':');
  if (colon > 0 && /[\/\\.]\w+$/.test(s.slice(0, colon)) && /\.(java|kt|kts|py|cpp|cc|cxx|c\+\+|hpp|hh|hxx|h|ipp|tpp|inl|[mc]?[jt]sx?)$/.test(s.slice(0, colon))) { file = s.slice(0, colon); s = s.slice(colon + 1); }
  else if (colon > 0 && !s.includes('(')) { file = s.slice(0, colon); s = s.slice(colon + 1); }
  const pm = /\(([^)]*)\)$/.exec(s); if (pm) { params = pm[1].split(',').map(x => x.trim()).filter(Boolean); s = s.slice(0, pm.index); }
  const am = /\/(\d+)$/.exec(s); if (am) { arity = +am[1]; s = s.slice(0, am.index); }
  s = s.replace('#', '.');
  const dot = s.lastIndexOf('.');
  return { file, cls: dot >= 0 ? s.slice(0, dot) : null, method: dot >= 0 ? s.slice(dot + 1) : s, arity, params };
}

export function findMethods(graph, spec) {
  const q = typeof spec === 'string' ? parseSpec(spec) : spec, out = [];
  for (const m of graph.methods.values()) {
    if (m.name !== q.method) continue;
    if (q.cls && !(m.owner.name === q.cls || m.owner.simple === q.cls || m.owner.fqn === q.cls || m.owner.fqn.endsWith('.' + q.cls) || m.owner.fqn === 'ext:' + q.cls)) continue;
    if (q.file && m.file && !(m.file === q.file || m.file.endsWith('/' + q.file) || m.file.endsWith(q.file))) continue;
    if (q.file && !m.file) continue;
    if (q.arity != null && m.params.length !== q.arity) continue;
    if (q.params && m.sig !== m.name + '(' + q.params.join(',') + ')') continue;
    out.push(m.id);
  }
  // Class.method where the class inherits the method: SurveyController.delete -> AbstractCrudController.delete
  if (!out.length && q.cls && graph.ancestors) {
    for (const t of graph.types.values()) {
      if (!(t.name === q.cls || t.simple === q.cls || t.fqn === q.cls || t.fqn.endsWith('.' + q.cls))) continue;
      if (q.file && !(t.file.path.endsWith(q.file))) continue;
      for (const a of graph.ancestors(t.fqn).slice(1)) {
        const hits = findMethods(graph, { ...q, cls: a, file: null });
        if (hits.length) { for (const h of hits) { out.push(h); (out.objs ||= {})[h] = t.fqn; } break; }
      }
    }
  }
  return out;
}

// every method as "Class.method" for pickers, most useful first
export function symbolList(graph) {
  return [...graph.methods.values()].filter(m => !m.external && !m.ctor).map(m => ({ id: m.id, label: m.display, sig: m.sig, file: m.file, line: m.line, owner: m.owner.fqn }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// ---- paths ----
// All simple paths start -> end of at most maxDepth calls. Returns { paths, truncated, reachable }.
// A path is a list of hops { edge, target: { id, obj } }.
export function findPaths(graph, startIds, endIds, { maxDepth = 12, maxPaths = 200 } = {}) {
  const ends = new Set(endIds);
  // distance to the nearest end, walking edges backwards (prunes the search)
  const rev = new Map();
  for (const [from, es] of graph.edges) for (const e of es) for (const t of e.targets) { if (!rev.has(t.id)) rev.set(t.id, new Set()); rev.get(t.id).add(from); }
  const dist = new Map(), q = [];
  for (const e of ends) { dist.set(e, 0); q.push(e); }
  while (q.length) { const x = q.shift(); for (const p of rev.get(x) || []) if (!dist.has(p)) { dist.set(p, dist.get(x) + 1); q.push(p); } }

  const paths = [], onPath = new Set(); let truncated = false;
  const targetsFrom = (e, obj) => graph.narrow ? graph.narrow(e, obj) : e.targets;
  // obj: the concrete class the current method runs on (decides which dispatch branches are possible)
  function dfs(id, obj, depth, acc) {
    if (paths.length >= maxPaths) { truncated = true; return; }
    onPath.add(id);
    for (const e of graph.edges.get(id) || []) for (const t0 of targetsFrom(e, obj)) {
      const t = e.viaThis && !e.dispatch ? { ...t0, obj } : t0;
      if (ends.has(t.id)) { paths.push([...acc, { edge: e, target: t }]); if (paths.length >= maxPaths) { truncated = true; break; } continue; }
      const d = dist.get(t.id);
      if (d == null || depth + 1 + d > maxDepth || onPath.has(t.id)) continue;
      dfs(t.id, t.obj, depth + 1, [...acc, { edge: e, target: t }]);
    }
    onPath.delete(id);
  }
  for (const s of startIds) { if (ends.has(s)) continue; dfs(s, (startIds.objs && startIds.objs[s]) || graph.methods.get(s).owner.fqn, 0, []); }
  const best = Math.min(...startIds.map(s => dist.has(s) ? dist.get(s) : Infinity));
  return { paths, truncated, shortest: best, reachableIgnoringDepth: isFinite(best) };
}

// one step per call site; overloads the resolver could not tell apart share a step
const stepKey = e => e.line + ':' + e.name + ':' + (e.ambiguous ? '*' : e.declared);

// ---- whole call tree (no end method): everything the start calls, level by level ----
// Goes as deep as maxDepth allows while the diagram stays within maxCalls calls.
// Library calls are left out unless libraries is set; framework methods inherited by the project's own
// types (userRepository.save) and calls to interfaces without an implementation stay in.
// -> { root, depth, complete, calls, overBudget }
export function buildCallTree(graph, startId, rootObj, { maxDepth = 12, maxCalls = 300, libraries = false } = {}) {
  const keep = e => libraries || !e.external || graph.types.has(e.targets[0].obj);
  const targetsFrom = (e, obj) => graph.narrow ? graph.narrow(e, obj) : e.targets;
  function build(limit) {
    let calls = 0, cut = false;
    function node(id, obj, depth, stack) {
      const n = { id, obj, steps: [] };
      const es = (graph.edges.get(id) || []).filter(keep);
      if (depth >= limit) { if (es.length) cut = true; return n; }
      const byKey = new Map();
      es.forEach((e, i) => {
        const k = stepKey(e);
        let st = byKey.get(k);
        if (!st) { st = { key: k, edge: e, order: i, targets: new Map() }; byKey.set(k, st); n.steps.push(st); }
        for (const t of targetsFrom(e, obj)) {
          const tobj = e.viaThis && !e.dispatch ? obj : t.obj, tk = t.id + '@' + tobj;
          if (st.targets.has(tk)) continue;
          calls++;
          const recursive = stack.includes(t.id);
          st.targets.set(tk, { id: t.id, obj: tobj, onPath: true, recursive, node: recursive ? null : node(t.id, tobj, depth + 1, [...stack, t.id]) });
        }
      });
      return n;
    }
    const root = node(startId, rootObj, 0, [startId]);
    return { root, calls, complete: !cut };
  }
  let best = null;
  for (let d = 1; d <= maxDepth; d++) {
    const r = build(d);
    if (r.calls > maxCalls && best) return { ...best, overBudget: true };
    best = { ...r, depth: d };
    if (r.complete || r.calls > maxCalls) return { ...best, overBudget: r.calls > maxCalls };
  }
  return { ...best, overBudget: false };
}

// ---- call tree: paths merged by shared prefix ----
// Node { id, obj, steps: Step[] }   Step { key, edge, order, targets: Map<id, { id, obj, node|null, onPath }> }
export function buildTree(graph, paths, rootObj = null) {
  if (!paths.length) return null;
  const root = { id: paths[0][0].edge.from, obj: rootObj || graph.methods.get(paths[0][0].edge.from).owner.fqn, steps: [] };
  for (const path of paths) {
    let node = root;
    for (const hop of path) {
      const e = hop.edge, key = stepKey(e);
      let st = node.steps.find(s => s.key === key);
      if (!st) {
        st = { key, edge: e, order: (graph.edges.get(e.from) || []).indexOf(e), targets: new Map() };
        node.steps.push(st);
      }
      const obj = e.viaThis && !e.dispatch ? node.obj : hop.target.obj, tk = hop.target.id + '@' + obj;
      let tg = st.targets.get(tk);
      if (!tg) { tg = { id: hop.target.id, obj, node: null, onPath: true }; st.targets.set(tk, tg); }
      if (!tg.node) tg.node = { id: hop.target.id, obj, steps: [] };
      node = tg.node;
    }
  }
  // enumerate every known implementation / overload, not just the ones on a path
  (function fill(node) {
    node.steps.sort((a, b) => a.order - b.order);
    for (const st of node.steps) {
      const siblings = (graph.edges.get(st.edge.from) || []).filter(e => stepKey(e) === st.key);
      for (const e of siblings) for (const t of (graph.narrow ? graph.narrow(e, node.obj) : e.targets)) {
        const obj = e.viaThis && !e.dispatch ? node.obj : t.obj, tk = t.id + '@' + obj;
        if (!st.targets.has(tk)) st.targets.set(tk, { id: t.id, obj, node: null, onPath: false });
      }
      for (const t of st.targets.values()) if (t.node) fill(t.node);
    }
  })(root);
  return root;
}

// ---- diagram model (what the PlantUML renderer and the Sketch board both draw) ----
// { title, participants: [{ key, label, kind }], events: [...] }
//   call   { from, to, label, status, ret }    return { from, to, label, status }
//   altStart { label }  else { label }  altEnd    groupStart { label }  groupEnd    note { over, text }
//   activate { p }  deactivate { p }
// status: null (no trace given) | 'confirmed' | 'unconfirmed'
// long argument lists: the first few, then how many more (the whole text stays in event.full)
function splitArgs(s) { const out = []; let depth = 0, q = null, cur = '';
  for (const ch of String(s)) { if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") q = ch; else if ('([{<'.includes(ch)) depth++; else if (')]}>'.includes(ch)) depth--;
    if (ch === ',' && depth <= 0) { out.push(cur.trim()); cur = ''; } else cur += ch; }
  if (cur.trim()) out.push(cur.trim()); return out; }
const refText = r => !r ? '' : String(r.n).split('.').pop() + (r.args && r.args.length ? '<' + r.args.map(refText).join(', ') + '>' : '') + (r.array && !r.args ? '[]' : '');
// "a, b" + the callee's parameters -> "a: String, b: List<Order>"
export function typedArgs(args, m) {
  if (!m || !m.params || !m.params.length || !args) return args;
  return splitArgs(args).map((a, i) => { const p = m.params[Math.min(i, m.params.length - 1)], t = p && p.t && p.t.n ? refText(p.t) : '';
    return t && t !== '?' ? `${a}: ${t}${p.vararg ? '...' : ''}` : a; }).join(', ');
}
export function shortArgs(s) {
  if (!s || s.length <= 40) return s || '';
  const parts = splitArgs(s), clip = x => x.length > 24 ? x.slice(0, 21) + '...' : x;
  let out = '', k = 0;
  for (; k < parts.length; k++) { const next = (k ? out + ', ' : '') + clip(parts[k]); if (next.length > 40 && k) break; out = next; }
  return k < parts.length ? out + `, …+${parts.length - k}` : out;
}

export function toDiagram(graph, tree, { returns = true, title = null, status = null, changes = null } = {}) {
  const parts = new Map(), events = [], noted = new Set();
  const typeOf = fqn => graph.types.get(fqn);
  function part(fqn, id) {
    if (!parts.has(fqn)) {
      const t = typeOf(fqn), m = id && graph.methods.get(id);
      const label = t ? t.name : fqn.replace(/^(ext|prim):/, '');
      const kind = !t ? 'external' : t.kind === 'interface' ? 'interface' : (m && m.external) ? 'framework' : t.kind === 'file' ? 'file' : 'class';
      parts.set(fqn, { key: fqn, label, kind, role: roleOf(graph, fqn), annotations: t ? t.annotations : [], diff: typeChange(changes, graph, fqn) });
    }
    return fqn;
  }
  const memo = new Map();   // one status per branch, however often it is asked for
  const st = (step, tgt, fromObj) => { if (!status) return null; const k = (step ? step.key : '') + '|' + tgt.id + '@' + tgt.obj + '|' + fromObj;
    if (!memo.has(k)) memo.set(k, status(step, tgt, fromObj)); return memo.get(k); };
  const retLabel = m => {
    if (!m || m.external || !m.fn || !m.fn.ret || m.fn.ret.k) return '';
    const r = m.fn.ret; if (r.n === 'void' || r.n === 'Unit' && m.owner.file && m.owner.file.lang === 'kotlin') return '';
    return r.n.split('.').pop() + (r.args && r.args.length ? '<' + r.args.map(a => a.n.split('.').pop()).join(', ') + '>' : '');
  };
  // mode: 'short' | 'full' | 'typed' (every argument with the parameter type it goes to) | 'typedShort'
  const callLabel = (step, tgt, mode = 'short') => {
    const m = graph.methods.get(tgt.id), e = step.edge;
    const typed = /typed/.test(mode) ? typedArgs(e.args || '', m) : e.args || '';
    // constructors read as what they do: new Order(...)
    let l = (e.name === '<init>' && m ? (m.cpp ? '' : 'new ') + m.owner.simple : e.name) + '(' + (mode === 'full' || mode === 'typed' ? typed : shortArgs(typed)) + ')';
    const objT = typeOf(tgt.obj);
    if (m && !m.external && objT && m.owner.fqn !== tgt.obj) l += ' [' + m.owner.name + ']';
    if (m && m.external && m.inheritedFrom) l += ' [' + m.inheritedFrom + ']';
    return l;
  };
  const implLabel = (step, tgt, fromObj, parentStatus) => {
    const m = graph.methods.get(tgt.id), s = parentStatus === 'unconfirmed' ? 'unconfirmed' : st(step, tgt, fromObj);
    const kind = step.edge.ambiguous && !step.edge.dispatch ? 'overload' : 'implementation';
    const who = step.edge.ambiguous && !step.edge.dispatch ? m.sig : typeOf(tgt.obj) ? typeOf(tgt.obj).name : m.owner.name;
    const what = s === 'confirmed' ? `confirmed ${kind}` : s === 'unconfirmed' ? `possible ${kind} (unconfirmed)` : `possible ${kind}`;
    return `${what}: ${who}` + (tgt.onPath ? '' : ' (not on the path)');
  };

  function call(fromObj, step, tgt, parentStatus) {
    // nothing under a call the trace did not see can count as confirmed
    const m = graph.methods.get(tgt.id), to = part(tgt.obj, tgt.id), s = parentStatus === 'unconfirmed' ? 'unconfirmed' : st(step, tgt, fromObj);
    const types = methodTypes(graph, m), at = events.length;
    const short = callLabel(step, tgt), whole = callLabel(step, tgt, 'full'), typed = callLabel(step, tgt, 'typed'), typedShort = callLabel(step, tgt, 'typedShort');
    events.push({ t: 'call', from: fromObj, to, label: short, full: whole !== short ? whole : undefined, typed: typed !== whole ? typed : undefined, typedShort: typedShort !== short ? typedShort : undefined, status: s, line: step.edge.line, target: tgt.id, diff: changes ? changes.methods.get(tgt.id) || null : null, types: [...types.params, ...types.ret] });
    // explain an unusual participant once, at its first message
    const note = tgt.recursive ? 'recursive call: already running higher up,\nnot expanded again' : step.edge.noImpl ? 'no implementation in this codebase\n(generated code or a framework proxy, e.g. Spring Data)'
      : m && m.external && m.inheritedFrom ? `provided by ${m.inheritedFrom} (framework)` : null;
    if (note && (tgt.recursive || !noted.has(to))) { noted.add(to); events.push({ t: 'note', over: to, text: note }); }
    events.push({ t: 'activate', p: to });
    // a this./super. call never gets a span of its own (proxies do not see it), so it does not hide what happens inside it
    if (tgt.node) node(tgt.node, step.edge.viaThis && s === 'unconfirmed' ? parentStatus : s);
    if (returns) events.push({ t: 'return', from: to, to: fromObj, label: retLabel(m), status: s, types: types.ret });
    events.push({ t: 'deactivate', p: to });
    // hot: this call or something under it is changed by the diff
    if (changes) events[at].hot = events.slice(at).some(e => e.t === 'call' && e.diff);
  }
  function node(n, parentStatus = null) {
    for (const step of n.steps) {
      const ctx = step.edge.ctx && step.edge.ctx.kind !== 'scope' ? step.edge.ctx : null;
      if (ctx) events.push({ t: 'groupStart', label: ctx.label });
      const tgts = [...step.targets.values()].sort((a, b) => (b.onPath - a.onPath));
      const branch = (step.edge.dispatch && !step.edge.noImpl) || tgts.length > 1;
      if (branch) {
        tgts.forEach((tg, i) => { events.push(i ? { t: 'else', label: implLabel(step, tg, n.obj, parentStatus) } : { t: 'altStart', label: implLabel(step, tg, n.obj, parentStatus) }); call(n.obj, step, tg, parentStatus); });
        events.push({ t: 'altEnd' });
      } else call(n.obj, step, tgts[0], parentStatus);
      if (ctx) events.push({ t: 'groupEnd' });
    }
  }
  const start = graph.methods.get(tree.id);
  const p0 = part(tree.obj, tree.id);
  const t0 = methodTypes(graph, start);
  events.push({ t: 'call', from: null, to: p0, label: start.name + '(' + start.params.map(p => p.n).join(', ') + ')', status: st(null, { id: tree.id, obj: tree.obj }, null), target: tree.id,
    diff: changes ? changes.methods.get(tree.id) || null : null, types: [...t0.params, ...t0.ret] });
  events.push({ t: 'activate', p: p0 });
  node(tree, events[0].status);
  if (returns) events.push({ t: 'return', from: p0, to: null, label: retLabel(start), types: t0.ret });
  events.push({ t: 'deactivate', p: p0 });
  if (changes) events[0].hot = events.some(e => e.t === 'call' && e.diff);
  return { title, participants: [...parts.values()], events };
}

// ---- PlantUML ----
export function toPlantUML(d, { colors = true, fullArgs = false, argTypes = false } = {}) {
  const alias = new Map(); d.participants.forEach((p, i) => alias.set(p.key, 'P' + (i + 1)));
  const q = s => String(s).replace(/\n/g, '\\n');
  const L = ['@startuml', 'skinparam sequenceMessageAlign left', 'skinparam responseMessageBelowArrow true', 'autoactivate off'];
  if (d.title) L.push('title ' + q(d.title));
  for (const p of d.participants) {
    const kw = p.kind === 'interface' ? 'participant' : p.kind === 'external' || p.kind === 'framework' ? 'participant' : 'participant';
    const st = p.kind === 'interface' ? ' <<interface>>' : p.kind === 'external' ? ' <<external>>' : p.kind === 'framework' ? ' <<framework>>' : '';
    const ds = p.diff ? ` <<${p.diff === 'added' ? 'new' : 'changed'}>>` : '';
    L.push(`${kw} "${p.label}" as ${alias.get(p.key)}${st}${ds}${colors && ROLE_STYLE[p.role] ? ' ' + ROLE_STYLE[p.role].puml : ''}`);
  }
  const used = colors ? ROLES.filter(r => d.participants.some(p => p.role === r) && ROLE_STYLE[r]) : [];
  // one legend (PlantUML allows one): layers, and with a diff what the arrow colours mean
  const leg = [];
  if (used.length) leg.push(used.map(r => `<back:${ROLE_STYLE[r].puml}> ${r} </back>`).join(' '));
  if (d.diffMode) leg.push('<color:#13937A>new</color>  <color:#D98E0B>changed</color>  leads to a change  <color:#9E9E9E>unchanged</color>');
  if (leg.length) L.push('legend top right', ...leg, 'endlegend');
  let ind = 0; const push = s => L.push('  '.repeat(ind) + s);
  // with a diff: new calls green, changed orange, calls leading to a change black, the rest grey (the trace stays in the text)
  const arrow = (dashed, status, e) => {
    const c = d.diffMode ? (e.diff === 'added' ? '[#13937A]' : e.diff === 'changed' ? '[#D98E0B]' : e.hot ? '' : '[#9E9E9E]')
      : status === 'confirmed' ? '[#2E7D32]' : status === 'unconfirmed' ? '[#9E9E9E]' : '';
    return dashed ? `-${c}->` : `-${c}>`;
  };
  const tag = (s, e) => (s === 'confirmed' ? ' <<confirmed>>' : s === 'unconfirmed' ? ' <<possible>>' : '') + (e && e.diff ? ` <<${e.diff === 'added' ? 'new' : 'changed'}>>` : '');
  for (const e of d.events) {
    switch (e.t) {
      case 'call': { const lb = callText(e, fullArgs, argTypes); push(e.from == null ? `[${arrow(false, e.status, e)} ${alias.get(e.to)} : ${q(lb)}${tag(e.status, e)}` : `${alias.get(e.from)} ${arrow(false, e.status, e)} ${alias.get(e.to)} : ${q(lb)}${tag(e.status, e)}`); break; }
      case 'return': push(e.to == null ? `[<-- ${alias.get(e.from)}${e.label ? ' : ' + q(e.label) : ''}` : `${alias.get(e.from)} ${arrow(true, e.status, { diff: null, hot: true })} ${alias.get(e.to)}${e.label ? ' : ' + q(e.label) : ''}`); break;
      case 'activate': push('activate ' + alias.get(e.p)); break;
      case 'deactivate': push('deactivate ' + alias.get(e.p)); break;
      case 'altStart': push('alt ' + q(e.label)); ind++; break;
      case 'else': ind--; push('else ' + q(e.label)); ind++; break;
      case 'altEnd': ind--; push('end'); break;
      case 'groupStart': push('group ' + q(e.label)); ind++; break;
      case 'groupEnd': ind--; push('end'); break;
      case 'note': push(`note right of ${alias.get(e.over)} : ${q(e.text)}`); break;
    }
  }
  L.push('@enduml');
  return L.join('\n') + '\n';
}

// ---- Mermaid (sequenceDiagram) ----
// Mermaid cannot color single arrows, so trace results go into the label: "(confirmed)" / "(possible)".
// It has no found messages either: the first call comes from a "caller" participant.
export function toMermaid(d, { fullArgs = false, argTypes = false } = {}) {
  const alias = new Map(); d.participants.forEach((p, i) => alias.set(p.key, 'P' + (i + 1)));
  // text inside a message or note: entity codes for what Mermaid would read as syntax or HTML
  const ENT = { '#': '#35;', ';': '#59;', '<': '#lt;', '>': '#gt;', '\n': '<br/>' };
  const q = s => String(s).replace(/[#;<>\n]/g, c => ENT[c]);   // one pass, so an inserted entity is never escaped again
  const name = s => String(s).replace(/"/g, "'");
  const L = ['sequenceDiagram'];
  if (d.title) L.push('  title ' + q(d.title));
  const needsCaller = d.events.some(e => (e.t === 'call' && e.from == null) || (e.t === 'return' && e.to == null));
  if (needsCaller) L.push('  participant caller as (caller)');
  for (const p of d.participants) {
    const st = p.kind === 'interface' ? ' (interface)' : p.kind === 'external' ? ' (library)' : '';
    L.push(`  participant ${alias.get(p.key)} as ${name(p.label + st + (p.diff ? (p.diff === 'added' ? ' (new)' : ' (changed)') : ''))}`);
  }
  const who = k => k == null ? 'caller' : alias.get(k);
  const tag = s => s === 'confirmed' ? ' (confirmed)' : s === 'unconfirmed' ? ' (possible)' : '';
  let ind = 1; const push = s => L.push('  '.repeat(ind) + s);
  d.events.forEach((e, i) => {
    switch (e.t) {
      case 'call': push(`${who(e.from)}->>${who(e.to)}: ${q(callText(e, fullArgs, argTypes))}${tag(e.status)}${e.diff ? (e.diff === 'added' ? ' (new)' : ' (changed)') : ''}`); break;
      case 'return': push(`${who(e.from)}-->>${who(e.to)}: ${q(e.label || 'void')}`); break;   // a message needs text after the colon
      case 'activate': push('activate ' + who(e.p)); break;
      case 'deactivate': push('deactivate ' + who(e.p)); break;
      case 'altStart': push('alt ' + q(e.label)); ind++; break;
      case 'else': ind--; push('else ' + q(e.label)); ind++; break;
      case 'altEnd': case 'groupEnd': ind--; push('end'); break;
      case 'groupStart': {   // Mermaid has no labelled group: a shaded box with the label as a note over its first caller
        push('rect rgba(128, 128, 128, 0.08)'); ind++;
        const next = d.events.slice(i + 1).find(x => x.t === 'call');
        push(`Note over ${who(next ? next.from : d.participants[0].key)}: ${q(e.label)}`); break; }
      case 'note': push(`Note right of ${who(e.over)}: ${q(e.text)}`); break;
    }
  });
  return L.join('\n') + '\n';
}

// ---- roles: which part of the application a type plays (drives the colours) ----
export const ROLES = ['controller', 'ui', 'service', 'repository', 'integration', 'data', 'library', 'other'];
export const ROLE_STYLE = {
  controller: { puml: '#DCE4FB', what: 'controllers / API / pages' }, ui: { puml: '#D3F1F5', what: 'React components / UI' }, service: { puml: '#CBEEE4', what: 'services' },
  repository: { puml: '#FBE8C2', what: 'repositories / data access' }, integration: { puml: '#F9DCD6', what: 'messaging, mail, HTTP clients' },
  data: { puml: '#FCE1EE', what: 'entities, DTOs, records, enums' }, library: { puml: '#EEEEEE', what: 'libraries / framework' } };
const ROLE_ANN = [
  [/^(Rest)?Controller(Advice)?$/, 'controller'], [/^Service$/, 'service'], [/^Repository$/, 'repository'],
  [/^(FeignClient|KafkaListener|RabbitListener|JmsListener)$/, 'integration'],
  [/^(Entity|Document|Table|Embeddable|MappedSuperclass|Data|Value)$/, 'data'],
  // JavaScript / TypeScript (lang/ts.js marks modules): React components and pages are the UI, hooks the logic, HTTP modules the clients, stores the state
  [/^Page$/, 'controller'], [/^Component$/, 'ui'], [/^(Hook|Injectable)$/, 'service'], [/^HttpClient$/, 'integration'], [/^Store$/, 'repository']];
const ROLE_NAME = [
  [/(Controller|Resource|Handler|Endpoint|Router)$/, 'controller'],
  [/(Rabbit|Kafka|Amqp|Jms|Mqtt|Mail|Sms|RestCall|RestTemplate|WebClient)|Mq(?=[A-Z]|$)|(Client|Gateway|Publisher|Producer|Sender|Listener|Consumer|Notifier)$/, 'integration'],
  [/(Repository|Repo|Dao|Store|Slice)$/, 'repository'],
  [/(Service|ServiceImpl|Facade|Manager|UseCase|Interactor)$/, 'service'],
  [/(Dto|DTO|Request|Response|Entity|Model|Event|Command|Form|Payload|Details?|Info|Summary)$/, 'data']];
const ACCESSOR = /^(get|set|is|has|with|equals|hashCode|toString|builder|copy|component\d+|compareTo)/;
// a plain data holder: fields, and only accessors or constructors
const isDataLike = t => t.kind === 'class' && t.fields.size > 0 && !t.abstract && t.methods.every(m => m.ctor || ACCESSOR.test(m.name));
function ownRole(graph, key) {
  const t = graph.types.get(key), name = t ? t.simple : String(key).replace(/^(ext|prim):/, '').split('.').pop();
  if (t && (t.annotations || []).includes('Page')) return 'controller';   // a page is an entry point first, a component second
  if (t) for (const a of t.annotations || []) for (const [re, r] of ROLE_ANN) if (re.test(a.split('.').pop())) return r;
  if (t && t.supers.some(x => /Repository$/.test(x.id))) return 'repository';
  for (const [re, r] of ROLE_NAME) if (re.test(name)) return r;
  if (!t) return 'library';
  if (t.kind === 'enum' || t.kind === 'record' || t.decl.data || isDataLike(t)) return 'data';
  return 'other';
}
export function roleOf(graph, key) {
  const r = ownRole(graph, key);
  // a service built on a REST/messaging base class (OrderArchiveService extends AbstractRestCallService) is an integration
  if ((r === 'service' || r === 'other') && graph.types.has(key) && graph.ancestors(key).some(a => a !== key && graph.types.has(a) && ownRole(graph, a) === 'integration')) return 'integration';
  return r;
}

// ---- data types that flow through the diagram: parameters and results of its calls, and what their fields hold ----
// -> [{ key, name, stereo, fields: [{ n, type, ref, many }], constants, usedIn, viaField }]
const WRAP = /^(List|MutableList|ArrayList|LinkedList|Set|MutableSet|HashSet|TreeSet|Collection|Iterable|Sequence|Stream|Optional|Flux|Mono|Page|Slice|Array|Map|MutableMap|HashMap|LinkedHashMap|ResponseEntity|CompletableFuture|Future|Deque|Queue)$/;
// the data types (entities, DTOs, records, data classes, enums) inside a declared type: List<OrderDetail> -> OrderDetail, many
const simpleId = id => String(id).replace(/^(ext|prim|tvar):/, '').split('.').pop();
// entities, DTOs, records, enums, and any other own class that holds data (Money, Address...): not controllers, services, repositories or clients
const isDataType = (graph, id) => { if (!graph.types.has(id)) return false; const t = graph.types.get(id), r = roleOf(graph, id);
  return r === 'data' || (r === 'other' && t.kind !== 'interface' && !t.facade && !/(Exception|Error|Config|Configuration|Application|Properties|Util|Utils|Helper|Mapper|Converter|Factory|Builder|Aspect|Filter|Interceptor)$/.test(t.name)); };
function dataIn(graph, r, many = false, acc = []) { if (!r) return acc; const w = WRAP.test(simpleId(r.id));
  if (isDataType(graph, r.id)) acc.push({ id: r.id, many }); for (const a of r.args || []) dataIn(graph, a, many || w, acc); return acc; }
// every project type a method takes or returns (for links from a message to the data boxes)
export function methodTypes(graph, m) {
  if (!m || m.external || !m.fn) return { params: [], ret: [] };
  const all = (r, acc = []) => { if (!r) return acc; if (graph.types.has(r.id)) acc.push(r.id); for (const a of r.args || []) all(a, acc); return acc; };
  const params = m.params.flatMap(p => p.t && p.t.n ? all(graph.resolveRef(p.t, m.owner, m.fn)) : []);
  const ret = m.fn.ret && !m.fn.ret.k && m.fn.ret.n ? all(graph.resolveRef(m.fn.ret, m.owner, m.fn)) : [];
  return { params: [...new Set(params)], ret: [...new Set(ret)] };
}

// data types that flow through the diagram: parameters and results of its calls, and (depth levels of) what their fields hold
export function collectData(graph, d, opts = {}) {
  const seeds = new Map(), seen = new Set();
  const seed = (id, why) => { if (!seeds.has(id)) seeds.set(id, []); seeds.get(id).push(why); };
  for (const e of d.events) {
    if (e.t !== 'call' || !e.target || seen.has(e.target)) continue; seen.add(e.target);
    const m = graph.methods.get(e.target); if (!m || m.external || !m.fn) continue;
    for (const p of m.params) for (const x of dataIn(graph, p.t && p.t.n ? graph.resolveRef(p.t, m.owner, m.fn) : null)) seed(x.id, `${p.n} of ${m.display}()`);
    const r = m.fn.ret && !m.fn.ret.k && m.fn.ret.n ? graph.resolveRef(m.fn.ret, m.owner, m.fn) : null;
    for (const x of dataIn(graph, r)) seed(x.id, `returned by ${m.display}()`);
  }
  return dataFrom(graph, seeds, opts);
}
// the data model a diff touches: changed data types, what they reference, and the data types that reference them
export function changedData(graph, changes, opts = {}) {
  const seeds = new Map();
  for (const t of graph.types.values()) if (isDataType(graph, t.fqn) && (changes.types.has(t.fqn) || changes.fields.has(t.fqn) || changes.removedFields.has(t.fqn) || t.methods.some(m => changes.methods.has(m.id)))) seeds.set(t.fqn, []);
  return dataFrom(graph, seeds, { ...opts, incoming: true, max: opts.max || 24 });
}
// seeds: Map(id -> usedIn texts) -> [{ key, name, stereo, fields: [{ n, type, ref, many, diff }], constants, usedIn, viaField, diff }]
function dataFrom(graph, seeds, { max = 14, depth = 1, changes = null, incoming = false } = {}) {
  const out = new Map();
  const label = r => !r ? '?' : simpleId(r.id) + (r.args && r.args.length ? '<' + r.args.map(label).join(', ') + '>' : '');
  const entry = (id, viaField) => {
    if (!out.has(id)) { if (out.size >= max) return null; const t = graph.types.get(id);
      const st = t.kind === 'enum' ? 'enumeration' : t.kind === 'record' ? 'record' : t.decl.data ? 'data class'
        : (t.annotations || []).some(a => /^(Entity|Document|Table)$/.test(a)) ? 'entity' : (t.annotations || []).includes('Embeddable') ? 'embeddable' : '';
      out.set(id, { key: id, name: t.name, stereo: st, fields: [], constants: t.decl.constants || [], usedIn: [], viaField, t, diff: typeChange(changes, graph, id), lvl: 0 }); }
    return out.get(id); };
  for (const [id, why] of seeds) { const en = entry(id, false); if (en) en.usedIn.push(...why); }
  // context: data types whose fields point at a seed (what else a changed entity affects)
  if (incoming) for (const t of graph.types.values()) { if (out.has(t.fqn) || !isDataType(graph, t.fqn)) continue;
    for (const f of t.fields.values()) { if (!f.t || f.t.k !== 'type' || !f.t.t) continue;
      const hit = dataIn(graph, graph.resolveRef(f.t.t, t)).find(x => seeds.has(x.id));
      if (hit) { const en = entry(t.fqn, true); if (en) { en.usedIn.push(`refers to ${graph.types.get(hit.id).name}`); en.lvl = depth; } break; } } }
  const queue = [...out.values()].map(en => [en, en.lvl]);
  while (queue.length) {
    const [en, lvl] = queue.shift(), t = en.t, fc = changes && changes.fields.get(en.key);
    for (const f of t.fields.values()) {
      if (f.isStatic || !f.t || f.t.k !== 'type' || !f.t.t) continue;
      const r = graph.resolveRef(f.t.t, t), tgt = dataIn(graph, r)[0];
      const field = { n: f.n, type: label(r), ref: null, many: false, diff: (fc && fc.get(f.n)) || null };
      if (tgt && tgt.id !== en.key && (out.has(tgt.id) || lvl < depth)) { const had = out.has(tgt.id), to = entry(tgt.id, true);
        if (to) { field.ref = tgt.id; field.many = tgt.many; if (!had) { to.lvl = lvl + 1; queue.push([to, lvl + 1]); } } }
      en.fields.push(field);
    }
    for (const rf of (changes && changes.removedFields.get(en.key)) || []) en.fields.push({ n: rf.n, type: rf.type, ref: null, many: false, diff: 'removed' });
  }
  // two types with one name (a model Article and a view Article): add the package they live in
  const L = [...out.values()], dup = n => L.filter(x => x.t.name === n).length > 1;
  for (const x of L) if (dup(x.t.name)) { const parts = x.key.split('.'); x.name += ` (${parts[parts.length - 2] || 'default'})`; }
  return L.map(({ t, lvl, ...rest }) => rest);
}

export function toDataPlantUML(data, title) {
  const al = new Map(data.map((x, i) => [x.key, 'D' + (i + 1)]));
  const L = ['@startuml', 'hide empty methods', 'hide empty members'];
  if (title) L.push('title ' + title);
  for (const x of data) {
    const enumish = x.stereo === 'enumeration';
    const st = [x.stereo && !enumish ? x.stereo : '', x.diff || ''].filter(Boolean).map(v => `<<${v}>>`).join(' ');
    L.push(`${enumish ? 'enum' : 'class'} "${x.name}" as ${al.get(x.key)}${st ? ' ' + st : ''}${x.diff ? (x.diff === 'added' ? ' #CBEEE4' : ' #FBE8C2') : ''} {`);
    for (const c of x.constants) L.push('  ' + c);
    for (const f of x.fields) L.push(`  ${f.diff === 'removed' ? '--' : ''}${f.n} : ${f.type}${f.diff ? ` <<${f.diff}>>` : ''}${f.diff === 'removed' ? '--' : ''}`);
    L.push('}');
    if (x.usedIn.length) L.push(`note bottom of ${al.get(x.key)} : ${x.usedIn.slice(0, 3).join('\\n')}${x.usedIn.length > 3 ? `\\n(+${x.usedIn.length - 3} more)` : ''}`);
  }
  for (const x of data) for (const f of x.fields) if (f.ref && al.has(f.ref)) L.push(`${al.get(x.key)} --> ${f.many ? '"0..*" ' : ''}${al.get(f.ref)} : ${f.n}`);
  L.push('@enduml'); return L.join('\n') + '\n';
}
export function toDataMermaid(data) {
  const al = new Map(data.map((x, i) => [x.key, 'D' + (i + 1)]));
  const t = s => String(s).replace(/</g, '~').replace(/>/g, '~');
  const L = ['classDiagram'];
  for (const x of data) {
    L.push(`  class ${al.get(x.key)}["${x.name}"] {`);
    if (x.stereo || x.diff) L.push(`    <<${[x.stereo, x.diff].filter(Boolean).join(', ')}>>`);
    for (const c of x.constants) L.push('    ' + c);
    for (const f of x.fields) L.push(`    ${t(f.type)} ${f.n}${f.diff ? ' (' + f.diff + ')' : ''}`);
    L.push('  }');
  }
  for (const x of data) for (const f of x.fields) if (f.ref && al.has(f.ref)) L.push(`  ${al.get(x.key)} --> ${f.many ? '"*" ' : ''}${al.get(f.ref)} : ${f.n}`);
  return L.join('\n') + '\n';
}

// keep only the branches of a call tree that lead to a change (for text output; the board collapses instead)
export function pruneUnchanged(node, changes) {
  let any = false;
  for (const step of [...node.steps]) {
    for (const [k, tgt] of [...step.targets]) {
      const inner = tgt.node ? pruneUnchanged(tgt.node, changes) : false;   // always prune inside, even a changed method
      const keep = changes.methods.has(tgt.id) || inner;
      if (keep) any = true; else step.targets.delete(k);
    }
    if (!step.targets.size) node.steps.splice(node.steps.indexOf(step), 1);
  }
  return any;
}

// the label of a call event in the chosen form
export const callText = (e, full, types) => types ? (full ? e.typed || e.full || e.label : e.typedShort || e.label) : full ? e.full || e.label : e.label;
