import { typeChange } from './diff.js';

// A UML class diagram of the project: its classes with their fields and operations, and how they relate:
// inheritance (extends), realization (implements), what their fields hold (association, or composition when a C++ class
// holds the other by value or in a unique_ptr), and, if asked, what they use (dependency: calls, parameters, results).

// containers: the field holds many of what is inside; owners: the field owns what is inside
const MANY = /^(List|MutableList|ArrayList|LinkedList|Set|MutableSet|HashSet|TreeSet|SortedSet|Collection|Iterable|Sequence|Stream|Array|Map|MutableMap|HashMap|LinkedHashMap|TreeMap|SortedMap|Deque|ArrayDeque|Queue|Flux|Page|Slice|vector|deque|list|forward_list|set|multiset|unordered_set|unordered_multiset|map|multimap|unordered_map|unordered_multimap|array|span|QList|QVector|QMap|QHash|QSet|dict|Dict|tuple|Tuple|Record|ReadonlyArray|Iterator|Generator)$/;
const OWNS = /^(unique_ptr|optional|Optional)$/;
const sid = id => String(id || '').replace(/^(ext|prim|tvar):/, '').split('.').pop();
const VIS = { public: '+', private: '-', protected: '#', internal: '~', package: '~' };

// a declared type as text: List<Order>, std::vector<Unit>
function typeText(r, cpp) {
  if (!r || !r.n) return '';
  const n = cpp ? String(r.n).replace(/\./g, '::') : String(r.n);
  if (r.array && r.args && r.args.length === 1) return typeText(r.args[0], cpp) + '[]';
  return n + (r.args && r.args.length ? '<' + r.args.map(x => typeText(x, cpp)).join(', ') + '>' : '');
}

// the visibility of a member: what the parser recorded (C++), else the words on its line (Java, Kotlin, TypeScript),
// else the Python convention (_name is private)
function visOf(graph, file, member, lang) {
  if (member.access) return VIS[member.access] || '';
  const L = file && graph.sources && graph.sources.get(file);
  if (L != null && member.line) { const line = (graph._umlLines || (graph._umlLines = new Map()));
    if (!line.has(file)) line.set(file, L.split(/\r?\n/));
    const s = line.get(file)[member.line - 1] || '', w = /\b(public|private|protected|internal)\b/.exec(s);
    if (w) return VIS[w[1]];
    if (/^\s*#\w/.test(s) && lang === 'ts') return '-'; }
  if (lang === 'py') return /^__?\w/.test(member.n || member.name || '') && !/^__\w+__$/.test(member.n || member.name || '') ? '-' : '+';
  return '';
}
const langOfPath = p => /\.py$/.test(p) ? 'py' : /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/.test(p) ? 'cpp' : /\.[mc]?[jt]sx?$/.test(p) ? 'ts' : /\.kts?$/.test(p) ? 'kt' : 'java';

// opts:
//   keep(type) -> bool   which classes may be drawn (scope filters, tests)
//   dir                   only classes in this folder ('' for all)
//   around                a class's fqn: it and the classes `depth` relations away from it
//   members               'all' | 'public' | 'none' (names of the classes only)
//   uses                  also dependencies (calls, parameters, results), where no stronger relation exists
//   max                   the most classes drawn; beyond it the best connected ones are kept and `cut` says how many were left out
//   changes               a review's changes: classes and members marked new / changed
// -> { classes: [{ key, name, stereo, abstract, attrs: [text], ops: [text], file, line, diff, role }],
//      relations: [{ a, b, kind: 'inherit' | 'realize' | 'assoc' | 'comp' | 'depend', label, many }], total, cut }
export function umlModel(graph, { keep = null, dir = '', around = null, depth = 1, members = 'all', uses = false, max = 80, changes = null } = {}) {
  const cand = new Map();
  for (const t of graph.types.values()) {
    if (t.facade || !t.file || (keep && !keep(t))) continue;
    if (dir && !(t.file.path === dir || t.file.path.startsWith(dir.replace(/\/?$/, '/')))) continue;
    cand.set(t.fqn, t); }
  if (around && graph.types.has(around) && !cand.has(around)) cand.set(around, graph.types.get(around));

  // relations between the candidates, one per pair and kind
  const rel = new Map(), add = (a, b, kind, label, many) => { if (a === b || !cand.has(a) || !cand.has(b)) return;
    const k = a + '>' + b + '>' + kind; if (!rel.has(k)) rel.set(k, { a, b, kind, names: [], many: false }); const r = rel.get(k);
    if (label && !r.names.includes(label)) r.names.push(label); r.many = r.many || !!many; };
  for (const t of cand.values()) {
    for (const s of t.supers || []) { const p = graph.types.get(s.id); if (!p) continue;
      add(t.fqn, p.fqn, p.kind === 'interface' && t.kind !== 'interface' ? 'realize' : 'inherit'); }
    const cpp = langOfPath(t.file.path) === 'cpp';
    for (const f of t.fields.values()) {
      if (!f.t || f.t.k !== 'type' || !f.t.t) continue;
      const r = graph.resolveRef(f.t.t, t); if (!r) continue;
      let byPtr = false; if (cpp) { const src = graph.sources && graph.sources.get(t.file.path); const line = src ? (src.split(/\r?\n/)[f.line - 1] || '') : '';
        byPtr = new RegExp('[*&]\\s*' + f.n + '\\b').test(line) || /\b(shared_ptr|weak_ptr)\b/.test(line); }
      const walk = (x, many, owned, top) => { if (!x) return;
        if (graph.types.has(x.id)) add(t.fqn, x.id, cpp && !byPtr && (top || owned) && graph.types.get(x.id).kind !== 'enum' ? 'comp' : 'assoc', f.n, many);
        const s = sid(x.id); for (const a of x.args || []) walk(a, many || MANY.test(s), owned || OWNS.test(s) || (cpp && !byPtr && MANY.test(s)), false); };
      walk(r, false, false, true); } }
  if (uses) {
    const strong = new Set([...rel.values()].map(r => r.a + '>' + r.b));
    const dep = (a, b) => { if (a !== b && !strong.has(a + '>' + b) && !strong.has(b + '>' + a)) add(a, b, 'depend'); };
    const all = (r, acc = []) => { if (!r) return acc; if (graph.types.has(r.id)) acc.push(r.id); for (const x of r.args || []) all(x, acc); return acc; };
    for (const t of cand.values()) for (const m of t.methods) { if (m.external || !m.fn) continue;
      for (const e of graph.edges.get(m.id) || []) for (const id of e.targets || []) { const tm = graph.methods.get(id); if (tm && !tm.external && tm.owner) dep(t.fqn, tm.owner.fqn); }
      for (const p of m.params || []) if (p.t && p.t.n) for (const id of all(graph.resolveRef(p.t, t, m.fn))) dep(t.fqn, id);
      if (m.fn.ret && !m.fn.ret.k && m.fn.ret.n) for (const id of all(graph.resolveRef(m.fn.ret, t, m.fn))) dep(t.fqn, id); } }
  let R = [...rel.values()];

  // which classes: around one class (its neighbours, `depth` steps), else all the candidates
  let keys = [...cand.keys()];
  if (around && cand.has(around)) { const near = new Map([[around, 0]]), q = [around];
    while (q.length) { const k = q.shift(), d = near.get(k); if (d >= depth) continue;
      for (const r of R) { const o = r.a === k ? r.b : r.b === k ? r.a : null; if (o && !near.has(o)) { near.set(o, d + 1); q.push(o); } } }
    // the whole line of what it extends stays: a class without its parents reads wrong
    for (const k of [...near.keys()]) { let c = graph.types.get(k), guard = 0;
      while (c && guard++ < 20) { const s = (c.supers || []).map(x => graph.types.get(x.id)).find(Boolean); if (!s || near.has(s.fqn) || !cand.has(s.fqn)) break; near.set(s.fqn, 99); c = s; } }
    keys = [...near.keys()]; }
  const total = keys.length; let cut = 0;
  if (keys.length > max) { const deg = new Map(keys.map(k => [k, 0])), set = new Set(keys);
    for (const r of R) if (set.has(r.a) && set.has(r.b)) { deg.set(r.a, deg.get(r.a) + (r.kind === 'depend' ? 1 : 3)); deg.set(r.b, deg.get(r.b) + (r.kind === 'depend' ? 1 : 3)); }
    keys = keys.sort((x, y) => (y === around) - (x === around) || deg.get(y) - deg.get(x)).slice(0, max); cut = total - keys.length; }
  const inSet = new Set(keys); R = R.filter(r => inSet.has(r.a) && inSet.has(r.b));

  // the boxes
  const typeDiff = fqn => typeChange(changes, graph, fqn);
  const names = new Map(); for (const k of keys) { const n = graph.types.get(k).name; names.set(n, (names.get(n) || 0) + 1); }
  const classes = keys.map(k => { const t = graph.types.get(k), lang = langOfPath(t.file.path), path = t.file.path;
    const stereo = t.kind === 'interface' ? 'interface' : t.kind === 'enum' ? 'enumeration' : t.kind === 'record' ? 'record' : t.decl && t.decl.data ? 'data class'
      : (t.annotations || []).some(a => /^(Entity|Document|Table)$/.test(a)) ? 'entity' : t.kind === 'struct' ? 'struct' : '';
    let name = t.name; if (names.get(t.name) > 1) { const parts = k.split('.'); name += ` (${parts[parts.length - 2] || path.split('/').slice(-2, -1)[0] || 'default'})`; }
    const attrs = [], ops = [], fc = changes && changes.fields && changes.fields.get(k);
    const show = v => members === 'all' || (members === 'public' && (v === '+' || v === ''));
    if (members !== 'none') {
      for (const c of (t.decl && t.decl.constants) || []) attrs.push(String(c));
      for (const f of t.fields.values()) { const v = visOf(graph, path, f, lang); if (!show(v)) continue;
        const ty = f.t && f.t.k === 'type' ? typeText(f.t.t, lang === 'cpp') : '';
        attrs.push(`${v ? v + ' ' : ''}${f.n}${ty ? ': ' + ty : ''}${f.isStatic ? ' {static}' : ''}${fc && fc.get(f.n) ? (fc.get(f.n) === 'added' ? '  + NEW' : '  ~ CHANGED') : ''}`); }
      const seen = new Set();
      for (const m of t.methods) { if (m.external || !m.fn) continue; const fn = m.fn, v = visOf(graph, m.file || path, { access: fn.access, line: fn.declLine && fn.declFile ? null : fn.line, n: fn.name }, lang);
        if (!show(v) || (lang === 'py' && /^__\w+__$/.test(fn.name) && fn.name !== '__init__')) continue;
        const ctor = fn.ctor || fn.name === '<init>' || fn.name === 'constructor' || fn.name === t.simple, nm = ctor ? t.simple : fn.name;
        const ps = (fn.params || []).filter(p => !(lang === 'py' && (p.n === 'self' || p.n === 'cls'))).map(p => p.t && p.t.n ? `${p.n}: ${typeText(p.t, lang === 'cpp')}` : p.n);
        let sig = `${nm}(${ps.join(', ')})`; if (sig.length > 56) sig = `${nm}(${ps.length ? '…' : ''})`;
        const ret = ctor ? '' : typeText(fn.ret, lang === 'cpp'), key = fn.name + '|' + ps.length; if (seen.has(key + sig)) continue; seen.add(key + sig);
        const md = changes && changes.methods && changes.methods.get ? changes.methods.get(m.id) : null;
        ops.push(`${v ? v + ' ' : ''}${sig}${ret && ret !== 'void' ? ': ' + ret : ''}${fn.isStatic ? ' {static}' : ''}${fn.abstract && t.kind !== 'interface' ? ' {abstract}' : ''}${md ? (md === 'added' ? '  + NEW' : '  ~ CHANGED') : ''}`); } }
    return { key: k, name, stereo, abstract: !!t.abstract && t.kind !== 'interface', attrs, ops, file: path, line: t.line, diff: typeDiff(k), kind: t.kind }; });
  const relations = R.map(r => ({ a: r.a, b: r.b, kind: r.kind, label: r.names.join(', '), many: r.many }));
  return { classes, relations, total, cut };
}

// the model as PlantUML and Mermaid text, for other tools. Relation kinds: inherit, realize (a extends / implements b),
// comp, aggr (a owns / holds b), assoc, depend (a has / uses b), link (no direction); mult: how many b (or many: '*')
const ARROW = { inherit: ['<|--', 'b'], realize: ['<|..', 'b'], comp: ['*--', 'a'], aggr: ['o--', 'a'], assoc: ['-->', 'a'], depend: ['..>', 'a'], link: ['--', 'a'] };
function relLine(r, al, clean) {
  const [ar, first] = ARROW[r.kind] || ARROW.link, m = r.kind === 'inherit' || r.kind === 'realize' ? '' : r.mult || (r.many ? '*' : '');
  const lab = r.label ? ' : ' + clean(r.label) : '';
  if (first === 'b') return `${al.get(r.b)} ${ar} ${al.get(r.a)}${lab}`;
  return `${al.get(r.a)} ${ar}${m ? ` "${m.replace(/"/g, "'")}"` : ''} ${al.get(r.b)}${lab}`;
}
export function umlPlantUML(M, title) {
  const al = new Map(M.classes.map((c, i) => [c.key, 'C' + (i + 1)])), L = ['@startuml', 'hide empty members'];
  if (title) L.push('title ' + title);
  for (const c of M.classes) { const kw = c.stereo === 'interface' ? 'interface' : c.stereo === 'enumeration' ? 'enum' : c.abstract ? 'abstract class' : 'class';
    L.push(`${kw} "${c.name.replace(/"/g, "'")}" as ${al.get(c.key)}${c.stereo && !/^(interface|enumeration)$/.test(c.stereo) ? ` <<${c.stereo}>>` : ''} {`, ...c.attrs.map(a => '  ' + a), ...(c.ops.length ? ['  --', ...c.ops.map(o => '  ' + o)] : []), '}'); }
  for (const r of M.relations) if (al.has(r.a) && al.has(r.b)) L.push(relLine(r, al, s => s));
  L.push('@enduml'); return L.join('\n') + '\n';
}
export function umlMermaid(M) {
  const al = new Map(M.classes.map((c, i) => [c.key, 'C' + (i + 1)])), L = ['classDiagram'], clean = s => String(s).replace(/[<>]/g, '~').replace(/[{}"]/g, '');
  for (const c of M.classes) { L.push(`  class ${al.get(c.key)}["${c.name.replace(/"/g, "'")}"] {`);
    if (c.stereo) L.push(`    <<${c.stereo}>>`);
    for (const a of c.attrs) L.push('    ' + clean(a)); for (const o of c.ops) L.push('    ' + clean(o)); L.push('  }'); }
  for (const r of M.relations) if (al.has(r.a) && al.has(r.b)) L.push('  ' + relLine(r, al, clean));
  return L.join('\n') + '\n';
}
