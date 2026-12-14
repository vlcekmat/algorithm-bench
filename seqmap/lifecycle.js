// The life of one class: where objects of it are created (or loaded), where they are kept, passed along, changed and read,
// and where they end (closed, disposed, deleted, or simply dropped for the garbage collector). Plus the states an enum
// status field moves through, and which methods move it there.
import { usages } from './usages.js';
import { methodInfo, typeInfo } from './explore.js';
import { roleOf } from './core.js';

// methods whose call ends an object's life
const END_RE = /^(close|dispose|destroy|release|shutdown|shutdownNow|stop|cancel|terminate|disconnect|unsubscribe|free|finish|complete|cleanup|cleanUp|teardown|tearDown|unmount|invalidate|expire|abort|kill|quit|exit|__exit__|__del__|finalize|~.*)$/;
// methods elsewhere that take one and remove it for good
const DEL_RE = /^(delete|remove|destroy|evict|purge|drop|discard|unregister|detach|erase|archive)/i;
// methods elsewhere that hand back one that already exists (from storage, a cache, a registry)
const LOAD_RE = /^(find|get|load|fetch|read|query|lookup|search|select|retrieve)/i;
const BEAN_RE = /^(Component|Service|Repository|Controller|RestController|Configuration|Singleton|ApplicationScoped|RequestScoped|Named|Injectable|Module)$/;
const ENTITY_RE = /^(Entity|Table|Document|Embeddable|MappedSuperclass)$/;
const MANY_RE = /\b(List|Set|Map|Collection|Iterable|Queue|Deque|Stack|Array|Seq|Sequence|MutableList|MutableSet|MutableMap|Vec|vector|list|dict|set)\b|\[\]/;

const CAP = 60;

// for every type: the methods that take it and the ones that return it (built once per project)
const SIG = new WeakMap();
function sigIndex(graph) { let X = SIG.get(graph); if (X) return X; X = { takes: new Map(), gives: new Map() };
  const put = (map, id, mid) => { if (!map.has(id)) map.set(id, new Set()); map.get(id).add(mid); };
  for (const m of graph.methods.values()) { if (m.external || !m.fn) continue; const inf = methodInfo(graph, m.id); if (!inf) continue;
    for (const p of inf.params) for (const id of p.ids) put(X.takes, id, m.id);
    if (inf.ret) for (const id of inf.ret.ids) put(X.gives, id, m.id); }
  SIG.set(graph, X); return X; }   // entries per stage: a class used in hundreds of places keeps the first ones and a count

export function lifecycle(graph, fqn, { cap = CAP } = {}) {
  const t = graph.types.get(fqn); if (!t || !t.file) return null;
  const lang = t.file.lang, mine = m => m && m.owner === t;
  const ti = typeInfo(graph, fqn), U = usages(graph, 't:' + fqn) || { hits: [] };
  const ref = id => { const m = graph.methods.get(id); return m ? { k: 'm', id, name: m.display, file: m.file } : null; };
  const st = { born: [], kept: [], passed: [], changed: [], read: [], ended: [] }, more = { born: 0, kept: 0, passed: 0, changed: 0, read: 0, ended: 0 };
  const seen = new Set();
  const add = (stage, e) => { const k = stage + '|' + (e.path || '') + ':' + (e.line || 0) + '|' + (e.via || '') + '|' + (e.how || ''); if (seen.has(k)) return; seen.add(k);
    if (st[stage].length >= cap) { more[stage]++; return; } st[stage].push(e); };
  const lineText = (path, line) => ((graph.sources.get(path) || '').split(/\r?\n/)[line - 1] || '').trim();

  // ---- its own methods: which change it (write a field), which end it, which only read
  const own = t.methods.filter(m => !m.external);
  const writes = new Map();   // method id -> fields it writes, read from the class's own code (no project-wide search)
  const src = (graph.sources.get(t.file.path) || '').split(/\r?\n/), names = [...t.fields.keys()].slice(0, 60).filter(n => /^[\w$]+$/.test(n));
  const implicitThis = /^(java|kotlin|cpp)$/.test(lang);
  if (names.length) { const alt = names.join('|');
    const reSelf = new RegExp(`\\b(?:this|self)\\s*\\.\\s*(${alt})\\s*(?:=(?!=)|\\+=|-=|\\*=|\\/=|\\?\\?=|\\|\\|=|&&=|\\+\\+|--)`, 'g');
    const reBare = new RegExp(`(?<![\\w$.]\\s*)(?<![\\w$]\\s)\\b(${alt})\\s*(?:=(?!=)|\\+=|-=|\\*=|\\/=|\\+\\+|--)`, 'g');
    for (const m of own) { if (!m.fn || m.file !== t.file.path) continue; const set = new Set();
      const locals = new Set([...(m.params || []).map(p => p.n), ...Object.keys(m.fn.locals || {})]);
      for (let i = m.fn.line - 1; i < (m.fn.endLine || m.fn.line) && i < src.length; i++) { const L = src[i].replace(/\/\/.*$/, '');
        for (const x of L.matchAll(reSelf)) set.add(x[1]);
        if (implicitThis) for (const x of L.matchAll(reBare)) if (!locals.has(x[1])) set.add(x[1]); }
      if (set.size) writes.set(m.id, set); } }
  const kindOf = m => m.ctor ? 'ctor' : END_RE.test(m.name) && !(m.params || []).length && !m.isStatic ? 'end' : writes.has(m.id) ? 'change' : 'read';
  const ownKinds = own.map(m => ({ id: m.id, name: m.name, kind: kindOf(m), fields: writes.has(m.id) ? [...writes.get(m.id)] : [], isStatic: !!m.isStatic }));

  // ---- created: `new X(...)`, X(...) in Kotlin / Python / C++, <X/> for a component, calls of its constructor
  const bornIn = new Set();
  for (const h of U.hits) { if (h.sure === 'mention') continue;
    const viaCtor = h.kind === 'call' && /the constructor/.test(h.note || '');
    if (h.kind === 'new' || viaCtor || h.kind === 'render') {
      const tryRes = /\btry\s*\(/.test(h.text) && lang === 'java', withRes = /^\s*(async\s+)?with\b/.test(h.text) && lang === 'python';
      add('born', { how: h.kind === 'render' ? 'render' : 'new', where: h.where, path: h.path, line: h.line, text: h.text.trim() });
      if (h.where && h.where.k === 'm') bornIn.add(h.where.id);
      if (tryRes || withRes) add('ended', { how: 'auto', where: h.where, path: h.path, line: h.line, text: h.text.trim(), note: tryRes ? 'closed by try-with-resources at the end of the block' : 'closed when the with block ends' });
    } }

  // ---- methods anywhere that take one or give one back
  const takers = [], givers = [], factories = new Set(), IX = sigIndex(graph);
  for (const id of IX.takes.get(fqn) || []) { const m = graph.methods.get(id); if (!mine(m)) takers.push({ m, inf: methodInfo(graph, id) }); }
  for (const id of IX.gives.get(fqn) || []) givers.push({ m: graph.methods.get(id), inf: methodInfo(graph, id) });
  // a method that returns one it made is a factory: its callers create one through it
  for (const { m, inf } of givers) {
    const made = bornIn.has(m.id), loads = !made && LOAD_RE.test(m.name) && !mine(m); if (made) factories.add(m.id);
    for (const c of inf.callers) { if (mine(graph.methods.get(c.id)) && !made) continue;
      if (made) add('born', { how: 'factory', where: ref(c.id), path: c.file, line: c.atLine, via: m.name, viaId: m.id, text: lineText(c.file, c.atLine) });
      else if (loads) add('born', { how: 'loaded', where: ref(c.id), path: c.file, line: c.atLine, via: m.name, viaId: m.id, text: lineText(c.file, c.atLine) });
      else add('passed', { how: 'out', where: ref(c.id), path: c.file, line: c.atLine, via: m.name, viaId: m.id, text: lineText(c.file, c.atLine) }); } }
  // one that takes it and deletes it ends it; the rest pass it along
  for (const { m, inf } of takers) {
    if (DEL_RE.test(m.name) && /^[a-z_]/.test(m.name)) { for (const c of inf.callers) add('ended', { how: 'deleted', where: ref(c.id), path: c.file, line: c.atLine, via: m.name, viaId: m.id, text: lineText(c.file, c.atLine) });
      if (!inf.callers.length) add('ended', { how: 'deleted', where: ref(m.id), path: m.file, line: m.fn.line, via: m.name, viaId: m.id, text: lineText(m.file, m.fn.line) }); }
    else add('passed', { how: 'in', where: ref(m.id), path: m.file, line: m.fn.line, text: lineText(m.file, m.fn.line) }); }

  // ---- calls to its own methods from outside: change, read or end it
  for (const o of ownKinds) { if (o.kind === 'ctor' || factories.has(o.id)) continue;
    const inf = methodInfo(graph, o.id); if (!inf) continue;
    for (const c of inf.callers) { if (mine(graph.methods.get(c.id))) continue;
      const e = { where: ref(c.id), path: c.file, line: c.atLine, via: o.name, viaId: o.id, fields: o.fields, text: lineText(c.file, c.atLine), isStatic: o.isStatic };
      if (o.kind === 'end') add('ended', { ...e, how: 'end' }); else if (o.kind === 'change') add('changed', e); else add('read', e); } }

  // ---- kept: fields of other classes holding one (or many)
  for (const h of ti.heldBy) { const o = graph.types.get(h.id), f = o && o.fields.get ? o.fields.get(h.field) : null;
    const txt = f ? lineText(o.file.path, f.line) : '';
    add('kept', { where: { k: 't', id: h.id, name: h.name }, field: h.field, many: MANY_RE.test(txt.replace(new RegExp('\\b' + t.name + '\\b', 'g'), '')), path: o && o.file ? o.file.path : null, line: f ? f.line : null, text: txt }); }

  // ---- the states of a status field: an enum of the project, the values it is set to and where
  const states = [];
  for (const f of t.fields.values()) {
    const fi = ti.fields.find(x => x.n === f.n), E = fi && fi.ids.map(id => graph.types.get(id)).find(x => x && x.kind === 'enum');
    if (!E) continue; const consts = (E.decl && E.decl.constants) || E.constants || []; if (!consts.length || consts.length > 30) continue;
    const cap = f.n[0].toUpperCase() + f.n.slice(1);
    const re = new RegExp(`(?:\\b${f.n}\\s*=(?!=)|\\bset${cap}\\s*\\()\\s*(?:[\\w$.]*\\b${E.name}\\s*\\.\\s*)?(${consts.join('|')})\\b`);
    const by = new Map(consts.map(c => [c, []])); let initial = null;
    const fileOf = new Map(); for (const m of graph.methods.values()) if (!m.external && m.fn) { if (!fileOf.has(m.file)) fileOf.set(m.file, []); fileOf.get(m.file).push(m); }
    const at = (path, line) => { let best = null; for (const m of fileOf.get(path) || []) { const a = m.fn.line, b = m.fn.endLine || a; if (a <= line && line <= b && (!best || b - a < (best.fn.endLine || best.fn.line) - best.fn.line)) best = m; } return best; };
    for (const [path, text] of graph.sources) { if (text.indexOf(E.name) < 0 && !consts.some(c => text.includes(c))) continue;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) { const mt = lines[i].match(re); if (!mt) continue;
        const m = at(path, i + 1);
        if (!m && path === t.file.path && f.line === i + 1) { initial = mt[1]; continue; }
        if (!m) continue;
        if (m.ctor && mine(m)) { initial = initial || mt[1]; }
        const l = by.get(mt[1]); if (l.length < 12 && !l.some(x => x.id === m.id)) l.push({ id: m.id, name: m.display, short: m.name, path, line: i + 1, own: mine(m) }); } }
    states.push({ field: f.n, enumId: E.fqn, enumName: E.name, initial, list: consts.map(c => ({ name: c, setBy: by.get(c) })) });
    if (states.length >= 2) break; }

  // ---- who makes it when nobody in the code does
  const ann = (t.annotations || []).map(a => String(a.name || a).replace(/^@/, '').split('(')[0].split('.').pop());
  const framework = ann.some(a => BEAN_RE.test(a)) ? 'bean' : ann.some(a => ENTITY_RE.test(a)) ? 'entity' : null;
  const dtor = own.find(m => /^~/.test(m.name) || m.name === '__del__' || m.name === 'finalize');
  const isComp = t.kind === 'component';
  return { fqn, name: t.name, kind: t.kind, lang, role: roleOf(graph, fqn), framework, destructor: dtor ? dtor.id : null,
    stages: st, more, own: ownKinds, states, gc: !st.ended.length && /^(java|kotlin|python|ts|tsx|js|jsx)$/.test(lang) && !isComp };
}

// ---- a React component's life: where it is mounted and under which conditions, its state and what sets it,
// what makes it render again, its effects, and what unmounts it (with the cleanups that run then)
const SUB_RE = /^use(Query|InfiniteQuery|SuspenseQuery|Queries|Mutation|Selector|Store|Context|SyncExternalStore|Atom|AtomValue|RecoilState|RecoilValue|Observable|Subscription|Swr|SWR|Params|SearchParams|Location|Navigate|Form|FormContext|Watch|Media|Theme)$|^use[A-Z]/;
export function componentLifecycle(graph, id) {
  const m = graph.methods.get(id); if (!m || !m.fn) return null;
  const fn = m.fn, name = m.name, src = (graph.sources.get(m.file) || '').split(/\r?\n/);
  const inf = methodInfo(graph, id); if (!inf) return null;
  const lineText = (path, line) => ((graph.sources.get(path) || '').split(/\r?\n/)[line - 1] || '').trim();
  // ---- mounted: every place a parent's JSX has <Name ...>, with the conditions on the way there
  const mounts = [], seenLine = new Set();
  const parents = [...new Set(inf.callers.map(c => c.id))].map(pid => graph.methods.get(pid)).filter(p => p && p.fn && p.fn.jsx);
  for (const p of parents) {
    const found = [];
    const neg = t => /^!(?!!)/.test(t) && !/[|&?]/.test(t) ? t.slice(1).replace(/^\((.*)\)$/, '$1') : null;   // !x -> x
    const IF = t => neg(t) != null ? { k: 'not', t: neg(t) } : { k: 'if', t }, NOT = t => neg(t) != null ? { k: 'if', t: neg(t) } : { k: 'not', t };
    const walk = (nodes, conds, depth) => { if (depth > 40 || found.length > 12) return; let gate = conds;
      for (const n of nodes || []) {
        if (n.k === 'el') { const here = n.tag === name || n.tag.endsWith('.' + name);
          if (here) found.push({ line: n.line, conds: gate, props: n.props, key: (n.props.find(x => /^key=/.test(x)) || '').replace(/^key=/, '') || null });
          for (const sl of n.slots || []) walk(sl.then, [...gate, { k: 'slot', t: `${sl.n} of <${n.tag}>` }], depth + 1);
          walk(n.kids, n.comp && !here ? [...gate, { k: 'in', t: `<${n.tag}>` }] : gate, depth + 1); }
        else if (n.k === 'if') { walk(n.then, [...gate, IF(n.c)], depth + 1); if (n.else) walk(n.else, [...gate, NOT(n.c)], depth + 1);
          if (n.ret) gate = [...gate, { ...NOT(n.c), early: true }]; }   // returned early above: everything below needs the opposite
        else if (n.k === 'or') walk(n.then, [...gate, NOT(n.c)], depth + 1);
        else if (n.k === 'each') walk(n.then, [...gate, { k: 'each', t: `${n.as || 'item'} in ${n.of}` }], depth + 1);
        else if (n.k === 'switch') for (const c of n.cases) walk(c.then, [...gate, { k: 'case', t: c.c === 'default' ? `${n.of} is none of the cases` : `${n.of} is ${c.c}` }], depth + 1);
      } };
    walk(p.fn.jsx, [], 0);
    for (const f of found) { seenLine.add(p.file + ':' + f.line); mounts.push({ parent: { id: p.id, name: p.display }, path: p.file, line: f.line, conds: f.conds, props: f.props, key: f.key, text: lineText(p.file, f.line) }); }
  }
  // the rest: routes (element: <X/>, Component: X), lazy imports, renders outside a component's returned JSX
  const refs = [], U = usages(graph, 'm:' + id);
  for (const h of (U && U.hits) || []) { if (h.sure === 'mention' || h.kind === 'import' || seenLine.has(h.path + ':' + h.line)) continue;
    if (h.where && h.where.k === 'm' && graph.methods.get(h.where.id) === m) continue;
    if (/^\s*export\s*(\{|default\s+[\w$]+\s*;?\s*$)/.test(h.text) || /^\s*(export\s+)?(type|interface)\b/.test(h.text) || /\)\s*:\s*[\w$.<>]+\s*;?\s*$/.test(h.text)) continue;   // re-exports and type positions are not mounts
    const route = /\b(path|element|Component|component|lazy|route|children)\b\s*[:=(]/.test(h.text) || /\blazy\s*\(/.test(h.text);
    const asValue = new RegExp(`(?:[:=(,\\[]\\s*|\\{\\s*)${name}\\s*(?:[,)}\\]]|$)`).test(h.text);
    if (h.kind === 'render' || (route && (h.kind === 'render' || asValue)) || (h.kind === 'reference' && asValue)) { seenLine.add(h.path + ':' + h.line);
      refs.push({ how: route ? 'route' : h.kind === 'render' ? 'render' : 'passed', where: h.where, path: h.path, line: h.line, text: h.text.trim() }); }
    if (refs.length > 40) break; }
  // ---- state, and every place in the component that sets it (with the handler or effect it sits in)
  const hooks = fn.hooks || [], from = fn.line, to = fn.endLine || fn.line;
  const ctxAt = ln => { for (let i = ln; i >= Math.max(from, ln - 12); i--) { const L = src[i - 1] || '';
      let x = L.match(/\b(on[A-Z][\w$]*)\s*=\s*\{/); if (x) return x[1];
      x = L.match(/\buse(Layout)?Effect\s*\(/); if (x) return 'an effect';
      x = L.match(/\b(?:const|let|function)\s+([\w$]+)\s*(?:=\s*(?:useCallback\s*\(\s*)?(?:async\s*)?(?:\(|[\w$]+\s*=>|function)|\()/); if (x && i < ln + 1 && x[1] !== name) return x[1] + '()'; }
    return 'while rendering'; };
  const state = [];
  for (const h of hooks) { if (!/^use(State|Reducer)$/.test(h.n) || !h.vars || !h.vars.length) continue;
    const [v, setter] = h.vars, sets = [], passed = [];
    if (setter) { const re = new RegExp(`\\b${setter.replace(/\$/g, '\\$')}\\b`);
      for (let ln = from; ln <= to; ln++) { if (ln >= h.line && ln <= (h.endLine || h.line)) continue; const L = src[ln - 1] || ''; if (!re.test(L)) continue;
        if (new RegExp(`\\b${setter.replace(/\$/g, '\\$')}\\s*\\(`).test(L)) { if (sets.length < 20) sets.push({ line: ln, by: ctxAt(ln), text: L.trim() }); }
        else if (passed.length < 10) passed.push({ line: ln, text: L.trim(), to: (L.match(/([\w$]+)\s*=\s*\{\s*[\w$.]*$/) || L.match(/([\w$]+)=\{/) || [])[1] || null }); } }
    state.push({ hook: h.n, state: v, setter: setter || null, init: h.init || null, line: h.line, sets, passed }); }
  const subs = hooks.filter(h => !/^use(State|Reducer|Effect|LayoutEffect|InsertionEffect|Ref|Memo|Callback|Id|Transition|DeferredValue|ImperativeHandle|DebugValue)$/.test(h.n) && SUB_RE.test(h.n))
    .map(h => ({ n: h.n, line: h.line, vars: h.vars || [], t: h.t }));
  const refsH = hooks.filter(h => h.n === 'useRef').map(h => ({ n: (h.vars || [])[0] || 'ref', line: h.line, init: h.init }));
  const effects = hooks.filter(h => /^use(Layout|Insertion)?Effect$/.test(h.n)).map(h => {
    const d = h.deps == null ? null : h.deps.trim();
    const when = d == null ? 'after every render' : /^\[\s*\]$/.test(d) ? 'once, after it mounts' : `after it mounts and whenever ${d.replace(/^\[|\]$/g, '').trim()} change${/,/.test(d) ? '' : 's'}`;
    return { n: h.n, line: h.line, endLine: h.endLine, deps: d, when, cleanup: !!h.cleanup, what: h.what || '' }; });
  // ---- unmounted: the opposite of each mount's conditions, the parent going away, a new key
  const ends = [];
  for (const mt of mounts) { const c = mt.conds.filter(x => x.k !== 'in' && x.k !== 'slot');
    const why = c.map(x => x.k === 'if' ? `${x.t} becomes false` : x.k === 'not' ? `${x.t} becomes true` : x.k === 'each' ? `its item leaves ${x.t.split(' in ').pop()}` : x.k === 'case' ? `${x.t.replace(' is ', ' is no longer ')}` : x.t);
    ends.push({ parent: mt.parent, path: mt.path, line: mt.line, why: why.length ? why : [], key: mt.key }); }
  return { id, name, file: m.file, line: fn.line, props: inf.params.map(p => ({ n: p.n, text: p.text, ids: p.ids })), mounts, refs, state, subs, refs2: refsH, effects, ends,
    cleanups: effects.filter(e => e.cleanup) };
}
