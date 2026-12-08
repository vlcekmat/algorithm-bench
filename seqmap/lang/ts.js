// JavaScript / TypeScript frontend (tree-sitter-typescript, its TSX grammar for .tsx / .js / .jsx): syntax tree -> file model,
// the same model as the other languages. A module plays the part of a Python module: src/api/orders.ts is the type
// src.api.orders, its functions (also `const f = () => ...`, React components and hooks) are that type's methods, and
// its classes, interfaces, type aliases, enums and object literals of functions (`export const api = { get() {} }`) are types.
// Imports are rewritten to the full names of the project's modules: relative paths, index files, and aliases like `@/x`
// or `src/x` (matched by the end of the path). Default imports and re-exports (`export * from`, barrel index files) are
// joined across files in link(), once every file is read.
// React: a component's JSX `<OrderCard ... />` counts as a call to OrderCard; event handlers, effects and inner functions
// show up as groups, like Python's inner functions.

const line = n => n.startPosition.row + 1;
const kids = n => n ? n.namedChildren : [];
const field = (n, f) => n ? n.childForFieldName(f) : null;
const fieldsAll = (n, f) => { const out = []; if (n) for (let i = 0; i < n.childCount; i++) if (n.fieldNameForChild(i) === f) out.push(n.child(i)); return out; };

const EXT_RE = /\.(d\.)?[mc]?[jt]sx?$/;
// project-relative path -> dotted module name (file and folder names made into identifiers; index files name their folder)
export const moduleOf = path => {
  const m = path.replace(EXT_RE, '').split('/').filter(Boolean).map(s => s.replace(/[^\w$]+/g, '_')).join('.');
  return m.replace(/\.index$/, '') || 'index';
};
const lastSeg = mod => mod.split('.').pop();

const PRIMS = { string: 'String', number: 'double', bigint: 'long', boolean: 'boolean', void: 'void', undefined: 'void', null: 'void', never: 'void',
  any: 'Object', unknown: 'Object', object: 'Object', symbol: 'Object', String: 'String', Number: 'double', Boolean: 'boolean', Object: 'Object' };
const WRAP = { Array: 'List', ReadonlyArray: 'List', Iterable: 'List', Iterator: 'List', AsyncIterable: 'List', Set: 'Set', ReadonlySet: 'Set', WeakSet: 'Set',
  Map: 'Map', ReadonlyMap: 'Map', WeakMap: 'Map', Record: 'Map' };
// wrappers whose value is what matters (Promise<Order> -> Order; React state, refs and query results unwrap too)
const UNWRAP = /^(Promise|PromiseLike|Awaited|Partial|Required|Readonly|NonNullable|Observable|BehaviorSubject|Subject|Ref|RefObject|MutableRefObject|Signal|WritableSignal|ComputedRef|UseQueryResult|AxiosResponse|Omit|Pick|DeepPartial)$/;
const LIB_FN = /^(map|filter|forEach|reduce|reduceRight|some|every|find|findIndex|findLast|flatMap|sort|toSorted|then|catch|finally|setTimeout|setInterval|requestAnimationFrame|queueMicrotask|useMemo|useCallback)$/;
const HOOK = /^use[A-Z0-9]/;
const HTTP_CALL = /^(fetch|axios|ky|got|superagent|request|ofetch|\$fetch|useFetch|useSWR|useQuery|useMutation|useInfiniteQuery|createApi|fetchBaseQuery)$|^(axios|http|httpClient|api|client|apiClient|instance)\.(get|post|put|patch|delete|request|head)$/;
const STORE_FN = /^(createSlice|configureStore|createStore|defineStore|createReducer|createAsyncThunk|combineReducers|makeAutoObservable|makeObservable|createSelector|createEntityAdapter)$/;
// zustand's create(...) / create<T>()(...), jotai / recoil atoms, and the store factories above (axios.create is not a store)
const isStoreCall = v => { const f = v && field(v, 'function'); if (!f) return false; const t = f.text.replace(/\s+/g, '').replace(/<.*>$/, '');
  return STORE_FN.test(t.split('.').pop()) || /^(create|atom|atomFamily|selector|selectorFamily)$/.test(t) || (f.type === 'call_expression' && /^create(<.*>)?\(\)$/.test(f.text.replace(/\s+/g, ''))); };

// state of the file being read; set in extract()
let F = null;

// an import specifier -> the full name of a project module (or the package name, for libraries)
function resolveSpec(spec) {
  if (!spec) return spec;
  const mods = F.modules;
  const clean = s => s.replace(/\/+$/, '').replace(EXT_RE, '');
  if (spec.startsWith('.')) {
    const parts = F.dir ? F.dir.split('/') : [];
    for (const p of clean(spec).split('/')) { if (p === '.' || p === '') continue; if (p === '..') parts.pop(); else parts.push(p); }
    return moduleOf(parts.join('/') + '.ts');
  }
  // path aliases (tsconfig paths, baseUrl, Vite / Next / CRA): @/x, ~/x, #/x, src/x, components/x
  const stripped = clean(spec).replace(/^(@|~|#|\$)\//, '');
  const dotted = moduleOf(stripped + '.ts');
  if (mods && (spec !== stripped || spec.includes('/'))) {
    if (mods.has(dotted)) return dotted;
    let best = null;
    for (const m of mods) if (m.endsWith('.' + dotted) && (!best || m.length < best.length)) best = m;
    if (best) return best;
  }
  return spec.replace(/[^\w$@/.-]/g, '').replace(/\//g, '.');   // a package: react, @tanstack.react-query
}

// a dotted name as written -> the full name it refers to (import aliases replaced)
function fullName(dotted) {
  const [head, ...rest] = dotted.split('.');
  const im = F && F.alias.get(head);
  return im ? [im, ...rest].join('.') : dotted;
}

export function typeRef(n) {
  if (!n) return null;
  switch (n.type) {
    case 'type_annotation': case 'opting_type_annotation': case 'omitting_type_annotation': case 'parenthesized_type': case 'readonly_type': return typeRef(kids(n)[0]);
    case 'predefined_type': return { n: PRIMS[n.text] || 'Object', args: [] };
    case 'literal_type': { const c = kids(n)[0]; return c && /^(null|undefined)$/.test(c.type) ? { n: 'void', args: [] } : c && c.type === 'number' ? { n: 'double', args: [] } : c && /true|false/.test(c.type) ? { n: 'boolean', args: [] } : { n: 'String', args: [] }; }
    case 'type_identifier': case 'identifier': { const t = n.text; if (PRIMS[t]) return { n: PRIMS[t], args: [] }; if (WRAP[t]) return { n: WRAP[t], args: [] }; return { n: fullName(t), args: [] }; }
    case 'nested_type_identifier': case 'member_expression': return { n: fullName(n.text.replace(/\s+/g, '')), args: [] };
    case 'array_type': { const e = typeRef(kids(n)[0]); return { n: 'List', args: e ? [e] : [] }; }
    case 'tuple_type': return { n: 'List', args: [] };
    case 'union_type': case 'intersection_type': { const parts = kids(n).map(typeRef).filter(Boolean); return parts.find(p => p.n !== 'void') || parts[0] || null; }
    case 'generic_type': {
      const base = field(n, 'name') || kids(n)[0], name = base ? base.text.replace(/\s+/g, '') : '', simple = name.split('.').pop();
      const args = kids(field(n, 'type_arguments') || kid(n, 'type_arguments')).map(typeRef).filter(Boolean);
      if (UNWRAP.test(simple)) return args[0] || null;
      if (WRAP[simple]) { const w = WRAP[simple]; return { n: w, args: w === 'Map' ? args.slice(0, 2) : args.slice(0, 1) }; }
      return { n: fullName(name), args }; }
    case 'function_type': case 'constructor_type': return { n: 'Function', args: [] };
    case 'object_type': return { n: 'Object', args: [] };
    case 'type_query': case 'index_type_query': case 'lookup_type': case 'conditional_type': case 'template_literal_type': return { n: 'Object', args: [] };
    default: return null;
  }
}
const kid = (n, ...types) => kids(n).find(c => types.includes(c.type)) || null;

const decoratorsOf = n => {
  const out = [];
  const take = d => { const e = kids(d)[0]; const f = e && e.type === 'call_expression' ? field(e, 'function') : e; out.push(f ? f.text.replace(/\s+/g, '') : d.text.slice(1)); };
  for (const c of kids(n)) if (c.type === 'decorator') take(c);
  // `@Injectable() export class X`: the decorators sit on the export statement
  if (n.parent && n.parent.type === 'export_statement') for (const c of kids(n.parent)) if (c.type === 'decorator') take(c);
  return out;
};

const isFnNode = n => n && /^(arrow_function|function_expression|function|generator_function)$/.test(n.type);
// memo(...), forwardRef(...), observer(...), React.memo(...): the function inside (the outermost one)
function wrappedFn(v, depth = 0) {
  if (!v || depth > 3) return null;
  if (isFnNode(v)) return v;
  if (v.type === 'call_expression') { const f = field(v, 'function'), nm = f ? f.text.split('.').pop() : '';
    if (/^(memo|forwardRef|observer|connect|withRouter|lazy|defineComponent|component\$|styled)$/.test(nm) || /^with[A-Z]/.test(nm))
      for (const a of kids(field(v, 'arguments'))) { const w = wrappedFn(a, depth + 1); if (w) return w; } }
  if (/^(as_expression|satisfies_expression|parenthesized_expression|non_null_expression)$/.test(v.type)) return wrappedFn(kids(v)[0], depth + 1);
  return null;
}
// a top-level `const x = anyCall(..., (a) => { ... })`: createAsyncThunk, debounce, create (zustand), useCallback-like factories.
// x is a function whose body is the function handed in (the last one, looked for through nested calls: create(persist((set) => ...)))
function handedFn(v, depth = 0) {
  if (!v || depth > 3) return null;
  if (isFnNode(v)) return v;
  if (/^(as_expression|satisfies_expression|parenthesized_expression|non_null_expression)$/.test(v.type)) return handedFn(kids(v)[0], depth + 1);
  if (v.type !== 'call_expression') return null;
  const args = kids(field(v, 'arguments')).filter(a => a.type !== 'comment');
  for (let i = args.length - 1; i >= 0; i--) { const a = args[i]; if (isFnNode(a)) return a; }
  for (let i = args.length - 1; i >= 0; i--) { const a = args[i]; if (a.type === 'call_expression') { const w = handedFn(a, depth + 1); if (w) return w; } }
  // curried: connect(a, b)(Component), withX(opts)(fn)
  const f = field(v, 'function'); return f && f.type === 'call_expression' ? handedFn(f, depth + 1) : null;
}
// ---- what a component renders: its JSX as a tree of HTML tags and components, with the conditions and loops around them ----
// nodes: {k:'el', tag, comp, props:[text], kids, slots?:[{n, then}], line} | {k:'if', c, then, else?, ret?} | {k:'or', c, then} | {k:'each', of, as, then}
//        {k:'switch', of, cases:[{c, then}]} | {k:'text', t} | {k:'expr', t} | {k:'nothing'}
const J = { n: 0 };
const jshort = (t, n = 60) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const unparen = v => { while (v && /^(parenthesized_expression|as_expression|satisfies_expression|non_null_expression)$/.test(v.type)) v = kids(v).find(c => c.type !== 'comment'); return v; };
function jx(v, d) {
  v = unparen(v); if (!v || d > 40 || J.n > 600) return null;
  switch (v.type) {
    case 'jsx_element': case 'jsx_self_closing_element': return [jel(v, d)];
    case 'ternary_expression': { const a = jx(field(v, 'consequence'), d + 1), b = jx(field(v, 'alternative'), d + 1); if (!a && !b) return null;
      J.n++; return [{ k: 'if', c: jshort(field(v, 'condition').text), then: a || [{ k: 'expr', t: jshort(field(v, 'consequence').text, 40) }], else: b || [{ k: 'expr', t: jshort(field(v, 'alternative').text, 40) }], line: line(v) }]; }
    case 'binary_expression': { const op = field(v, 'operator') ? field(v, 'operator').text : (kids(v)[1] || {}).text, r = jx(field(v, 'right'), d + 1); if (!r) return null; J.n++;
      if (op === '&&') return [{ k: 'if', c: jshort(field(v, 'left').text), then: r, line: line(v) }];
      if (op === '||' || op === '??') return [{ k: 'or', c: jshort(field(v, 'left').text), then: r, line: line(v) }];
      return null; }
    case 'call_expression': { const f = field(v, 'function');
      if (f && f.type === 'member_expression' && /^(map|flatMap)$/.test((field(f, 'property') || {}).text)) { const cb = kids(field(v, 'arguments'))[0];
        if (cb && isFnNode(cb)) { const body = jbody(cb, d + 1); if (body) { J.n++; const ps = field(cb, 'parameters') || field(cb, 'parameter');
          return [{ k: 'each', of: jshort(field(f, 'object').text, 40), as: ps ? jshort(ps.text.replace(/^\(|\)$/g, ''), 30) : '', then: body, line: line(v) }]; } } }
      return null; }
    default: return null;
  }
}
function jel(el, d) {
  const open = el.type === 'jsx_element' ? kids(el).find(c => c.type === 'jsx_opening_element') : el, nm = open && field(open, 'name'), tag = nm ? nm.text : '';
  J.n++;
  const attrs = open ? kids(open).filter(c => c.type === 'jsx_attribute' || c.type === 'jsx_expression') : [];
  const node = { k: 'el', tag, comp: /^[A-Z]/.test(tag) || tag.includes('.'), props: attrs.slice(0, 14).map(a => jshort(a.text, 60)), kids: el.type === 'jsx_element' ? jkids(el, d + 1) : [], line: line(el) };
  const slots = [];
  for (const a of attrs) { if (a.type !== 'jsx_attribute') continue; const k = kids(a), val = k[1]; if (!val) continue;
    let r = null;
    if (val.type === 'jsx_expression') { const inner = unparen(kids(val)[0]); r = jx(inner, d + 1) || (inner && isFnNode(inner) ? jbody(inner, d + 1) : null); }
    else if (/^jsx_/.test(val.type)) r = jx(val, d + 1);
    if (r) slots.push({ n: k[0].text, then: r }); }
  if (slots.length) node.slots = slots;
  return node;
}
function jkids(el, d) { const out = [];
  for (const c of kids(el)) {
    if (c.type === 'jsx_opening_element' || c.type === 'jsx_closing_element' || c.type === 'comment') continue;
    if (c.type === 'jsx_text') { const t = jshort(c.text, 80); if (t) out.push({ k: 'text', t }); continue; }
    if (c.type === 'jsx_element' || c.type === 'jsx_self_closing_element') { out.push(jel(c, d)); continue; }
    if (c.type === 'jsx_expression') { const inner = kids(c).find(x => x.type !== 'comment'); if (!inner) continue;
      const r = jx(inner, d); if (r) out.push(...r); else out.push({ k: 'expr', t: jshort(inner.text, 50), line: line(inner) }); }
    if (out.length > 120) break; }
  return out; }
function jbody(fnN, d) { const b = field(fnN, 'body'); if (!b) return null; if (b.type !== 'statement_block') return jx(b, d); return jstmts(kids(b), d); }
const hasRet = n => { let f = false; (function go(x, dd) { if (f || dd > 30) return; if (x.type === 'return_statement') { f = true; return; } if (isFnNode(x)) return; for (const c of kids(x)) go(c, dd + 1); })(n, 0); return f; };
// statements: `if (loading) return <Spinner/>; ... return <Page/>` -> [if loading (returns) Spinner], Page
function jstmts(stmts, d) { const out = []; let found = false;
  for (const s of stmts) {
    if (J.n > 600) break;
    if (s.type === 'return_statement') { const e = kids(s).find(c => c.type !== 'comment'); const r = jx(e, d);
      if (r) { out.push(...r); found = true; } else if (e && /^(null|undefined|false)$/.test(e.text)) { out.push({ k: 'nothing', line: line(s) }); found = true; }
      else if (e) { out.push({ k: 'expr', t: jshort(e.text, 50), line: line(s) }); found = true; }
      break; }
    if (s.type === 'if_statement' && hasRet(s)) { const cons = field(s, 'consequence'), alt = field(s, 'alternative');
      const block = x => !x ? null : x.type === 'statement_block' ? jstmts(kids(x), d + 1) : x.type === 'else_clause' ? block(kids(x).find(c => c.type !== 'comment')) : jstmts([x], d + 1);
      const a = block(cons), b = block(alt); if (a || b) { J.n++; out.push({ k: 'if', c: jshort((field(s, 'condition') || s).text.replace(/^\(|\)$/g, '')), then: a || [], ...(b ? { else: b } : {}), ret: true, line: line(s) }); found = true; } continue; }
    if (s.type === 'switch_statement') { const body = field(s, 'body'), cases = [];
      for (const c of kids(body)) { if (!/^switch_(case|default)$/.test(c.type)) continue; const val = field(c, 'value'), r = jstmts(kids(c).filter(x => x !== val), d + 1); if (r) cases.push({ c: val ? jshort(val.text, 40) : 'default', then: r }); }
      if (cases.length) { J.n++; out.push({ k: 'switch', of: jshort((field(s, 'value') || s).text.replace(/^\(|\)$/g, ''), 40), cases, line: line(s) }); found = true; } continue; }
  }
  return found ? out : null; }
// the hooks a component calls at its top: const { data } = useQuery(...), useEffect(...), const [open, setOpen] = useState(false)
function jhooks(fnN) { const b = field(fnN, 'body'); if (!b || b.type !== 'statement_block') return [];
  const out = [];
  for (const s of kids(b)) { let call = null;
    if (s.type === 'lexical_declaration' || s.type === 'variable_declaration') { const dcl = kids(s).find(c => c.type === 'variable_declarator'); let v = dcl && unparen(field(dcl, 'value')); if (v && v.type === 'await_expression') v = kids(v)[0]; if (v && v.type === 'call_expression') call = v; }
    else if (s.type === 'expression_statement') { const v = unparen(kids(s)[0]); if (v && v.type === 'call_expression') call = v; }
    if (!call) continue; const f = field(call, 'function'), nm = f ? f.text.split('.').pop() : '';
    if (!/^use[A-Z0-9]?/.test(nm)) continue;
    const isEff = /^use(Layout|Insertion)?Effect$/.test(nm), args = kids(field(call, 'arguments')), deps = isEff && args[1] ? jshort(args[1].text, 40) : null;
    const h = { n: nm, line: line(s), endLine: s.endPosition.row + 1, t: isEff ? `${nm}(…${deps ? ', ' + deps : ''})` : jshort(s.text.replace(/;$/, ''), 90) };
    // state: const [open, setOpen] = useState(false) / const [state, dispatch] = useReducer(...)
    if (s.type !== 'expression_statement') { const dcl = kids(s).find(c => c.type === 'variable_declarator'), nmN = dcl && field(dcl, 'name');
      if (nmN && nmN.type === 'array_pattern') { const ids = kids(nmN).filter(c => c.type === 'identifier').map(c => c.text); h.vars = ids; }
      else if (nmN && nmN.type === 'object_pattern') h.vars = kids(nmN).map(c => c.type === 'shorthand_property_identifier_pattern' ? c.text : c.type === 'pair_pattern' ? (field(c, 'value') || c).text : null).filter(x => x && /^[\w$]+$/.test(x)).slice(0, 12);
      else if (nmN && nmN.type === 'identifier') h.vars = [nmN.text];
      if (/^use(State|Reducer|Ref|Memo|Callback)$/.test(nm) && args[0]) h.init = jshort(args[0].text, 40); }
    // an effect: what it waits for, and whether it hands back a cleanup (run before the next run and on unmount)
    if (isEff) { h.deps = args[1] ? args[1].text.replace(/\s+/g, ' ').slice(0, 80) : null; const cb = args[0];
      const body = cb && isFnNode(cb) ? field(cb, 'body') : null;
      h.cleanup = !!(body && body.type === 'statement_block' && kids(body).some(st => st.type === 'return_statement' && kids(st).some(x => isFnNode(x) || x.type === 'identifier' || x.type === 'call_expression')));
      h.what = body ? jshort((body.type === 'statement_block' ? kids(body).filter(x => x.type !== '{' && x.type !== '}' && x.type !== 'comment').map(x => x.text).join(' ') : body.text), 70) : ''; }
    out.push(h);
    if (out.length > 40) break; }
  return out; }
const hasJsx = n => { let found = false; (function go(x, d) { if (found || d > 60) return; if (/^jsx_(element|self_closing_element|fragment)$/.test(x.type)) { found = true; return; } for (const c of kids(x)) go(c, d + 1); })(n, 0); return found; };

export function extract(tree, path, ctx = {}) {
  const pkg = moduleOf(path), lang = /\.[mc]?ts$/.test(path) ? 'ts' : 'tsx';
  F = { pkg, dir: path.split('/').slice(0, -1).join('/'), modules: ctx.tsModules || null, alias: new Map(), ns: new Set() };
  const fm = { path, lang, pkg, imports: [], types: [], fns: [], props: [], annotations: [], exports: [], reexports: [], defaultName: null };
  try {
    const top = new Map();
    for (const c of kids(tree.rootNode)) if (c.type === 'import_statement') imports(c, fm);
    for (const c of kids(tree.rootNode)) topLevel(c, fm, top, false);
    // what the module plays: React components -> UI (controller), hooks -> service, HTTP calls -> integration, stores -> repository
    const anyCall = re => fm.fns.some(f => f.calls.some(c => re.test(c.recv && c.recv.k === 'name' ? c.recv.n.split('.').pop() + '.' + c.n : c.n)));
    if (fm.fns.some(f => f.component)) fm.annotations.push('Component');
    else if (fm.fns.some(f => HOOK.test(f.name))) fm.annotations.push('Hook');
    else if (anyCall(HTTP_CALL) || fm.types.some(t => t.kind === 'object' && t.http)) fm.annotations.push('HttpClient');
    else if (fm.storeLike) fm.annotations.push('Store');
    // a page: in a pages / routes / views / screens folder, or a Next.js app/ page or layout file
    if ((/(^|\/)(pages|routes|views|screens)\//.test(path) || /(^|\/)app\/(.*\/)?(page|layout|template|loading|error|not-found)\.[mc]?[jt]sx?$/.test(path)) && fm.fns.some(f => f.component) && !fm.annotations.includes('Page')) fm.annotations.push('Page');
    delete fm.storeLike;
  } finally { F = null; }
  return fm;
}

function imports(c, fm) {
  const src = field(c, 'source'); if (!src) return;
  const mod = resolveSpec(src.text.replace(/^['"`]|['"`]$/g, ''));
  const clause = kid(c, 'import_clause');
  if (!clause) return;   // import './styles.css'
  for (const x of kids(clause)) {
    if (x.type === 'identifier') { F.alias.set(x.text, mod + '.default'); fm.imports.push({ path: mod + '.default', alias: x.text, star: false, dflt: true, module: mod }); }
    else if (x.type === 'namespace_import') { const id = kid(x, 'identifier'); if (id) { F.alias.set(id.text, mod); F.ns.add(id.text); fm.imports.push({ path: mod, alias: id.text, star: false, module: true }); } }
    else if (x.type === 'named_imports') for (const s of kids(x)) {
      if (s.type !== 'import_specifier') continue;
      const name = field(s, 'name').text, alias = field(s, 'alias') ? field(s, 'alias').text : name;
      const p = name === 'default' ? mod + '.default' : mod + '.' + name;
      F.alias.set(alias, p); fm.imports.push({ path: p, alias, star: false, dflt: name === 'default', module: mod });
    }
  }
}

function topLevel(c, fm, top, exported) {
  switch (c.type) {
    case 'export_statement': {
      const decl = field(c, 'declaration'), val = field(c, 'value'), src = field(c, 'source'), isDefault = /^export\s+default\b/.test(c.text);
      if (src) {   // export { a as b } from './x' / export * from './x' / export * as ns from './x'
        const mod = resolveSpec(src.text.replace(/^['"`]|['"`]$/g, ''));
        const clause = kid(c, 'export_clause'), nsx = kid(c, 'namespace_export');
        if (clause) for (const s of kids(clause)) { const n = field(s, 'name').text, a = field(s, 'alias') ? field(s, 'alias').text : n; fm.reexports.push({ name: a, from: mod, as: n }); }
        else if (nsx) { const id = kids(nsx)[0]; if (id) fm.reexports.push({ name: id.text, from: mod, as: null, ns: true }); }
        else fm.reexports.push({ star: true, from: mod });
        return;
      }
      const clause = kid(c, 'export_clause');
      if (clause) { for (const s of kids(clause)) { const n = field(s, 'name').text, a = field(s, 'alias') ? field(s, 'alias').text : n; if (a === 'default') fm.defaultName = n; else if (a !== n) fm.reexports.push({ name: a, local: n }); } return; }
      if (decl) { const nf = fm.fns.length, nt = fm.types.length; topLevel(decl, fm, top, true);
        if (isDefault) fm.defaultName = fm.types.length > nt ? fm.types.at(-1).name : fm.fns.length > nf ? fm.fns.at(-1).name : fm.defaultName; return; }
      if (val && isDefault) {
        if (val.type === 'identifier') { fm.defaultName = val.text; return; }
        const fnN = wrappedFn(val);
        const base = lastSeg(fm.pkg);
        if (fnN) { const nm = field(fnN, 'name') ? field(fnN, 'name').text : /^[a-z]/.test(base) && !hasJsx(fnN) ? base : base.replace(/^\w/, ch => ch.toUpperCase()); fm.fns.push(fun(fnN, nm, null, [], c)); fm.defaultName = nm; return; }
        if (val.type === 'call_expression') { const a = kids(field(val, 'arguments')).find(x => x.type === 'identifier'); if (a) fm.defaultName = a.text; }   // export default connect(...)(OrderPage)
        if (val.type === 'object') { const t = objectType(base, val, c); if (t) { fm.types.push(t); fm.defaultName = base; } }
        // `export default class extends ...` without a name
        if (/^class$/.test(val.type)) { const t = classDef(val, c, base); fm.types.push(t); fm.defaultName = base; }
      }
      return; }
    case 'function_declaration': case 'generator_function_declaration': {
      const nm = field(c, 'name').text; fm.fns.push(fun(c, nm, null, decoratorsOf(c), c)); return; }
    case 'class_declaration': case 'abstract_class_declaration': fm.types.push(classDef(c, c)); return;
    case 'interface_declaration': fm.types.push(ifaceDef(c)); return;
    case 'type_alias_declaration': { const t = aliasDef(c); if (t) fm.types.push(t); return; }
    case 'enum_declaration': fm.types.push(enumDef(c)); return;
    case 'lexical_declaration': case 'variable_declaration':
      for (const d of kids(c)) if (d.type === 'variable_declarator') topVar(d, c, fm, top);
      return;
    case 'expression_statement': {   // module.exports = { ... } / exports.x = function () {}
      const e = kids(c)[0];
      if (e && e.type === 'assignment_expression') { const l = field(e, 'left'), r = field(e, 'right');
        if (l && /^(module\.exports|exports\.\w+)$/.test(l.text.replace(/\s+/g, ''))) {
          const fnN = wrappedFn(r);
          if (fnN && l.text.startsWith('exports.')) fm.fns.push(fun(fnN, l.text.split('.').pop(), null, [], c));
          else if (r && r.type === 'object') { for (const p of kids(r)) { const nm = p.type === 'pair' ? field(p, 'key') : null, v = p.type === 'pair' ? wrappedFn(field(p, 'value')) : p.type === 'method_definition' ? p : null; if (v && (nm || p.type === 'method_definition')) fm.fns.push(fun(v, (nm || field(p, 'name')).text, null, [], p)); } }
          else if (fnN) { fm.fns.push(fun(fnN, lastSeg(fm.pkg), null, [], c)); fm.defaultName = lastSeg(fm.pkg); }
        } }
      if (e && e.type === 'call_expression' && isStoreCall(e)) fm.storeLike = true;
      return; }
    case 'ambient_declaration': case 'module': case 'internal_module': return;
  }
}

function topVar(d, decl, fm, top) {
  const nameN = field(d, 'name'), v = field(d, 'value'), ty = field(d, 'type');
  if (!nameN) return;
  if (nameN.type !== 'identifier') {
    // export const { useUser, useLogin } = configureAuth({...}): each name is a function made by the call; its code is the call
    if (nameN.type === 'object_pattern' && v && v.type === 'call_expression' && /^export/.test((decl.parent && decl.parent.type === 'export_statement' ? decl.parent : decl).text)) {
      for (const id of patternNames(nameN)) { if (!/^[a-zA-Z_$]/.test(id)) continue;
        const fn = { name: id, line: line(decl), endLine: decl.endPosition.row + 1, ctor: false, params: [{ n: 'args', t: null, opt: true, vararg: true }], ret: null, tparams: [], abstract: false, stub: false, isPrivate: false, isStatic: false,
          annotations: HOOK.test(id) ? ['Hook'] : [], calls: [], async: false, paramProps: null, made: field(v, 'function') ? field(v, 'function').text.replace(/\s+/g, '') : '' };
        fn.component = false; walk(v, [new Map()], fn, null, null); fn.selfFields = []; fm.fns.push(fn); }
      return; }
    for (const id of patternNames(nameN)) top.set(id, null); return; }
  const name = nameN.text, fnN = wrappedFn(v) || (v && v.type === 'call_expression' ? handedFn(v) : null);
  if (fnN) { const f = fun(fnN, name, null, [], decl, ty); f.line = Math.min(f.line, line(decl)); f.endLine = Math.max(f.endLine, decl.endPosition.row + 1);
    if (!isFnNode(v) && v.type === 'call_expression' && !wrappedFn(v)) { const c = field(v, 'function'); f.made = c ? c.text.replace(/\s+/g, '') : ''; f.params = [{ n: 'args', t: null, opt: true, vararg: true }]; f.ret = null; }
    if (v && v.type === 'call_expression' && isStoreCall(v)) fm.storeLike = true;
    fm.fns.push(f); return; }
  if (v && v.type === 'object') { const t = objectType(name, v, decl); if (t) { fm.types.push(t); return; } }
  if (v && v.type === 'call_expression' && isStoreCall(v)) fm.storeLike = true;
  const t = ty ? { k: 'type', t: typeRef(ty) } : v ? expr(v, [top]) : null;
  top.set(name, t);
  fm.props.push({ n: name, t, line: line(d), endLine: d.endPosition.row + 1 });
}

// `export const api = { get: (id) => http.get(...), save(o) { ... } }`: an object of functions is a type of its own
function objectType(name, obj, outer) {
  const members = kids(obj).filter(p => (p.type === 'pair' && wrappedFn(field(p, 'value'))) || p.type === 'method_definition');
  if (!members.length) return null;
  const t = { name, kind: 'object', line: line(outer), endLine: outer.endPosition.row + 1, abstract: false, annotations: [], supers: [], fields: [], methods: [], nested: [], tparams: [] };
  for (const p of kids(obj)) {
    if (p.type === 'method_definition') t.methods.push(fun(p, propName(field(p, 'name')), t, [], p));
    else if (p.type === 'pair') { const k = propName(field(p, 'key')), fnN = wrappedFn(field(p, 'value')); if (fnN) t.methods.push(fun(fnN, k, t, [], p)); else t.fields.push({ n: k, t: expr(field(p, 'value'), []), line: line(p), endLine: p.endPosition.row + 1 }); }
    else if (p.type === 'shorthand_property_identifier') t.fields.push({ n: p.text, t: null, line: line(p), endLine: line(p) });
  }
  for (const m of t.methods) m.isStatic = true;
  t.http = t.methods.some(m => m.calls.some(c => HTTP_CALL.test(c.recv && c.recv.k === 'name' ? c.recv.n.split('.').pop() + '.' + c.n : c.n)));
  if (t.http) t.annotations.push('HttpClient');
  return t;
}
const propName = n => !n ? '_' : n.type === 'string' ? n.text.replace(/^['"`]|['"`]$/g, '') : n.type === 'computed_property_name' ? n.text : n.text.replace(/^#/, '');

function heritage(n) {
  const supers = [];
  for (const h of kids(kid(n, 'class_heritage'))) {
    if (h.type === 'extends_clause') { const v = field(h, 'value') || kids(h)[0]; const args = kids(field(h, 'type_arguments')).map(typeRef).filter(Boolean); if (v) supers.push({ n: fullName(v.text.replace(/\s+/g, '')), args }); }
    else if (h.type === 'implements_clause') for (const x of kids(h)) { const r = typeRef(x); if (r) supers.push(r); }
  }
  return supers;
}
const tparamsOf = n => kids(field(n, 'type_parameters')).map(p => (field(p, 'name') || kids(p)[0] || p).text);

function classDef(n, outer, nameAs) {
  const name = nameAs || field(n, 'name').text, decs = decoratorsOf(n);
  const t = { name, kind: 'class', line: line(outer), endLine: n.endPosition.row + 1, abstract: n.type === 'abstract_class_declaration', annotations: decs.map(d => d.split('.').pop()),
    supers: heritage(n), fields: [], methods: [], nested: [], tparams: tparamsOf(n) };
  const own = new Map(), addField = f => { if (own.has(f.n)) { const g = t.fields[own.get(f.n)]; if (!g.t && f.t) g.t = f.t; return; } own.set(f.n, t.fields.length); t.fields.push(f); };
  // React class components
  if (t.supers.some(s => /(^|\.)(Component|PureComponent)$/.test(s.n))) t.annotations.push('Component');
  for (const c of kids(field(n, 'body'))) {
    const mods = c.text.slice(0, 80);
    if (c.type === 'method_definition' || c.type === 'abstract_method_signature' || c.type === 'method_signature') {
      const nm = propName(field(c, 'name'));
      const f = fun(c, nm === 'constructor' ? '<init>' : nm, t, decoratorsOf(c), c);
      if (nm === 'constructor') { f.ctor = true; f.ret = null; for (const pp of f.paramProps || []) addField(pp); }
      if (/^\s*(public\s+|protected\s+|private\s+)?static\b/.test(mods)) f.isStatic = true;
      if (c.type !== 'method_definition' || /^\s*(public\s+|protected\s+)?abstract\b/.test(mods)) f.abstract = true;
      if (/^\s*(get|set)\s+[\w#$]/.test(mods.replace(/^\s*(public|protected|private|static)\s+/g, ''))) addField({ n: nm, t: f.ret ? { k: 'type', t: f.ret } : null, line: f.line, endLine: f.endLine, property: true });
      else t.methods.push(f);
      for (const s of f.selfFields || []) addField(s);
      delete f.selfFields; delete f.paramProps;
    } else if (c.type === 'public_field_definition' || c.type === 'field_definition') {
      const nm = propName(field(c, 'name') || field(c, 'property')), v = field(c, 'value'), ty = field(c, 'type'), fnN = wrappedFn(v);
      if (fnN) { const f = fun(fnN, nm, t, decoratorsOf(c), c); if (/\bstatic\b/.test(mods.split(/[=:(]/)[0])) f.isStatic = true; t.methods.push(f); for (const s of f.selfFields || []) addField(s); delete f.selfFields; delete f.paramProps; }
      else addField({ n: nm, t: ty ? { k: 'type', t: typeRef(ty) } : v ? expr(v, []) : null, line: line(c), endLine: c.endPosition.row + 1 });
    }
  }
  if (!t.methods.length && t.fields.length) { t.data = true; t.annotations.push('Data'); }
  return t;
}

function ifaceDef(n) {
  const t = { name: field(n, 'name').text, kind: 'interface', line: line(n), endLine: n.endPosition.row + 1, abstract: true, annotations: [],
    supers: kids(kid(n, 'extends_type_clause')).map(typeRef).filter(Boolean), fields: [], methods: [], nested: [], tparams: tparamsOf(n) };
  members(field(n, 'body'), t);
  if (!t.methods.length) { t.kind = 'class'; t.data = true; t.abstract = false; t.annotations.push('Data'); }   // a shape of data (props, DTOs)
  return t;
}
function members(body, t) {
  for (const c of kids(body)) {
    if (c.type === 'property_signature') {
      const ty = field(c, 'type'), r = typeRef(ty);
      // onSave: (o: Order) => void is a callback, not data
      if (ty && kids(ty)[0] && kids(ty)[0].type === 'function_type') continue;
      t.fields.push({ n: propName(field(c, 'name')), t: r ? { k: 'type', t: r } : null, line: line(c), endLine: c.endPosition.row + 1, opt: /\?\s*:/.test(c.text) });
    } else if (c.type === 'method_signature') { const f = fun(c, propName(field(c, 'name')), t, [], c); f.abstract = true; t.methods.push(f); delete f.selfFields; delete f.paramProps; }
  }
}
function aliasDef(n) {
  const v = field(n, 'value'), name = field(n, 'name').text;
  if (!v) return null;
  if (v.type === 'object_type') { const t = { name, kind: 'class', line: line(n), endLine: n.endPosition.row + 1, abstract: false, annotations: ['Data'], data: true, supers: [], fields: [], methods: [], nested: [], tparams: tparamsOf(n) };
    members(v, t); if (t.methods.length) { t.kind = 'interface'; t.abstract = true; t.data = false; t.annotations = []; } return t; }
  // type Status = 'open' | 'closed': an enum of its literals
  if (v.type === 'union_type' && kids(v).every(x => x.type === 'literal_type')) return { name, kind: 'enum', line: line(n), endLine: n.endPosition.row + 1, abstract: false, annotations: [], supers: [], fields: [], methods: [], nested: [], tparams: [], constants: kids(v).map(x => x.text.replace(/^['"`]|['"`]$/g, '')) };
  // any other alias (Entity<{ ... }>, A & { ... }, a union of objects, Pick<User, 'id'>): a data type, its fields from the
  // object types it is built from, the types it wraps or combines as its supertypes (so it can be found and its uses listed)
  const t = { name, kind: 'class', line: line(n), endLine: n.endPosition.row + 1, abstract: false, annotations: ['Data'], data: true, alias: true, supers: [], fields: [], methods: [], nested: [], tparams: tparamsOf(n) };
  const walkT = x => { if (!x) return;
    if (x.type === 'object_type') { members(x, t); return; }
    if (x.type === 'generic_type') { const r = typeRef(x); if (r) t.supers.push(r); for (const a of kids(field(x, 'type_arguments') || kids(x).find(k => k.type === 'type_arguments'))) walkT(a); return; }
    if (/^(type_identifier|nested_type_identifier)$/.test(x.type)) { const r = typeRef(x); if (r) t.supers.push(r); return; }
    if (/^(intersection_type|union_type|parenthesized_type|type_arguments)$/.test(x.type)) for (const k of kids(x)) walkT(k); };
  walkT(v);
  t.methods = []; t.supers = t.supers.filter(r => r && r.n && !/^(Partial|Required|Readonly|Record|Pick|Omit|Exclude|Extract|NonNullable|ReturnType|Parameters|Awaited|Array|Promise)$/.test(r.n));
  return t;
}
function enumDef(n) {
  const consts = [];
  for (const c of kids(field(n, 'body'))) { if (c.type === 'enum_assignment') consts.push(propName(field(c, 'name'))); else if (/property_identifier|identifier|string/.test(c.type)) consts.push(propName(c)); }
  return { name: field(n, 'name').text, kind: 'enum', line: line(n), endLine: n.endPosition.row + 1, abstract: false, annotations: [], supers: [], fields: [], methods: [], nested: [], tparams: [], constants: consts };
}

function patternNames(p, out = []) {
  if (!p) return out;
  if (p.type === 'identifier' || p.type === 'shorthand_property_identifier_pattern') out.push(p.text);
  else if (p.type === 'pair_pattern') patternNames(field(p, 'value'), out);
  else if (p.type === 'assignment_pattern' || p.type === 'object_assignment_pattern') patternNames(field(p, 'left') || kids(p)[0], out);
  else for (const c of kids(p)) patternNames(c, out);
  return out;
}

function params(ps) {
  const out = [], props = [];
  for (const p of kids(ps)) {
    if (!/^(required_parameter|optional_parameter|identifier|assignment_pattern|rest_pattern|object_pattern|array_pattern)$/.test(p.type)) continue;
    const pat = p.type === 'required_parameter' || p.type === 'optional_parameter' ? field(p, 'pattern') : p;
    const ty = field(p, 'type'), t = typeRef(ty);
    const vararg = !!pat && pat.type === 'rest_pattern', opt = p.type === 'optional_parameter' || !!field(p, 'value') || p.type === 'assignment_pattern';
    const n = !pat ? '_' : pat.type === 'identifier' ? pat.text : vararg ? (kids(pat)[0] || pat).text : pat.type === 'object_pattern' ? 'props' : pat.text.slice(0, 30);
    out.push({ n, t, opt, vararg, names: pat && pat.type !== 'identifier' ? patternNames(pat) : null });
    if (kid(p, 'accessibility_modifier') || /^\s*readonly\b/.test(p.text)) props.push({ n, t: t ? { k: 'type', t } : null, line: line(p), endLine: line(p) });
  }
  return { list: out, props };
}

// n: the function node (function_declaration, method_definition, arrow_function, function_expression, *_signature)
function fun(n, name, owner, decs, outer, declType) {
  const P = params(field(n, 'parameters') || (n.type === 'arrow_function' && field(n, 'parameter') ? { namedChildren: [field(n, 'parameter')] } : null));
  if (n.type === 'arrow_function' && !field(n, 'parameters') && field(n, 'parameter')) P.list = [{ n: field(n, 'parameter').text, t: null, opt: false, vararg: false }];
  let ret = typeRef(field(n, 'return_type'));
  // const f: React.FC<Props> = ... / const f: Handler = ...: the parameters' type comes from the declared type
  if (declType && P.list.length === 1 && !P.list[0].t) { const dt = typeRef(declType); if (dt && dt.args && dt.args[0] && /(^|\.)(FC|FunctionComponent|VFC|ComponentType)$/.test(dt.n)) P.list[0].t = dt.args[0]; }
  const body = field(n, 'body');
  const isPrivate = !!owner && (/^\s*private\b/.test(outer.text) || /^#/.test(field(n, 'name') ? field(n, 'name').text : ''));
  const fn = { name, line: line(n), endLine: n.endPosition.row + 1, ctor: false, params: P.list.map(({ names, ...p }) => p), ret, tparams: tparamsOf(n),
    abstract: false, stub: !body, isPrivate, isStatic: false, annotations: decs || [], calls: [], async: /^\s*(export\s+)?(default\s+)?async\b/.test(n.text), paramProps: P.props };
  fn.component = /^[A-Z]/.test(name) && !owner && !!body && hasJsx(body);
  if (fn.component) fn.annotations = [...fn.annotations, 'Component'];
  if (HOOK.test(name)) fn.annotations = [...fn.annotations, 'Hook'];
  const scope = new Map();
  for (const p of P.list) { if (p.names) for (const x of p.names) scope.set(x, null); else scope.set(p.n, p.t ? { k: 'type', t: p.t } : null); }
  // a component's props: destructured names typed from the Props interface are not known here; leave them untyped
  const sf = [];
  if (body) { if (body.type === 'statement_block' || body.type === 'class_body') walk(body, [scope], fn, null, owner ? sf : null); else walk(body, [scope], fn, null, owner ? sf : null); }
  if (!ret && body && body.type !== 'statement_block' && n.type === 'arrow_function') { const e = expr(body, [scope]); if (e && e.k !== 'call') fn.ret = e.k === 'type' ? e.t : null; else if (e) fn.ret = e; }
  fn.selfFields = sf;
  if (body && hasJsx(body)) { J.n = 0; try { const tree = jbody(n, 0); if (tree && tree.length) { fn.jsx = tree; fn.hooks = jhooks(n); } } catch { /* a shape we do not know: no render tree */ } }
  return fn;
}

const lookup = (scopes, n) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(n)) return scopes[i].get(n); return undefined; };

export function expr(n, scopes) {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': { const v = lookup(scopes, n.text); if (v !== undefined) return v;
      if (F && F.alias.has(n.text)) return { k: 'name', n: F.alias.get(n.text) };
      if (n.text === 'undefined') return { k: 'null' };
      return { k: 'name', n: n.text }; }
    case 'this': return { k: 'this' };
    case 'super': return { k: 'super' };
    case 'parenthesized_expression': case 'await_expression': case 'non_null_expression': case 'as_expression': case 'satisfies_expression': case 'type_assertion': {
      if ((n.type === 'as_expression' || n.type === 'satisfies_expression') && kids(n)[1]) { const r = typeRef(kids(n)[1]); if (r && r.n !== 'Object') return { k: 'type', t: r }; }
      return expr(kids(n)[0], scopes); }
    case 'string': case 'template_string': return { k: 'lit', t: 'String' };
    case 'number': return { k: 'lit', t: 'double' };
    case 'true': case 'false': return { k: 'lit', t: 'boolean' };
    case 'null': case 'undefined': return { k: 'null' };
    case 'array': { const e = expr(kids(n)[0], scopes); return { k: 'type', t: { n: 'List', args: e && e.k === 'type' ? [e.t] : [] } }; }
    case 'object': return { k: 'type', t: { n: 'Object', args: [] } };
    case 'member_expression': {
      const o = field(n, 'object'), a = field(n, 'property').text.replace(/^#/, '');
      const r = expr(o, scopes);
      if (r && r.k === 'this') return { k: 'name', n: a, own: true };
      if (r && r.k === 'name' && F && isModuleRef(r.n)) return { k: 'name', n: r.n + '.' + a };   // ns.member
      return { k: 'field', recv: r, n: a, text: n.text }; }
    case 'subscript_expression': return { k: 'elem', of: expr(field(n, 'object'), scopes) };
    case 'call_expression': return callExpr(n, scopes);
    case 'new_expression': { const c = field(n, 'constructor'); if (!c) return null; const r = typeRef(c.type === 'identifier' ? c : c); return r ? { k: 'type', t: { n: r.n, args: kids(field(n, 'type_arguments')).map(typeRef).filter(Boolean) } } : null; }
    case 'binary_expression': { const op = n.child(1) ? n.child(1).text : '';
      if (/^(==|===|!=|!==|<|>|<=|>=|instanceof|in)$/.test(op)) return { k: 'lit', t: 'boolean' };
      const l = expr(field(n, 'left'), scopes), r = expr(field(n, 'right'), scopes);
      if (op === '+') return { k: 'plus', a: l, b: r };
      if (op === '??' || op === '||') return l && l.k !== 'null' ? l : r;
      return l; }
    case 'unary_expression': return /^!/.test(n.text) ? { k: 'lit', t: 'boolean' } : /^typeof/.test(n.text) ? { k: 'lit', t: 'String' } : expr(field(n, 'argument'), scopes);
    case 'ternary_expression': { const a = expr(field(n, 'consequence'), scopes); return a && a.k !== 'null' ? a : expr(field(n, 'alternative'), scopes); }
    case 'arrow_function': case 'function_expression': case 'function': return { k: 'fn' };
    case 'assignment_expression': return expr(field(n, 'right'), scopes);
    default: return null;
  }
}
// a name that stands for a whole module (import * as api), or a member of one
const isModuleRef = n => { for (const a of F.ns) { const p = F.alias.get(a); if (n === p || n.startsWith(p + '.')) return true; } return false; };

function callExpr(n, scopes) {
  const f = field(n, 'function'), args = argList(field(n, 'arguments'));
  if (!f) return null;
  if (f.type === 'super') return { k: 'call', recv: { k: 'super' }, n: '<init>', argc: args.length, args: [], superCtor: true };
  if (f.type === 'member_expression') {
    const o = field(f, 'object'), name = field(f, 'property').text.replace(/^#/, '');
    const recv = expr(o, scopes);
    return { k: 'call', recv, n: name, argc: args.length, args: args.map(a => expr(a, scopes)) };
  }
  if (f.type === 'identifier') {
    const nm = f.text, local = lookup(scopes, nm);
    if (local !== undefined) return { k: 'call', recv: null, n: nm, argc: args.length, args: [], local: true };
    if (/^(String|Number|Boolean)$/.test(nm)) return { k: 'lit', t: nm === 'String' ? 'String' : nm === 'Number' ? 'double' : 'boolean' };
    if (/^(parseInt|parseFloat)$/.test(nm)) return { k: 'lit', t: 'double' };
    return { k: 'call', recv: null, n: nm, argc: args.length, args: args.map(a => expr(a, scopes)) };
  }
  if (f.type === 'call_expression') return { k: 'call', recv: null, n: '(...)', argc: args.length, args: [], local: true };   // connect(...)(X), curried calls
  return null;
}
const argList = a => kids(a).filter(c => c.type !== 'comment').map(c => c.type === 'spread_element' ? kids(c)[0] : c).filter(Boolean);

function via(n) {
  const p = n.parent;
  if (p && p.type === 'arguments' && p.parent && p.parent.type === 'call_expression') { const f = field(p.parent, 'function'); return f ? { name: f.text.replace(/\s+/g, '').split('.').pop(), text: f.text.replace(/\s+/g, '') + '(...)' } : null; }
  if (p && p.type === 'jsx_expression' && p.parent && p.parent.type === 'jsx_attribute') { const a = kids(p.parent)[0]; return a ? { name: a.text, text: a.text, jsx: true } : null; }
  return null;
}

function walk(n, scopes, fn, ctx, selfFields) {
  if (!n) return;
  switch (n.type) {
    case 'function_declaration': case 'generator_function_declaration': case 'class_declaration': case 'arrow_function': case 'function_expression': case 'function': {
      if (n.type === 'class_declaration') return;
      // a function inside the function: its calls happen when it runs (an event handler, an effect, a callback): shown as a group
      const nm = field(n, 'name') ? field(n, 'name').text : n.parent && n.parent.type === 'variable_declarator' ? field(n.parent, 'name').text : null;
      const P = params(field(n, 'parameters')), s = new Map();
      for (const p of P.list) { if (p.names) for (const x of p.names) s.set(x, null); else s.set(p.n, p.t ? { k: 'type', t: p.t } : null); }
      if (field(n, 'parameter')) s.set(field(n, 'parameter').text, null);
      if (nm && n.type === 'function_declaration') scopes[0].set(nm, { k: 'fn' });
      const v = via(n);
      const c2 = v && LIB_FN.test(v.name) ? ctx
        : v ? (ctx || { kind: 'lambda', via: v.text, label: v.jsx ? `${v.name} handler` : `function passed to ${v.text}` })
        : nm ? (ctx || { kind: 'lambda', via: null, label: `inner function ${nm}()` }) : ctx;
      walk(field(n, 'body'), [...scopes, s], fn, c2, selfFields);
      return; }
    case 'variable_declarator': {
      const nameN = field(n, 'name'), v = field(n, 'value'), ty = field(n, 'type');
      if (nameN && nameN.type === 'identifier' && isFnNode(v)) scopes[0].set(nameN.text, { k: 'fn' });
      if (v) walk(v, scopes, fn, ctx, selfFields);
      const top = scopes[scopes.length - 1];
      if (nameN && nameN.type === 'identifier') { const val = ty ? { k: 'type', t: typeRef(ty) } : isFnNode(v) ? { k: 'fn' } : v ? expr(v, scopes) : null; top.set(nameN.text, val); }
      else if (nameN) {   // const [n, setN] = useState(...) / const { a, b } = obj
        const src = v ? expr(v, scopes) : null;
        for (const x of patternNames(nameN)) top.set(x, nameN.type === 'array_pattern' ? null : src && src.k !== 'call' ? { k: 'field', recv: src, n: x, text: x } : null);
      }
      return; }
    case 'assignment_expression': case 'augmented_assignment_expression': {
      const left = field(n, 'left'), right = field(n, 'right');
      if (right) walk(right, scopes, fn, ctx, selfFields);
      if (left && left.type === 'member_expression' && selfFields) {
        const o = field(left, 'object');
        if (o && o.type === 'this') selfFields.push({ n: field(left, 'property').text.replace(/^#/, ''), t: expr(right, scopes), line: line(n), endLine: n.endPosition.row + 1 });
        else walk(left, scopes, fn, ctx, selfFields);
      } else if (left && left.type === 'identifier' && n.type === 'assignment_expression') { const val = expr(right, scopes); for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(left.text)) { if (val) scopes[i].set(left.text, val); break; } }
      else if (left) walk(left, scopes, fn, ctx, selfFields);
      return; }
    case 'for_in_statement': {
      const left = field(n, 'left'), right = field(n, 'right'), body = field(n, 'body');
      walk(right, scopes, fn, ctx, selfFields);
      const of = /\bof\b/.test(n.text.slice(0, right ? right.startIndex - n.startIndex : 40));
      const el = of ? { k: 'elem', of: expr(right, scopes) } : { k: 'lit', t: 'String' };
      for (const x of patternNames(left)) scopes[0].set(x, left && left.type === 'identifier' ? el : null);
      walk(body, scopes, fn, ctx, selfFields);
      return; }
    case 'catch_clause': { const p = field(n, 'parameter'); for (const x of patternNames(p)) scopes[0].set(x, null); walk(field(n, 'body'), scopes, fn, ctx, selfFields); return; }
    case 'call_expression': {
      const f = field(n, 'function');
      if (f && f.type === 'member_expression') walk(field(f, 'object'), scopes, fn, ctx, selfFields);
      else if (f && f.type !== 'identifier') walk(f, scopes, fn, ctx, selfFields);
      for (const a of kids(field(n, 'arguments'))) walk(a, scopes, fn, ctx, selfFields);
      const e = callExpr(n, scopes);
      if (!e || e.k !== 'call' || e.local) return;
      if (e.superCtor) { fn.calls.push({ line: line(n), n: '<init>', argc: e.argc, recv: { k: 'super' }, args: [], text: argsText(field(n, 'arguments')), ctx, superCtor: true }); return; }
      const nameN = f && f.type === 'member_expression' ? field(f, 'property') : f;
      fn.calls.push({ line: line(nameN || n), n: e.n, argc: e.argc, recv: e.recv, args: e.args, text: argsText(field(n, 'arguments')), ctx });
      return; }
    case 'new_expression': {
      for (const a of kids(field(n, 'arguments'))) walk(a, scopes, fn, ctx, selfFields);
      const c = field(n, 'constructor'); const r = c && /identifier|member_expression/.test(c.type) ? typeRef(c) : null;
      if (r && !/^(Error|TypeError|RangeError|Date|Map|Set|URL|URLSearchParams|Promise|RegExp|FormData|Headers|AbortController|Array|Object|WeakMap|WeakSet)$/.test(r.n))
        fn.calls.push({ line: line(n), n: '<init>', argc: kids(field(n, 'arguments')).length, recv: { k: 'type', t: r, static: true }, args: [], text: argsText(field(n, 'arguments')), ctx, ctor: true });
      return; }
    case 'jsx_self_closing_element': case 'jsx_opening_element': {
      // <OrderCard order={o} />: rendering a component runs it
      const nm = field(n, 'name');
      for (const c of kids(n)) if (c !== nm && c.id !== (nm && nm.id)) walk(c, scopes, fn, ctx, selfFields);
      if (!nm) return;
      const t = nm.text.replace(/\s+/g, '');
      if (!/^[A-Z]/.test(t.split('.').pop()) || /^(React\.)?(Fragment|StrictMode|Suspense|Profiler)$/.test(t)) return;
      const attrs = kids(n).filter(c => c.type === 'jsx_attribute').map(a => a.text.replace(/\s+/g, ' ')).join(' ');
      const text = attrs.length > 120 ? attrs.slice(0, 117) + '...' : attrs;
      if (nm.type === 'member_expression') { const o = field(nm, 'object'), p = field(nm, 'property'); fn.calls.push({ line: line(n), n: p.text, argc: -1, recv: expr(o, scopes), args: [], text, ctx, jsx: true }); }
      else if (lookup(scopes, t) === undefined) fn.calls.push({ line: line(n), n: t, argc: -1, recv: null, args: [], text, ctx, jsx: true });
      return; }
  }
  for (const c of kids(n)) walk(c, scopes, fn, ctx, selfFields);
}

export function argsText(n) {
  if (!n) return '';
  const parts = kids(n).filter(c => c.type !== 'comment').map(a => /^(arrow_function|function_expression)$/.test(a.type) ? (field(a, 'parameters') ? field(a, 'parameters').text : '') + ' => { ... }' : a.text.replace(/\s+/g, ' '));
  let s = parts.join(', ');
  if (s.length > 600) s = s.slice(0, 597) + '...';
  return s;
}

// After every file is read: default imports and re-exports (barrel index files, export { x } from) point at where things are defined.
export function link(models) {
  const byMod = new Map(); for (const m of models) byMod.set(m.pkg, m);
  const defined = m => new Set([...m.fns.map(f => f.name), ...m.types.map(t => t.name), ...m.props.map(p => p.n)]);
  const defs = new Map(models.map(m => [m.pkg, defined(m)]));
  // module + exported name -> the full name of the definition (follows re-exports, at most 8 hops)
  function where(mod, name, hops = 0, seen = new Set()) {
    const key = mod + '|' + name; if (hops > 8 || seen.has(key)) return null; seen.add(key);
    const m = byMod.get(mod); if (!m) return null;
    if (name === 'default' && m.defaultName) name = m.defaultName;
    if (name !== 'default' && defs.get(mod).has(name)) return mod + '.' + name;
    for (const r of m.reexports) {
      if (r.local && r.name === name) return where(mod, r.local, hops + 1, seen);
      if (r.name === name && r.ns) return r.from;
      if (r.name === name && r.as) return where(r.from, r.as, hops + 1, seen);
    }
    // imported and passed on: import { X } from './x'; export { X }   or  export default X  (X imported)
    for (const im of m.imports) if (im.alias === name && typeof im.module === 'string' && byMod.has(im.module)) return where(im.module, im.dflt ? 'default' : im.path.slice(im.module.length + 1), hops + 1, seen);
    if (name !== 'default') for (const r of m.reexports) if (r.star) { const w = where(r.from, name, hops + 1, seen); if (w) return w; }
    return null;
  }
  for (const m of models) {
    const moved = new Map();   // the name an import was read as -> where it is defined
    for (const im of m.imports) {
      if (typeof im.module !== 'string' || !byMod.has(im.module)) continue;
      const w = where(im.module, im.dflt ? 'default' : im.path.slice(im.module.length + 1));
      if (w && w !== im.path) { moved.set(im.path, w); im.path = w; }
    }
    // namespace imports of barrels (import * as api from './api'): api.x is wherever x is defined
    const nsMods = m.imports.filter(im => im.module === true && byMod.has(im.path)).map(im => im.path);
    const fix = n => { if (typeof n !== 'string') return n; if (moved.has(n)) return moved.get(n);
      for (const [a, b] of moved) if (n.startsWith(a + '.')) return b + n.slice(a.length);
      for (const ns of nsMods) if (n.startsWith(ns + '.')) { const rest = n.slice(ns.length + 1), head = rest.split('.')[0]; if (!defs.get(ns).has(head)) { const w = where(ns, head); if (w) return w + rest.slice(head.length); } }
      return n; };
    (function deep(x, d) {
      if (!x || typeof x !== 'object' || d > 40) return;
      if (Array.isArray(x)) { for (const y of x) deep(y, d + 1); return; }
      if (typeof x.n === 'string' && x.n.includes('.')) x.n = fix(x.n);
      for (const k in x) if (k !== 'imports' && x[k] && typeof x[k] === 'object') deep(x[k], d + 1);
    })({ fns: m.fns, types: m.types, props: m.props }, 0);
    // calls on a barrel namespace: api.save() -> the module that defines save
    for (const fn of [...m.fns, ...m.types.flatMap(t => t.methods)]) for (const c of fn.calls) {
      if (c.recv && c.recv.k === 'name' && byMod.has(c.recv.n) && !defs.get(c.recv.n).has(c.n)) { const w = where(c.recv.n, c.n); if (w) { const i = w.lastIndexOf('.'); c.recv = { k: 'name', n: w.slice(0, i) }; } }
    }
  }
}
