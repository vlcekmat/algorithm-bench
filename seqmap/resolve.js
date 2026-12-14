// Resolver: file models from the Java, Kotlin, Python and C++ frontends -> call graph.
// Knows class-based OO semantics shared by these languages (packages, imports, nested types, inheritance,
// overloads, virtual dispatch). Nothing in here looks at syntax trees.
//
// Graph:  { methods: Map<id, Method>, types: Map<fqn, Type>, edges: Map<id, Edge[]>, stats }
//   Method { id, owner: Type, name, params, line, file, abstract, external, inheritedFrom, ret, display }
//   Edge   { from, line, label, ctx, declared, targets: [{ id, obj }], dispatch, noImpl, viaThis }
//          obj = fqn of the object the call runs on (the sequence-diagram participant)

const PRIM = { int: 'int', Int: 'int', Integer: 'int', long: 'long', Long: 'long', short: 'short', Short: 'short', byte: 'byte', Byte: 'byte',
  double: 'double', Double: 'double', float: 'float', Float: 'float', boolean: 'boolean', Boolean: 'boolean', char: 'char', Char: 'char', Character: 'char',
  void: 'void', Unit: 'void', String: 'String', Object: 'Object', Any: 'Object' };
const NUM = new Set(['int', 'long', 'short', 'byte', 'double', 'float']);
const COLLECTIONS = new Set(['List', 'MutableList', 'ArrayList', 'LinkedList', 'Set', 'MutableSet', 'HashSet', 'TreeSet', 'LinkedHashSet', 'Collection', 'MutableCollection',
  'Iterable', 'Sequence', 'Stream', 'Flux', 'Mono', 'Optional', 'Array', 'Page', 'Slice', 'CompletableFuture', 'Future']);
const SPRING_REPOS = /^(Crud|PagingAndSorting|Jpa|Mongo|Reactive|ReactiveCrud|CoroutineCrud|ListCrud|ListPagingAndSorting|R2dbc|Elasticsearch|Neo4j|Cassandra|Jdbc)?Repository$/;
const DEPTH = 12;

const MODLANG = new Set(['python', 'ts', 'tsx']);
// C++: what std::optional, the smart pointers and std::atomic have themselves (the types around a value are unwrapped to it)
const CPP_WRAP_OWN = [[/^(value|has_value|value_or|emplace|and_then|or_else|transform)$/, 'optional'], [/^(get|release|reset|lock|expired|use_count|get_deleter|owner_before|swap)$/, 'smart_ptr'],
  [/^(load|store|exchange|compare_exchange_\w+|fetch_\w+|is_lock_free|wait|notify_one|notify_all)$/, 'atomic']];
export function buildGraph(files) {
  const types = new Map(), byPkg = new Map(), topFns = new Map();
  const stats = { files: files.length, types: 0, methods: 0, calls: 0, resolved: 0, unresolved: 0, external: 0, unresolvedSamples: [], unresolvedCalls: [] };

  // ---- 1. types ----
  function addType(d, fm, outer, fqnAs) {
    const pkg = d.pkg != null ? d.pkg : fm.pkg;   // C++: each type carries its namespace
    const fqn = fqnAs || (outer ? outer.fqn + '.' : pkg ? pkg + '.' : '') + d.name;
    const t = { fqn, name: outer ? outer.name + '.' + d.name : d.name, simple: d.name, kind: d.kind, abstract: !!d.abstract, file: fm, outer, decl: d,
      line: d.line, tparams: d.tparams || [], annotations: d.annotations || [], fields: new Map(), methods: [], supers: [], subs: [], nested: new Map() };
    types.set(fqn, t); if (outer) outer.nested.set(d.name, t);
    for (const n of d.nested || []) addType(n, fm, t);
    return t;
  }
  for (const fm of files) {
    for (const d of fm.types) addType(d, fm, null);
    // C++: free functions, one type per namespace (and per file outside any namespace), made by lang/cpp.js link()
    for (const d of fm.facades || []) addType(d, fm, null, d.fqn).facade = true;
    const py = MODLANG.has(fm.lang);   // Python, JavaScript / TypeScript: functions live on their module
    if ((fm.fns && fm.fns.length) || (py && fm.props && fm.props.length)) {
      // Kotlin: top-level functions sit on FileKt; Python: on the module itself (app.orders.create_order)
      const base = py ? (fm.pkg.split('.').pop() || 'main') : fm.path.split('/').pop().replace(/\.\w+$/, '') + 'Kt';
      addType({ name: base, kind: 'file', line: 1, fields: [], methods: fm.fns, nested: [], supers: [], props: fm.props || [], annotations: fm.annotations || [] }, fm, null, py ? fm.pkg : null).facade = true;
    }
    if (!byPkg.has(fm.pkg)) byPkg.set(fm.pkg, []);
    byPkg.get(fm.pkg).push(fm);
  }
  stats.types = types.size;

  // ---- 2. names -> types ----
  const tvarsOf = env => { const s = new Set(); for (let t = env.type; t; t = t.outer) for (const p of t.tparams) s.add(p); if (env.fn) for (const p of env.fn.tparams || []) s.add(p); return s; };
  function nestedIn(t, name, seen = new Set()) {
    for (let o = t; o; o = o.outer) {
      if (seen.has(o)) continue; seen.add(o);
      if (o.nested.has(name)) return o.nested.get(name);
      for (const s of o.supers) { const st = types.get(s.id); if (st) { const r = nestedIn(st, name, seen); if (r) return r; } }
    }
    return null;
  }
  function typeName(name, env) {
    if (!name) return null;
    name = name.replace(/\?$/, '').replace(/<.*$/, '').trim();
    // Int, Unit, String, Any...: Java / Kotlin names; elsewhere the project's own class of that name wins (a C++ class Unit is not void)
    const prim = PRIM[name], ownFirst = prim && /^[A-Z]/.test(name) && env && env.file && !/^(java|kotlin)$/.test(env.file.lang);
    if (prim && !ownFirst) return 'prim:' + prim;
    if (env && tvarsOf(env).has(name)) return 'tvar:' + name;
    if (env && env.file && env.file.lang === 'cpp') { const c = cppName(name, env); if (c) return c; }
    if (types.has(name)) return name;
    if (prim) return 'prim:' + prim;
    if (name.includes('.')) {
      const [head, ...rest] = name.split('.');
      const h = typeName(head, env);
      if (h && types.has(h)) { let t = types.get(h); for (const r of rest) { t = t && t.nested.get(r); } if (t) return t.fqn; }
      return 'ext:' + name.split('.').pop();
    }
    const fm = env && env.file;
    if (env && env.type) { const n = nestedIn(env.type, name); if (n) return n.fqn; }
    if (fm) {
      for (const im of fm.imports) if (!im.star && im.alias === name) { if (types.has(im.path)) return im.path; const q = typeName(im.path, null); return q && types.has(q) ? q : 'ext:' + name; }
      const same = (fm.pkg ? fm.pkg + '.' : '') + name; if (types.has(same)) return same;
      for (const im of fm.imports) if (im.star && types.has(im.path + '.' + name)) return im.path + '.' + name;
    }
    return 'ext:' + name;
  }
  // C++: a name as written -> a project type, looked up from the inner namespace outwards, then through using / using namespace
  const cppNs = new Set(['']);
  for (const t of types.values()) if (t.file && t.file.lang === 'cpp') { let p = t.facade ? t.decl.ns : t.outer ? '' : t.decl.pkg || ''; while (p) { cppNs.add(p); p = p.split('.').slice(0, -1).join('.'); } }
  const nsOf = env => { let t = env.type; while (t && t.outer) t = t.outer; return !t ? '' : t.facade ? t.decl.ns || '' : t.decl.pkg || ''; };
  const prefixes = ns => { const out = [], parts = ns ? ns.split('.') : []; for (let i = parts.length; i >= 0; i--) out.push(parts.slice(0, i).join('.')); return out; };
  const fq = (p, n) => p ? p + '.' + n : n;
  function cppFind(name, env, have) {
    const fm = env.file, [head, ...rest] = name.split('.');
    const al = fm.imports.find(i => i.alias === head && !i.star);
    const names = al ? [[al.path, ...rest].join('.'), name] : [name];
    for (const nm of names) {
      for (const p of prefixes(nsOf(env))) if (have(fq(p, nm))) return fq(p, nm);
      for (const im of fm.imports) if (im.star) for (const p of prefixes(im.ns || '')) if (have(fq(fq(p, im.path), nm))) return fq(fq(p, im.path), nm);
    }
    return null;
  }
  function cppName(name, env) {
    if (!name.includes('.') && env.type) { const n = nestedIn(env.type, name); if (n) return n.fqn; }
    const al = env.file.imports.find(i => i.alias === name && i.typedef);
    if (al) { const r = typeName(al.typedef.n, { ...env, file: { ...env.file, imports: env.file.imports.filter(i => i !== al) } }); if (r) return r; }
    return cppFind(name, env, id => types.has(id) && !types.get(id).facade);
  }
  const T = (id, args = []) => id ? { id, args } : null;
  function typeOfRef(ref, env) { if (!ref) return null; const id = typeName(ref.n, env); return T(id, (ref.args || []).map(a => typeOfRef(a, env))); }

  for (const t of types.values()) {
    const env = { type: t.outer, file: t.file };
    t.supers = (t.decl.supers || []).filter(Boolean).map(r => typeOfRef(r, { type: t, file: t.file }) || null).filter(Boolean);
    for (const s of t.supers) { const st = types.get(s.id); if (st) st.subs.push(t); }
    void env;
  }

  // ---- 3. members ----
  const methods = new Map();
  const sigOf = (name, params, env) => name + '(' + params.map(p => { const id = typeName(p.t && p.t.n, env) || '?'; return id.replace(/^(prim|ext|tvar):/, '').split('.').pop() + (p.vararg ? '...' : ''); }).join(',') + ')';
  for (const t of types.values()) {
    for (const f of t.decl.fields || []) t.fields.set(f.n, f);
    for (const f of t.decl.props || []) t.fields.set(f.n, f);
    for (const fn of t.decl.methods || []) {
      const env = { type: t, file: fn.srcFile || t.file, fn };
      const sig = sigOf(fn.name, fn.params, env);
      // fn.srcFile: C++ methods defined in another file than their class (OrderService.h / OrderService.cpp)
      const m = { id: t.fqn + '#' + sig, owner: t, name: fn.name, sig, fn, params: fn.params, line: fn.line, file: (fn.srcFile || t.file).path, src: fn.srcFile || t.file,
        cppVirtual: !!fn.cppVirtual, cpp: (fn.srcFile || t.file).lang === 'cpp',
        abstract: !!fn.abstract, isPrivate: !!fn.isPrivate, isStatic: !!fn.isStatic || t.facade || t.kind === 'object', ctor: !!fn.ctor,
        minArgs: fn.params.filter(p => !p.opt && !p.vararg).length, maxArgs: fn.params.some(p => p.vararg) ? Infinity : fn.params.length,
        display: t.name + '.' + fn.name, ptypes: fn.params.map(p => typeName(p.t && p.t.n, env) || '?') };
      if (methods.has(m.id)) continue;
      methods.set(m.id, m); t.methods.push(m);
      if (t.facade) { const k = t.decl.ns != null ? fq(t.decl.ns, fn.name) : (t.file.pkg ? t.file.pkg + '.' : '') + fn.name; if (!topFns.has(k)) topFns.set(k, []); topFns.get(k).push(m); }
    }
  }
  stats.methods = methods.size;
  // same name and parameter list; a type variable on either side matches anything (deleteById(K) vs deleteById(String))
  const sameSig = (a, b) => a.name === b.name && a.ptypes.length === b.ptypes.length &&
    a.ptypes.every((x, i) => x === b.ptypes[i] || x.startsWith('tvar:') || b.ptypes[i].startsWith('tvar:') || x.split(/[:.]/).pop() === b.ptypes[i].split(/[:.]/).pop());

  // ---- 4. expression types ----
  const supersOf = t => t.supers.map(s => types.get(s.id)).filter(Boolean);
  function hierarchy(t) { const out = [], seen = new Set(), q = [t]; while (q.length) { const x = q.shift(); if (!x || seen.has(x)) continue; seen.add(x); out.push(x); q.push(...supersOf(x)); } return out; }
  function isSub(a, b) { if (a === b) return true; const ta = types.get(a); if (!ta) return false; return hierarchy(ta).some(x => x.fqn === b); }
  function allSubs(t) { const out = [], seen = new Set(), q = [t]; while (q.length) { const x = q.shift(); if (seen.has(x)) continue; seen.add(x); out.push(x); q.push(...x.subs); } return out; }
  function findField(t, n) {
    for (let o = t; o; o = o.outer) for (const h of hierarchy(o)) if (h.fields.has(n)) return { f: h.fields.get(n), owner: h };
    return null;
  }
  // the first external supertype of t (or of its hierarchy), with its type arguments
  function extSuper(t) { for (const h of hierarchy(t)) for (const s of h.supers) if (s.id.startsWith('ext:')) return { s, from: h }; return null; }

  function evalT(e, env, d = 0) {
    if (!e || d > DEPTH) return null;
    switch (e.k) {
      case 'type': { const r = typeOfRef(e.t, env); if (r && e.static) r.static = true; return r; }
      case 'lit': return T('prim:' + (PRIM[e.t] || e.t));
      case 'this': return env.type ? T(env.type.fqn, env.type.tparams.map(p => T('tvar:' + p))) : null;
      case 'super': { const s = env.type && env.type.supers.find(x => types.get(x.id) && types.get(x.id).kind !== 'interface') || (env.type && env.type.supers[0]); return s || null; }
      case 'plus': { const a = evalT(e.a, env, d + 1), b = evalT(e.b, env, d + 1); if ((a && a.id === 'prim:String') || (b && b.id === 'prim:String')) return T('prim:String'); return a || b; }
      case 'elem': { const c = evalT(e.of, env, d + 1); return c && c.args && c.args.length ? c.args[c.args.length === 2 && /Map$/.test(c.id) ? 1 : 0] : null; }
      case 'nn': return evalT(e.of, env, d + 1);
      case 'name': {
        if (env.type) { const f = findField(env.type, e.n); if (f) return fieldT(f, d); }
        // Python: module.variable (an object made in another module)
        if (e.n.includes('.') && !types.has(e.n)) { const i = e.n.lastIndexOf('.'), mt = types.get(e.n.slice(0, i)); if (mt && mt.facade) { const f = findField(mt, e.n.slice(i + 1)); if (f) return fieldT(f, d); } }
        if (!e.own) {
          if (env.file) for (const p of topProps(env.file, e.n)) return evalT(p.t, { type: null, file: p.file }, d + 1);
          const tn = typeName(e.n, env); if (tn && (types.has(tn) || /^[A-Z]/.test(e.n.split('.').pop()))) { const r = T(tn); r.static = true; return r; }
        }
        return null; }
      case 'field': {
        const r = evalT(e.recv, env, d + 1); if (!r) return null;
        const t = types.get(r.id);
        if (t) {
          if (r.static && t.nested.has(e.n)) { const x = T(t.nested.get(e.n).fqn); x.static = true; return x; }
          const f = findField(t, e.n); if (f) return fieldT(f, d, r);
          // Kotlin property syntax for a Java-style getter: user.email -> getEmail()
          const g = lookup(t, 'get' + e.n[0].toUpperCase() + e.n.slice(1), 0, [], env, d + 1)[0]; if (g) return retT(g, r, [], env, d + 1);
        }
        return null; }
      case 'call': {
        const R = resolveCall(e, env, d + 1);
        if (R.ctor) return R.ctor;
        if (R.decls.length) return retT(R.decls[0], R.recvT, e.args, env, d + 1);
        if (R.extName) return extRet(R.recvT, e.n, e.args, env, d + 1);
        return null; }
      default: return null;
    }
  }
  function fieldT(found, d, recvT) {
    const r = evalT(found.f.t, { type: found.owner, file: found.owner.file }, d + 1);
    return subst(r, found.owner, recvT);
  }
  function subst(r, owner, recvT) {
    if (!r || !recvT || !recvT.args) return r;
    if (r.id.startsWith('tvar:')) { const i = owner.tparams.indexOf(r.id.slice(5)); if (i >= 0 && recvT.args[i]) return recvT.args[i]; }
    return r;
  }
  function topProps(fm, n) { const out = []; for (const f of byPkg.get(fm.pkg) || []) for (const p of f.props || []) if (p.n === n) out.push({ t: p.t, file: f }); return out; }

  function retT(m, recvT, args, env, d) {
    if (m.external) return extRet(recvT, m.name, args, env, d);
    const fn = m.fn, menv = { type: m.owner, file: m.src || m.owner.file, fn };
    let r = null;
    if (fn.ret && fn.ret.k) r = evalT(fn.ret, menv, d + 1);        // Kotlin expression body without a declared type
    else if (fn.ret) r = typeOfRef(fn.ret, menv);
    if (r && r.id === 'tvar:' + (fn.tparams || [])[0]) {          // <T> T foo(Class<T> c)
      const i = fn.params.findIndex(p => p.t && p.t.n === 'Class' && p.t.args[0] && p.t.args[0].n === fn.tparams[0]);
      if (i >= 0 && args[i]) { const a = evalT(args[i], env, d + 1); if (a && a.args && a.args[0]) return a.args[0]; }
    }
    return subst(r, m.owner, recvT);
  }

  // a few library calls whose return type matters for chains like repo.findById(id).orElseThrow().name
  function extRet(recvT, name, args, env, d) {
    if (!recvT) return null;
    const simple = recvT.id.split(/[:.]/).pop(), a0 = recvT.args && recvT.args[0];
    const t = types.get(recvT.id);
    if (t) {
      const es = extSuper(t);
      if (es && SPRING_REPOS.test(es.s.id.slice(4))) {
        const ent = es.s.args[0];
        if (/^(findById|findByIdOrNull)$/.test(name)) return name === 'findById' ? T('ext:Optional', [ent]) : ent;
        if (/^(save|saveAndFlush|getById|getReferenceById|getOne|insert)$/.test(name)) return ent;
        if (/^(findAll|saveAll|findAllById)$/.test(name)) return T('ext:List', [ent]);
        if (/^(count)$/.test(name)) return T('prim:long');
        if (/^(existsById)$/.test(name)) return T('prim:boolean');
      }
      return null;
    }
    if (COLLECTIONS.has(simple) && /^(get|orElse|orElseThrow|orElseGet|orElseNull|first|last|single|firstOrNull|lastOrNull|singleOrNull|find|findFirst|findAny|getOrNull|getOrElse|getValue|join|block|elementAt|random|min|max|minOrNull|maxOrNull)$/.test(name)) return a0 || null;
    if (/Map$/.test(simple) && /^(get|getValue|getOrDefault|getOrElse|getOrPut|remove)$/.test(name)) return recvT.args && recvT.args[1] || null;
    if (COLLECTIONS.has(simple) && /^(filter|sorted|distinct|toList|toMutableList|toSet|asSequence|asIterable|reversed|take|drop|filterNotNull|sortedBy|sortedWith|collect|stream|peek|limit|skip|onEach|subList|shuffled)$/.test(name)) return recvT;
    if (simple === 'ResponseEntity' && name === 'getBody') return a0 || null;
    if (/^(toString|name|lowercase|uppercase|trim|substring|format|repeat|replace|joinToString)$/.test(name)) return T('prim:String');
    if (/^(equals|isEmpty|isNotEmpty|isBlank|isNotBlank|contains|startsWith|endsWith|matches|isPresent|any|all|none|containsKey|exists|existsById)$/.test(name)) return T('prim:boolean');
    if (/^(size|length|hashCode|compareTo|indexOf|count)$/.test(name)) return T('prim:int');
    return null;
  }

  function compat(argT, pT) {
    if (!argT || !pT) return 0;
    const a = argT.id, p = pT.id;
    if (p.startsWith('tvar:') || p === 'prim:Object') return 1;
    if (a === p) return 3;
    if (a === 'prim:null') return 0;
    const known = x => x.startsWith('prim:') || x === 'ext:Class';
    if (NUM.has(a.slice(5)) && NUM.has(p.slice(5))) return 1;
    if (types.has(a) && types.has(p)) return isSub(a, p) ? 2 : -10;
    if (types.has(a) && p.startsWith('ext:')) { const es = hierarchy(types.get(a)).some(h => h.supers.some(s => s.id === p)); return es ? 2 : 0; }
    if (known(a) && known(p)) return -10;
    if ((known(a) && types.has(p)) || (types.has(a) && known(p))) return -10;
    return 0;
  }

  const arityOk = (m, argc) => argc < 0 || (argc >= m.minArgs && argc <= m.maxArgs);
  // methods called `name` reachable from type t (most-derived declaration of each signature), best overload first
  function lookup(t, name, argc, args, env, d = 0) {
    const picked = [];
    for (const h of hierarchy(t)) for (const m of h.methods) if (m.name === name && arityOk(m, argc) && !picked.some(p => sameSig(p, m))) picked.push(m);
    let found = picked;
    if (found.length > 1 && argc > 0 && d < DEPTH) {
      const argTs = args.map(a => evalT(a, env, d + 1));
      const scored = found.map(m => ({ m, s: argTs.reduce((s, at, i) => { const p = m.params[Math.min(i, m.params.length - 1)]; return s + compat(at, p && typeOfRef(p.t, { type: m.owner, file: m.src || m.owner.file, fn: m.fn })); }, 0) }));
      const best = Math.max(...scored.map(x => x.s));
      found = scored.filter(x => x.s === best).map(x => x.m);
    }
    return found;
  }

  function implicitOwner(env, name, argc) {
    for (let o = env.type; o; o = o.outer) if (hierarchy(o).some(h => h.methods.some(m => m.name === name && arityOk(m, argc)))) return o;
    return null;
  }

  // -> { recvT, decls: [Method], ctor, extName, viaThis, isSuper, objType }
  function resolveCall(e, env, d = 0) {
    const out = { recvT: null, decls: [], ctor: null, extName: null, viaThis: false, isSuper: false };
    if (e.recv && e.recv.qual && env.file && env.file.lang === 'cpp') {
      // ns::helper(...), Type::staticMethod(...), Base::method(...) (an explicit, non-virtual call)
      const tn = typeName(e.recv.n, env), t = types.get(tn);
      if (t && !t.facade) { out.recvT = T(t.fqn); out.decls = lookup(t, e.n, e.argc, e.args, env, d); out.isSuper = true; out.viaThis = !!env.type && isSub(env.type.fqn, t.fqn);
        if (!out.decls.length) out.extName = e.n; return out; }
      const ns = cppFind(e.recv.n, env, id => cppNs.has(id));
      if (ns != null) { const ok = (topFns.get(fq(ns, e.n)) || []).filter(m => arityOk(m, e.argc)); if (ok.length) { out.recvT = T(ok[0].owner.fqn); out.decls = ok; return out; } }
      out.recvT = T('ext:' + e.recv.n); out.extName = e.n; return out;
    }
    if (!e.recv || e.recv.k === 'this' || e.recv.k === 'super') {
      out.isSuper = !!e.recv && e.recv.k === 'super';
      let owner = env.type;
      if (out.isSuper) { const s = evalT(e.recv, env, d + 1); owner = s && types.get(s.id); if (!owner) { out.recvT = s; out.extName = e.n; return out; } }
      else if (!e.recv) owner = env.file && MODLANG.has(env.file.lang) ? null : implicitOwner(env, e.n, e.argc) || env.type;   // Python has no implicit self
      if (owner) {
        const found = lookup(owner, e.n, e.argc, e.args, env, d);
        if (found.length) { out.recvT = T(owner.fqn); out.decls = found; out.viaThis = true; return out; }
      }
      if (!e.recv) {
        // Java static import
        for (const im of env.file ? env.file.imports : []) if (im.isStatic && !im.star && im.alias === e.n) {
          const tn = typeName(im.path.split('.').slice(0, -1).join('.'), env), t = types.get(tn);
          if (t) { out.recvT = T(t.fqn); out.decls = lookup(t, e.n, e.argc, e.args, env, d); return out; }
          out.recvT = T(tn); out.extName = e.n; return out;
        }
        // Kotlin top-level function (same package or imported); C++ free function (this namespace, the outer ones, using namespace)
        const pk = env.file ? env.file.pkg : '', cands = [...(topFns.get((pk ? pk + '.' : '') + e.n) || [])];
        if (env.file && env.file.lang === 'cpp') { for (const p of prefixes(nsOf(env))) if (p !== pk) cands.push(...(topFns.get(fq(p, e.n)) || []));
          for (const im of env.file.imports) if (im.star) cands.push(...(topFns.get(fq(im.path, e.n)) || [])); else if (im.alias === e.n) cands.push(...(topFns.get(im.path) || [])); }
        for (const im of env.file ? env.file.imports : []) if (!im.star && im.alias === e.n) cands.push(...(topFns.get(im.path) || []));
        const ok = cands.filter(m => arityOk(m, e.argc));
        if (ok.length) { out.recvT = T(ok[0].owner.fqn); out.decls = ok; return out; }
        // Kotlin constructor call: User(...)
        if (/^[A-Z]/.test(e.n)) { const tn = typeName(e.n, env); if (tn && !tn.startsWith('prim:')) { out.ctor = T(tn); return out; } }
        if (env.type && env.type.supers.some(s => s.id.startsWith('ext:'))) { out.recvT = T(env.type.fqn); out.extName = e.n; out.viaThis = true; return out; }
      }
      return out;
    }
    const r = evalT(e.recv, env, d + 1);
    if (!r || r.id.startsWith('tvar:')) return out;
    out.recvT = r;
    const t = types.get(r.id);
    if (t) { out.decls = lookup(t, e.n, e.argc, e.args, env, d); if (!out.decls.length) out.extName = e.n; }
    else if (!r.id.startsWith('prim:') || r.id === 'prim:String') out.extName = e.n;
    return out;
  }

  // concrete methods a call to `decl` on a receiver of static type `recv` can land in
  function targetsOf(decl, recv, R) {
    if (R.isSuper || decl.isStatic || decl.isPrivate || decl.ctor || decl.owner.kind === 'object') return { list: [{ m: decl, obj: null }], dispatch: false };
    // C++: a method that is not virtual (and overrides nothing virtual) runs exactly the declared one
    if (decl.cpp && !decl.cppVirtual && !hierarchy(decl.owner).some(h => h.methods.some(x => x.cppVirtual && x.name === decl.name))) return { list: [{ m: decl, obj: null }], dispatch: false };
    const base = types.get(recv) || decl.owner;
    const pairs = [];   // one entry per (implementation, concrete class) so each class gets its own branch
    for (const s of allSubs(base)) {
      if (s.abstract || s.kind === 'interface') continue;
      const impl = hierarchy(s).flatMap(h => h.methods).find(m => !m.abstract && sameSig(m, decl));
      if (impl) pairs.push({ m: impl, obj: s });
    }
    if (!pairs.length) return { list: [{ m: decl, obj: null }], dispatch: decl.abstract, noImpl: decl.abstract };
    if (!decl.abstract && pairs.every(p => p.m === decl)) return { list: [{ m: decl, obj: null }], dispatch: false };
    return { list: pairs, dispatch: true };
  }

  // Type-argument bindings of `to`'s type parameters as seen from subclass `from`:
  // SurveyController extends AbstractCrudController<Survey, SurveyDto, Long>  ->  { E: Survey, D: SurveyDto, ID: Long }
  const bindCache = new Map();
  function bindings(from, to) {
    const key = from + '>' + to; if (bindCache.has(key)) return bindCache.get(key);
    let res = null; const seen = new Set();
    (function go(fqn, env) {
      if (res || seen.has(fqn)) return; seen.add(fqn);
      if (fqn === to) { res = env; return; }
      const t = types.get(fqn); if (!t) return;
      for (const s of t.supers) {
        const st = types.get(s.id); if (!st) continue;
        const next = {}; st.tparams.forEach((p, i) => { next[p] = sub(s.args[i], env); });
        go(st.fqn, next);
      }
    })(from, {});
    bindCache.set(key, res); return res;
  }
  const sub = (a, env) => !a ? null : a.id.startsWith('tvar:') ? (env[a.id.slice(5)] || a) : a;
  // Drop dispatch branches the type arguments rule out, given the concrete class `thisObj` the calling method runs on.
  function narrow(e, thisObj) {
    if (!e.dispatch || !e.recvT || !e.recvT.args || !e.recvT.args.length || e.targets.length < 2) return e.targets;
    const caller = methods.get(e.from), base = types.get(e.recvT.id); if (!caller || !base) return e.targets;
    const env = thisObj && thisObj !== caller.owner.fqn ? bindings(thisObj, caller.owner.fqn) || {} : {};
    const want = e.recvT.args.map(a => sub(a, env));
    if (!want.some(a => a && !a.id.startsWith('tvar:'))) return e.targets;
    const kept = e.targets.filter(t => {
      const b = bindings(t.obj, base.fqn); if (!b) return true;
      return base.tparams.every((p, i) => { const w = want[i], got = b[p]; return !w || w.id.startsWith('tvar:') || !got || got.id.startsWith('tvar:') || got.id === w.id; });
    });
    return kept.length ? kept : e.targets;
  }

  // in-code classes implementing a library interface (java.util.function.Function, Runnable, a generated API interface...)
  const extImplCache = new Map();
  function extImpls(recvT, name, argc) {
    const key = recvT.id + ' ' + name + '/' + argc + ' ' + JSON.stringify(recvT.args || []);
    if (extImplCache.has(key)) return extImplCache.get(key);
    const want = (recvT.args || []).map(a => a && a.id);
    const narrow = want.length && want.every(a => a && types.has(a));
    const out = new Map();
    for (const t of types.values()) for (const s of t.supers) {
      if (s.id !== recvT.id) continue;
      if (narrow && !want.every((a, i) => s.args[i] && (s.args[i].id === a || s.args[i].id.startsWith('tvar:')))) continue;
      for (const sub of allSubs(t)) {
        if (sub.abstract || sub.kind === 'interface') continue;
        const m = hierarchy(sub).flatMap(h => h.methods).find(x => x.name === name && !x.abstract && arityOk(x, argc));
        if (m && !out.has(m.id)) out.set(m.id, { m, obj: sub });
      }
    }
    const list = [...out.values()];
    extImplCache.set(key, list);
    return list;
  }

  const pyRecvName = r => !r ? null : r.k === 'name' ? r.n.split('.').pop() : r.k === 'field' ? r.n : r.k === 'call' ? r.n + '()' : r.k === 'elem' ? pyRecvName(r.of) : null;
  // ---- 5. edges ----
  const edges = new Map();
  function extMethod(ownerId, name, inheritedFrom) {
    const t = types.get(ownerId);
    const id = (t ? t.fqn : ownerId) + '#' + name + '(…)';
    if (!methods.has(id)) {
      const owner = t || { fqn: ownerId, name: ownerId.replace(/^(ext|prim):/, ''), simple: ownerId.replace(/^(ext|prim):/, ''), kind: 'external', methods: [], supers: [], subs: [], tparams: [], external: true };
      methods.set(id, { id, owner, name, sig: name + '(…)', params: [], external: true, inheritedFrom, display: owner.name.replace(/^std\./, 'std::') + '.' + name, file: t ? t.file.path : null, line: t ? t.line : null });
    }
    return id;
  }
  for (const m of [...methods.values()]) {
    if (m.external) continue;
    const env = { type: m.owner, file: m.src || m.owner.file, fn: m.fn };
    const list = [];
    for (const c of m.fn.calls) {
      stats.calls++;
      const R = resolveCall(c, env);
      const base = { from: m.id, line: c.line, name: c.n, args: c.text, ctx: c.ctx || null, viaThis: R.viaThis };
      if (R.decls.length) {
        stats.resolved++;
        const recv = R.recvT ? R.recvT.id : m.owner.fqn;
        for (const decl of R.decls) {
          const tg = targetsOf(decl, recv, R);
          const objFor = x => {
            if (x.obj) return x.obj.fqn;
            if (R.viaThis && !tg.dispatch) return m.owner.fqn;
            if (!tg.dispatch && types.has(recv) && isSub(recv, x.m.owner.fqn)) return recv;
            return x.m.owner.fqn;
          };
          list.push({ ...base, declared: decl.id, ambiguous: R.decls.length > 1, dispatch: tg.dispatch, noImpl: !!tg.noImpl, recvT: tg.dispatch ? R.recvT : null,
            targets: tg.list.map(x => ({ id: x.m.id, obj: objFor(x) })) });
        }
      } else if (!R.ctor && !c.ctor && c.dot && m.cpp && CPP_WRAP_OWN.some(([re]) => re.test(c.n))
        && (!R.recvT || !R.recvT.id.startsWith('ext:') || /^ext:(u?int\d*_t|size_t|ssize_t|ptrdiff_t|std\.\w+)$/.test(R.recvT.id))) {
        // C++: opt.value(), ptr.reset(), counter.load() on a value the wrapper was unwrapped to (one of the project's
        // classes, a number): a method of the std wrapper, not of the value
        stats.external++;
        const w = 'ext:std.' + CPP_WRAP_OWN.find(([re]) => re.test(c.n))[1], id = extMethod(w, c.n, null);
        list.push({ ...base, declared: id, dispatch: false, external: true, targets: [{ id, obj: w }] });
      } else if (R.extName && R.recvT && !c.ctor) {
        stats.external++;
        const t = types.get(R.recvT.id), es = t && extSuper(t);
        const id = extMethod(R.recvT.id, R.extName, es ? es.s.id.slice(4) : null);
        const impls = !t && !R.recvT.id.startsWith('prim:') ? extImpls(R.recvT, R.extName, c.argc) : [];
        if (impls.length) list.push({ ...base, declared: id, dispatch: true, external: false, extIface: R.recvT.id.slice(4), targets: impls.map(x => ({ id: x.m.id, obj: x.obj.fqn })) });
        else list.push({ ...base, declared: id, dispatch: false, external: true, targets: [{ id, obj: t ? t.fqn : R.recvT.id }] });
      } else if (!R.ctor && !c.ctor && c.recv && m.src && (MODLANG.has(m.src.lang) || m.src.lang === 'cpp') && pyRecvName(c.recv)) {
        // Python: an object we cannot type (a logger, a DB session, a parameter without a type hint) is a library object named after the variable
        // (C++ too: an auto variable from a library call, a template parameter)
        stats.external++;
        const id = extMethod('ext:' + pyRecvName(c.recv), c.n, null);
        list.push({ ...base, declared: id, dispatch: false, external: true, untyped: true, targets: [{ id, obj: 'ext:' + pyRecvName(c.recv) }] });
      } else if (!R.ctor && !c.ctor && !c.recv && m.src && /^tsx?$/.test(m.src.lang) && !c.jsx && (/^(fetch|require|structuredClone)$/.test(c.n) || m.src.imports.some(im => im.alias === c.n))) {
        // JavaScript / TypeScript: a function imported from a package (useQuery, axios, dayjs) or a browser function (fetch): a library call
        const im = m.src.imports.find(x => x.alias === c.n), mod = im ? (typeof im.module === 'string' ? im.module : im.path) : 'browser', seg = mod.split('.'), pkg = seg[0].startsWith('@') ? seg.slice(0, 2).join('/') : seg[0];
        stats.external++;
        const id = extMethod('ext:' + (pkg || 'library'), c.n, null);
        list.push({ ...base, declared: id, dispatch: false, external: true, targets: [{ id, obj: 'ext:' + (pkg || 'library') }] });
      } else if (!R.ctor && !c.ctor && !c.recv && m.cpp) {
        // C++: a free function that is not in the project (assert, strlen, a C API): a library call
        stats.external++;
        const id = extMethod('ext:library', c.n, null);
        list.push({ ...base, declared: id, dispatch: false, external: true, targets: [{ id, obj: 'ext:library' }] });
      } else if (c.ctor) {
        // Python: building an object whose class has no __init__ of its own: nothing to draw
      } else if (!R.ctor) {
        stats.unresolved++;
        if (stats.unresolvedSamples.length < 400) stats.unresolvedSamples.push(`${m.display}:${c.line} ${c.n}()`);
        if (stats.unresolvedCalls.length < 200000) stats.unresolvedCalls.push({ from: m.id, line: c.line, name: c.n, argc: c.argc ?? null });   // (review: callers a changed signature left behind)
      }
    }
    edges.set(m.id, list);
  }
  const ancestors = fqn => { const t = types.get(fqn); return t ? hierarchy(t).map(h => h.fqn) : []; };
  // a declared type (parameter, return, field) as { id, args } in the scope of a type and maybe a function
  const resolveRef = (ref, t, fn) => typeOfRef(ref, { type: t, file: (fn && fn.srcFile) || t.file, fn });
  // a type name as written somewhere in a file (inside a type, or at the top of the file) -> the fqn it means there
  const typeNameAt = (name, file, t) => { try { return typeName(name, { type: t || null, file, fn: null }); } catch { return null; } };
  // a bare name as written in a file -> the project function or type it means (this file's own, imported, same package), for links in code
  const fileByPath = new Map(); for (const t of types.values()) if (t.file && !fileByPath.has(t.file.path)) fileByPath.set(t.file.path, t.file);
  const facadeOf = new Map(); for (const t of types.values()) if (t.facade && t.file && t.fields && t.fields.size && !facadeOf.has(t.file.path)) facadeOf.set(t.file.path, t);
  const refAt = (name, path) => { const fm = fileByPath.get(path); if (!fm || !name) return null;
    const pk = fm.pkg ? fm.pkg + '.' : '', own = topFns.get(pk + name); if (own && own.length) return { k: 'm', id: own[0].id };
    for (const im of fm.imports) if (!im.star && im.alias === name) { const c = topFns.get(im.path); if (c && c.length) return { k: 'm', id: c[0].id }; }
    const tn = typeNameAt(name, fm); if (tn && types.has(tn) && types.get(tn).file) return { k: 't', id: tn };
    // a module's constant / variable: this file's own, or imported by name (import { LIMIT } from './config')
    const fac = facadeOf.get(path); if (fac && fac.fields.has(name)) return { k: 'fd', id: fac.fqn + '#' + name };
    for (const im of fm.imports) if (!im.star && im.alias === name && im.path) { const i = im.path.lastIndexOf('.'), mt = types.get(im.path.slice(0, i)), n = im.path.slice(i + 1);
      if (mt && mt.facade && mt.fields.has(n)) return { k: 'fd', id: mt.fqn + '#' + n }; }
    return null; };
  return { types, methods, edges, stats, ancestors, narrow, resolveRef, typeNameAt, refAt, lang: [...new Set(files.map(f => f.lang === 'tsx' ? 'ts' : f.lang))].map(l => l === 'cpp' ? 'c++' : l === 'ts' ? 'js/ts' : l) };
}
