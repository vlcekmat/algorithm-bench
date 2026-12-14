// C++ frontend: tree-sitter syntax tree (tree-sitter-cpp) -> file model, the same model as Java, Kotlin and Python.
// Namespaces are the "package" of what they hold, written with dots (shop::svc::OrderService -> shop.svc.OrderService).
// A class is usually declared in a header and its methods defined in a .cpp file (void OrderService::save(...) { }):
// the frontend keeps those definitions apart (fm.defs) and link() joins them to their declarations once every file
// is read, so a method's body, line and file are where it is defined. Free functions sit on one type per namespace
// (and, outside any namespace, one per file), like Kotlin top-level functions.
// Types come from declarations (const Order& o, std::unique_ptr<Mailer> m), auto from the value, new / make_unique.
// Only virtual methods (virtual, override, = 0, or overriding a virtual one) dispatch to subclasses.

const line = n => n.startPosition.row + 1;
const endLine = n => n.endPosition.row + 1;
const kids = n => n ? n.namedChildren : [];
const kid = (n, ...types) => kids(n).find(c => types.includes(c.type)) || null;
const field = (n, f) => n ? n.childForFieldName(f) : null;
const dots = s => String(s).replace(/\s+/g, '').replace(/^::/, '').replace(/::/g, '.');
// a name without its template arguments: std::vector<int> -> std::vector
const bare = s => { s = String(s); let out = '', d = 0; for (const ch of s) { if (ch === '<') d++; else if (ch === '>') d = Math.max(0, d - 1); else if (!d) out += ch; } return out.trim(); };

const LIST = /^(vector|list|deque|array|forward_list|span|initializer_list|stack|queue|priority_queue|valarray|QList|QVector|QStringList|TArray)$/;
const SET = /^(set|unordered_set|multiset|unordered_multiset|flat_set|QSet|TSet)$/;
const MAP = /^(map|unordered_map|multimap|unordered_multimap|flat_map|QMap|QHash|TMap)$/;
const UNWRAP = /^(unique_ptr|shared_ptr|weak_ptr|optional|reference_wrapper|atomic|observer_ptr|not_null|owner|QSharedPointer|QPointer|QScopedPointer|TSharedPtr|TUniquePtr|TObjectPtr|Ref|RefPtr|ComPtr|scoped_ptr|intrusive_ptr)$/;
const STRING = /^(string|wstring|u8string|u16string|u32string|string_view|wstring_view|QString|FString|basic_string)$/;
const PRIM = { int: 'int', short: 'short', long: 'long', unsigned: 'int', signed: 'int', size_t: 'long', ssize_t: 'long', ptrdiff_t: 'long', int8_t: 'byte', uint8_t: 'byte',
  int16_t: 'short', uint16_t: 'short', int32_t: 'int', uint32_t: 'int', int64_t: 'long', uint64_t: 'long', intptr_t: 'long', uintptr_t: 'long',
  double: 'double', float: 'float', bool: 'boolean', char: 'char', wchar_t: 'char', char8_t: 'char', char16_t: 'char', char32_t: 'char', void: 'void', byte: 'byte' };
const MAKE = /^(make_unique|make_shared|allocate_shared|make_optional|MakeShared|MakeUnique)$/;
const CASTS = /^(static_cast|dynamic_cast|reinterpret_cast|const_cast|static_pointer_cast|dynamic_pointer_cast|bit_cast|qobject_cast|Cast|CastChecked)$/;

// ---- macros ----
// tree-sitter does not run the preprocessor, so the macros projects put around declarations (export macros,
// thread-safety annotations, Qt and Unreal markers) break the parse. They are blanked out with spaces of the
// same length before parsing, so every line and column stays where it was.
const blank = m => m.replace(/[^\n]/g, ' ');
const EXPORT = /^(?:[A-Z][A-Z0-9]*_)+(?:EXPORT|EXPORTS|API|DLL|EXTERN|PUBLIC|LOCAL|VISIBLE|HIDDEN|INLINE|FORCEINLINE|NODISCARD|DEPRECATED|ALWAYS_INLINE|NOINLINE|PACKED|ALIGNED|ATTRIBUTE|CONSTEXPR|NOEXCEPT|FINAL)$|^(?:Q_DECL_\w+|Q_CORE_EXPORT|Q_GUI_EXPORT|Q_WIDGETS_EXPORT|DLLEXPORT|DLLIMPORT|FORCEINLINE|EXPORT|API|CALLBACK|WINAPI|APIENTRY|__declspec|__attribute__|__forceinline|__cdecl|__stdcall)$/;
// a declaration's type and nothing more (the specifiers taken out): float, std::size_t, Foo<int>
const DECL_SPEC = /\b(static|constexpr|consteval|constinit|const|inline|extern|volatile|mutable|thread_local|register|unsigned|signed|long|short)\b/g;
const TYPE_ONLY = /^\s*(?:[\w:]+(?:\s*<[^;{}()]*>)?)?\s*$/;
const KEYWORD_BEFORE = /\b(return|case|throw|co_return|co_yield|else|sizeof|alignof|new|delete|typename|goto|using|namespace|define|ifdef|ifndef|if|elif|undef|defined|enum|class|struct|union|operator|template|decltype|static_assert|default)\s*$/;
const MARKER = /^(Q_OBJECT|Q_GADGET|Q_NAMESPACE|Q_ENUM_NS|GENERATED_\w+|[A-Z0-9_]*(DECLARE|DEFINE|IMPLEMENT|DISALLOW)[A-Z0-9_]*)$/;
export function prepare(text) {
  let s = String(text);
  const inPreproc = (str, at) => /^\s*#/.test(str.slice(str.lastIndexOf('\n', at - 1) + 1, at + 1));
  // class LEVELDB_EXPORT DB / struct ABSL_MUST_USE_RESULT X: a capitals-only word between class and the name
  s = s.replace(/\b(class|struct|union)(\s+)([A-Z][A-Z0-9_]{2,})(\s*(?:\([^()\n]*\))?)(?=\s+[A-Za-z_]\w*\s*(?:final\b|:|\{|<|;|$))/gm, (m, k, w, mac, rest, at, str) => inPreproc(str, at) ? m : k + w + blank(mac + rest));
  // export / visibility macros in front of a declaration: LEVELDB_EXPORT Status DestroyDB(...)
  s = s.replace(/(^|[\s;{}(])((?:[A-Z][A-Z0-9_]+|__declspec|__attribute__))(\s*\((?:[^()\n]|\([^()\n]*\))*\))?(?=\s)/gm, (m, pre, mac, args, at, str) => EXPORT.test(mac) && !inPreproc(str, at + pre.length) ? pre + blank(mac + (args || '')) : m);
  // trailing annotations: void f() EXCLUSIVE_LOCKS_REQUIRED(mutex_);  int x_ GUARDED_BY(mu);
  s = s.replace(/([)\w\]>])([ \t]+)([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)([ \t]*\((?:[^()\n]|\([^()\n]*\))*\))?(?=[ \t]*(?:;|\{|=|:(?!:)|,|const\b|override\b|final\b|noexcept\b|->|[A-Z][A-Z0-9]*_[A-Z0-9_]+|\/\/|\/\*|$))/gm,
    (m, pre, ws, mac, args, at, str) => {
      if (/^(NULL|TRUE|FALSE|EOF)$/.test(mac) || inPreproc(str, at)) return m;
      const lineStart = str.lastIndexOf('\n', at) + 1, head = str.slice(lineStart, at + 1);
      if (KEYWORD_BEFORE.test(head) || !/[\w)\]>]\s*$/.test(head) || /^\s*[\w:]+$/.test(head) && !args) return m;   // return FOO_BAR; / case A_B: / a lone word
      // static constexpr float SPRITE_HEADROOM = 16.f; / void f(int MAX_N): after a bare type it is the name being declared
      if (!args && pre !== ')' && TYPE_ONLY.test(head.split(/[(;{},]/).pop().replace(DECL_SPEC, ' '))) return m;
      return pre + ws + blank(mac + (args || '')); });
  // the same annotation on a line of its own:  Status Recover(VersionEdit* edit)\n      EXCLUSIVE_LOCKS_REQUIRED(mutex_);
  s = s.replace(/^([ \t]*)([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?:[ \t]*\((?:[^()\n]|\([^()\n]*\))*\))?)(?=[ \t]*(?:;|\{|const\b|override\b|$))/gm, (m, a, mac, at, str) => {
    const before = str.slice(0, at).replace(/\s+$/, ''); return /[)\w>\]]$/.test(before) && !/^\s*#/.test(before.slice(before.lastIndexOf('\n') + 1)) && !/[;{}:,]$/.test(before) ? a + blank(mac) : m; });
  s = s.replace(/\b(__attribute__|__declspec)\s*\(\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\)/g, m => blank(m)).replace(/\b__declspec\s*\([^()]*\)/g, m => blank(m));
  // a line that is only a macro: Q_OBJECT, GENERATED_BODY(), UCLASS(Blueprintable), DISALLOW_COPY(Foo) without ;
  s = s.replace(/^([ \t]*)([A-Z][A-Z0-9_]{2,})([ \t]*\((?:[^()\n]|\([^()\n]*\))*\))?([ \t]*)$/gm, (m, a, mac, args, b) => args || MARKER.test(mac) ? a + blank(mac + (args || '')) + b : m);
  // Qt sections: signals: / public slots: / Q_SIGNALS:
  s = s.replace(/^(\s*)(signals|Q_SIGNALS)(\s*:)/gm, (m, a, w, c) => a + 'public' + ' '.repeat(w.length - 6) + c)
       .replace(/\b(public|protected|private)(\s+)(slots|Q_SLOTS)(\s*:)/g, (m, acc, ws, sl, c) => acc + ws + blank(sl) + c);
  return s;
}

// ---- types ----
// a type as written (the type node, plus the declarator for arrays) -> { n, args }
export function typeRef(n, decl) {
  let r = typeRef0(n);
  if (r && decl && arrayDecl(decl)) r = { n: 'List', args: [r] };
  return r;
}
function typeRef0(n) {
  if (!n) return null;
  switch (n.type) {
    case 'type_descriptor': return typeRef0(field(n, 'type'));
    case 'primitive_type': return { n: PRIM[n.text] || n.text, args: [] };
    case 'sized_type_specifier': return { n: /long/.test(n.text) ? 'long' : /short/.test(n.text) ? 'short' : /char/.test(n.text) ? 'char' : 'int', args: [] };
    case 'placeholder_type_specifier': case 'auto': case 'decltype': return null;
    case 'type_identifier': case 'identifier': case 'namespace_identifier': return named(n.text, []);
    case 'template_type': { const nm = field(n, 'name'); return named(nm ? nm.text : bare(n.text), targs(field(n, 'arguments'))); }
    case 'qualified_identifier': case 'nested_namespace_specifier': {
      // std::vector<Order> -> scope std, name template_type vector<Order>
      let inner = n, scope = [];
      while (inner && inner.type === 'qualified_identifier') { const s = field(inner, 'scope'); if (s) scope.push(bare(s.text)); inner = field(inner, 'name'); }
      if (!inner) return named(dots(bare(n.text)), []);
      const base = inner.type === 'template_type' ? field(inner, 'name').text : bare(inner.text);
      return named(dots([...scope, base].join('::')), inner.type === 'template_type' ? targs(field(inner, 'arguments')) : []); }
    case 'struct_specifier': case 'class_specifier': case 'union_specifier': case 'enum_specifier': { const nm = field(n, 'name'); return nm ? named(bare(nm.text), []) : null; }
    case 'dependent_type': return typeRef0(kids(n)[0]);
    default: return { n: dots(bare(n.text.replace(/\b(const|volatile|typename|struct|class|enum|mutable)\b/g, ''))), args: [] };
  }
}
const targs = a => kids(a).map(x => x.type === 'type_descriptor' ? typeRef(field(x, 'type')) : null).filter(Boolean);
function named(full, args) {
  const name = dots(full), last = name.split('.').pop(), std = /^(std\.)/.test(name) || !name.includes('.');
  if (PRIM[name]) return { n: PRIM[name], args: [] };
  if (std || /^(Q|T|F)/.test(last)) {
    if (STRING.test(last)) return { n: 'String', args: [] };
    if (UNWRAP.test(last)) return args[0] || { n: 'std.' + last, args: [] };   // std::optional x = ... (deduced): a library type
    if (LIST.test(last)) return { n: 'List', args: args.slice(0, 1) };
    if (SET.test(last)) return { n: 'Set', args: args.slice(0, 1) };
    if (MAP.test(last)) return { n: 'Map', args: args.slice(0, 2) };
    if (last === 'function') return { n: 'Function', args: [] };
  }
  return { n: name, args };
}
// a declarator down to its name: int *x[3] = ..., Order& o, void (*f)(int), Foo::bar(int) const
export function unwrap(d) {
  let fdecl = null, array = false;
  for (let i = 0; d && i < 20; i++) {
    switch (d.type) {
      case 'function_declarator': if (!fdecl) fdecl = d; d = field(d, 'declarator'); continue;
      case 'array_declarator': array = true; d = field(d, 'declarator'); continue;
      case 'pointer_declarator': case 'reference_declarator': case 'init_declarator': case 'attributed_declarator': case 'parenthesized_declarator':
        d = field(d, 'declarator') || kids(d).find(c => /declarator|identifier|destructor_name|operator_name|template_function/.test(c.type)); continue;
    }
    return { name: d, fdecl, array };
  }
  return { name: d, fdecl, array };
}
const arrayDecl = d => unwrap(d).array;
const declName = d => { const u = unwrap(d); return u.name ? bare(u.name.text) : null; };

const params = fdecl => {
  const out = [];
  for (const p of kids(field(fdecl, 'parameters'))) {
    if (p.type === 'variadic_parameter' || p.type === 'variadic_parameter_declaration') { const d = field(p, 'declarator'); out.push({ n: d ? declName(d) || '...' : '...', t: typeRef(field(p, 'type')), vararg: true }); continue; }
    if (!/parameter_declaration/.test(p.type)) continue;
    const d = field(p, 'declarator'), ty = typeRef(field(p, 'type'), d);
    if (ty && ty.n === 'void' && !d) continue;   // f(void)
    out.push({ n: d ? declName(d) || '_' : '_', t: ty, opt: p.type === 'optional_parameter_declaration' });
  }
  return out;
};
const tparams = tpl => tpl ? kids(field(tpl, 'parameters')).map(p => { const id = kid(p, 'type_identifier', 'identifier') || (field(p, 'declarator') && unwrap(field(p, 'declarator')).name); return id ? id.text : null; }).filter(Boolean) : [];
// the whole text before the declarator: where virtual / static / inline live
const before = (n, d) => d ? n.text.slice(0, d.startIndex - n.startIndex) : n.text;
const hasWord = (s, w) => new RegExp(`(^|[\\s\\]])${w}(\\s|$)`).test(s);

// ---- the file ----
let F = null;
export function extract(tree, path) {
  const fm = { path, lang: 'cpp', pkg: '', imports: [], types: [], fns: [], defs: [], props: [], includes: [] };
  F = { fm };
  try { for (const c of kids(tree.rootNode)) top(c, '', null); } finally { F = null; }
  return fm;
}

function top(c, ns, tpl) {
  const fm = F.fm;
  switch (c.type) {
    case 'preproc_include': { const p = field(c, 'path'); if (p) fm.includes.push(p.text.replace(/^["<]|[">]$/g, '')); return; }
    case 'preproc_ifdef': case 'preproc_if': case 'preproc_else': case 'preproc_elif': case 'preproc_elifdef': case 'linkage_specification': case 'declaration_list':
      for (const k of kids(c.type === 'linkage_specification' ? field(c, 'body') || c : c)) top(k, ns, null); return;
    case 'namespace_definition': {
      const nm = field(c, 'name'), inner = nm ? (ns ? ns + '.' : '') + dots(nm.text).replace(/\binline\./g, '') : ns;   // namespace {} (anonymous) keeps the outer one
      for (const k of kids(field(c, 'body'))) top(k, inner, null); return; }
    case 'template_declaration': { const inner = kids(c).find(k => k.type !== 'template_parameter_list'); if (inner) top(inner, ns, c); return; }
    case 'using_declaration': {
      const target = kids(c).find(k => /identifier/.test(k.type)); if (!target) return;
      if (/^using\s+namespace\b/.test(c.text)) fm.imports.push({ path: dots(target.text), alias: null, star: true, ns, cpp: true });
      else { const p = dots(target.text); fm.imports.push({ path: p, alias: p.split('.').pop(), star: false, ns, cpp: true }); }
      return; }
    case 'namespace_alias_definition': { const nm = field(c, 'name') || kids(c)[0], to = kids(c)[1]; if (nm && to) fm.imports.push({ path: dots(to.text), alias: nm.text, star: false, nsAlias: true, ns, cpp: true }); return; }
    case 'alias_declaration': { const nm = field(c, 'name'), ty = typeRef(field(c, 'type')); if (nm && ty) fm.imports.push({ path: ty.n, alias: nm.text, star: false, ns, cpp: true, typedef: ty }); return; }
    case 'type_definition': { const ty = field(c, 'type'), d = field(c, 'declarator');
      if (ty && /specifier$/.test(ty.type) && field(ty, 'body')) { const t = typeDecl(ty, ns, null, tpl, d ? declName(d) : null); if (t) fm.types.push(t); return; }
      const r = typeRef(ty); if (d && r) fm.imports.push({ path: r.n, alias: declName(d), star: false, ns, cpp: true, typedef: r }); return; }
    case 'class_specifier': case 'struct_specifier': case 'union_specifier': case 'enum_specifier': { const t = typeDecl(c, ns, null, tpl); if (t) fm.types.push(t); return; }
    case 'function_definition': fnDef(c, ns, tpl); return;
    case 'declaration': {
      const ty = field(c, 'type');
      if (ty && /^(class|struct|union|enum)_specifier$/.test(ty.type) && field(ty, 'body')) { const t = typeDecl(ty, ns, null, tpl); if (t) fm.types.push(t); }
      for (const d of declarators(c)) {
        const u = unwrap(d);
        if (u.fdecl) {   // a function declared here, defined elsewhere (or never: an extern library function)
          const nm = u.name; if (!nm || nm.type === 'qualified_identifier') continue;
          const fn = proto(c, d, u, tpl, null); fn.pkg = ns; fm.fns.push(fn);
        } else if (u.name && /identifier/.test(u.name.type) && !/^\s*extern\b/.test(c.text)) {
          const v = field(d, 'value');
          fm.props.push({ n: u.name.text, t: ty && ty.type !== 'placeholder_type_specifier' ? { k: 'type', t: typeRef(ty, d) } : v ? expr(v, []) : null, line: line(c), endLine: endLine(c), ns });
        }
      }
      return; }
  }
}
const declarators = c => { const out = []; for (let i = 0; i < c.childCount; i++) if (c.fieldNameForChild(i) === 'declarator') out.push(c.child(i)); return out; };

function typeDecl(n, ns, outer, tpl, typedefName) {
  const nameN = field(n, 'name'), body = field(n, 'body');
  const name = nameN ? bare(nameN.text).split('::').pop() : typedefName;
  if (!name || !body) return null;
  const isStruct = n.type === 'struct_specifier' || n.type === 'union_specifier';
  if (n.type === 'enum_specifier') {
    return { name, kind: 'enum', pkg: ns, line: line(n), endLine: endLine(n), abstract: false, annotations: [], supers: [], fields: [], methods: [], nested: [], tparams: [],
      constants: kids(body).filter(e => e.type === 'enumerator').map(e => (field(e, 'name') || e).text) };
  }
  const t = { name, kind: isStruct ? 'struct' : 'class', pkg: ns, line: line(n), endLine: endLine(n), abstract: false, annotations: isStruct ? ['struct'] : [], supers: [], fields: [], methods: [], nested: [], tparams: tparams(tpl) };
  const bases = kid(n, 'base_class_clause');
  for (const b of kids(bases)) if (b.type !== 'access_specifier') { const r = typeRef(b); if (r) t.supers.push(r); }
  let access = isStruct ? 'public' : 'private';
  for (const m of kids(body)) {
    if (m.type === 'access_specifier') { access = m.text.replace(/:$/, '').trim(); continue; }
    member(m, t, access, null);
  }
  // a class of pure virtual methods only is an interface; one with any = 0 is abstract
  const real = t.methods.filter(m => !m.ctor);
  if (real.some(m => m.abstract)) t.abstract = true;
  if (!t.fields.length && real.length && real.every(m => m.abstract)) t.kind = 'interface';
  // a plain struct (fields, maybe constructors and accessors) holds data
  if (t.fields.length && t.methods.every(m => m.ctor || /^(get|set|is|has|operator)/.test(m.name) || m.isStatic)) t.data = true;
  return t;
}

function member(m, t, access, tpl) {
  switch (m.type) {
    case 'template_declaration': { const inner = kids(m).find(k => k.type !== 'template_parameter_list'); if (inner) member(inner, t, access, m); return; }
    case 'preproc_ifdef': case 'preproc_if': case 'preproc_else': case 'preproc_elif': for (const k of kids(m)) member(k, t, access, tpl); return;
    case 'function_definition': {
      const d = field(m, 'declarator'), u = unwrap(d); if (!u.name || u.name.type === 'destructor_name') return;
      if (/=\s*delete\s*;?$/.test(m.text)) return;
      const fn = proto(m, d, u, tpl, t); fn.access = access; fn.isPrivate = access === 'private';
      body(m, fn, t); t.methods.push(fn); return; }
    case 'field_declaration': case 'declaration': {
      const ty = field(m, 'type');
      if (ty && /^(class|struct|union|enum)_specifier$/.test(ty.type) && field(ty, 'body')) { const x = typeDecl(ty, t.pkg, t, null); if (x) t.nested.push(x); }
      for (const d of declarators(m)) {
        const u = unwrap(d); if (!u.name) continue;
        if (u.fdecl) {
          if (u.name.type === 'destructor_name' || /=\s*delete\s*;?$/.test(m.text)) continue;
          const fn = proto(m, d, u, tpl, t); fn.access = access; fn.isPrivate = access === 'private';
          // = 0: pure virtual
          const dv = field(m, 'default_value'); if (dv && dv.text.trim() === '0') { fn.abstract = true; fn.cppVirtual = true; }
          t.methods.push(fn);
        } else if (/identifier/.test(u.name.type)) {
          t.fields.push({ n: u.name.text, t: ty && ty.type !== 'placeholder_type_specifier' ? { k: 'type', t: typeRef(ty, d) } : null, isStatic: hasWord(before(m, d), 'static'), line: line(m), endLine: endLine(m), access });
        }
      }
      return; }
    case 'class_specifier': case 'struct_specifier': case 'union_specifier': case 'enum_specifier': { const x = typeDecl(m, t.pkg, t, tpl); if (x) t.nested.push(x); return; }
    case 'friend_declaration': case 'using_declaration': case 'alias_declaration': case 'static_assert_declaration': return;
  }
}

// a function's signature: from a definition (with body) or a declaration (without)
function proto(n, d, u, tpl, owner) {
  const pre = before(n, d), nm = u.name, raw = nm.type === 'qualified_identifier' ? qualParts(nm) : { scope: [], name: bare(nm.text) };
  const name = raw.name, ctor = !!owner && name === owner.name;
  const spec = kids(u.fdecl).filter(c => c.type === 'virtual_specifier').map(c => c.text);
  const fn = { name: ctor ? '<init>' : name, line: line(n), endLine: endLine(n), ctor, params: params(u.fdecl), ret: ctor ? null : typeRef(field(n, 'type')),
    tparams: tparams(tpl), abstract: false, isPrivate: false, isStatic: hasWord(pre, 'static'), annotations: [], calls: [], proto: !field(n, 'body') };
  fn.cppVirtual = hasWord(pre, 'virtual') || spec.includes('override') || spec.includes('final');
  if (fn.ret && fn.ret.n === 'void' && /\*/.test(d.text.split('(')[0])) fn.ret = { n: 'Object', args: [] };   // void* f()
  if (fn.cppVirtual) fn.annotations.push(spec.includes('override') ? 'override' : 'virtual');
  if (/\bconst\s*(override|final|noexcept|->|&|$)/.test(u.fdecl.text.slice(field(u.fdecl, 'parameters') ? field(u.fdecl, 'parameters').endIndex - u.fdecl.startIndex : 0))) fn.annotations.push('const');
  if (raw.scope.length) fn.qual = raw.scope;
  return fn;
}
function qualParts(q) {
  const scope = []; let x = q;
  while (x && x.type === 'qualified_identifier') { const s = field(x, 'scope'); if (s) scope.push(bare(s.text)); x = field(x, 'name'); }
  return { scope: scope.flatMap(s => s.split('::')).filter(Boolean), name: x ? (x.type === 'destructor_name' ? '~' + bare(x.text).replace(/^~/, '') : bare(x.text)) : '?', dtor: x && x.type === 'destructor_name' };
}

function fnDef(n, ns, tpl) {
  const d = field(n, 'declarator'), u = unwrap(d); if (!u.name || !u.fdecl) return;
  if (u.name.type === 'qualified_identifier') {
    // void OrderService::save(...) { }: joined to the class's declaration by link()
    const q = qualParts(u.name); if (q.dtor) return;
    const owner = q.scope[q.scope.length - 1], ctor = q.name === owner;
    const fn = proto(n, d, u, tpl, ctor ? { name: owner } : null);
    body(n, fn, { name: owner, cppOwner: true });
    F.fm.defs.push({ ns, qual: q.scope, fn });
    return;
  }
  if (u.name.type === 'destructor_name') return;
  const fn = proto(n, d, u, tpl, null); fn.pkg = ns;
  body(n, fn, null);
  F.fm.fns.push(fn);
}

function body(n, fn, owner) {
  const b = field(n, 'body'); if (!b) return;
  fn.proto = false;
  const scope = new Map(fn.params.map(p => [p.n, p.t ? { k: 'type', t: p.t } : null]));
  // constructor initializer list: : repo_(r), mailer_(std::make_unique<Mailer>())
  const init = kid(n, 'field_initializer_list');
  if (init) for (const fi of kids(init)) for (const a of kids(kid(fi, 'argument_list', 'initializer_list'))) walk(a, [scope], fn, null);
  walk(b, [scope], fn, null);
  void owner;
}

// ---- expressions ----
const lookup = (scopes, n) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(n)) return scopes[i].get(n); return undefined; };

export function expr(n, scopes) {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': { const v = lookup(scopes, n.text); return v !== undefined ? v : { k: 'name', n: n.text }; }
    case 'this': return { k: 'this' };
    case 'qualified_identifier': return { k: 'name', n: dots(bare(n.text)) };
    case 'parenthesized_expression': case 'pointer_expression': case 'co_await_expression': return expr(kids(n)[kids(n).length - 1], scopes);
    case 'field_expression': { const o = field(n, 'argument'), f = bare(field(n, 'field').text).split('::').pop();
      if (o && o.type === 'this') return { k: 'name', n: f, own: true };
      return { k: 'field', recv: expr(o, scopes), n: f, text: n.text }; }
    case 'call_expression': return callExpr(n, scopes);
    case 'new_expression': return { k: 'type', t: typeRef(field(n, 'type')) };
    case 'compound_literal_expression': return { k: 'type', t: typeRef(field(n, 'type')) };
    case 'cast_expression': return { k: 'type', t: typeRef(field(n, 'type')) };
    case 'string_literal': case 'raw_string_literal': case 'concatenated_string': return { k: 'lit', t: 'String' };
    case 'number_literal': return { k: 'lit', t: /[.eE]/.test(n.text) && !/^0x/i.test(n.text) ? 'double' : 'int' };
    case 'char_literal': return { k: 'lit', t: 'char' };
    case 'true': case 'false': return { k: 'lit', t: 'boolean' };
    case 'nullptr': case 'null': return { k: 'null' };
    case 'subscript_expression': return { k: 'elem', of: expr(field(n, 'argument'), scopes) };
    case 'binary_expression': { const op = field(n, 'operator') ? field(n, 'operator').text : (n.child(1) || {}).text;
      if (/^(==|!=|<|>|<=|>=|&&|\|\||<=>|and|or)$/.test(op)) return { k: 'lit', t: 'boolean' };
      const l = expr(field(n, 'left'), scopes), r = expr(field(n, 'right'), scopes);
      if (op === '+') return { k: 'plus', a: l, b: r };
      if (op === '<<' && l && l.k === 'name' && /cout|cerr|clog/.test(l.n)) return l;
      return l; }
    case 'unary_expression': return /^!|^not\b/.test(n.text) ? { k: 'lit', t: 'boolean' } : expr(field(n, 'argument'), scopes);
    case 'conditional_expression': return expr(field(n, 'consequence'), scopes);
    case 'assignment_expression': return expr(field(n, 'left'), scopes);
    case 'lambda_expression': return { k: 'fn' };
    case 'sizeof_expression': case 'alignof_expression': return { k: 'lit', t: 'long' };
    default: return null;
  }
}

// a call -> { k: 'call', recv, n, argc, args } or { k: 'type', t } for constructions (make_unique<T>, Order(...), static_cast<T>)
function callExpr(n, scopes) {
  const f = field(n, 'function'), args = kids(field(n, 'arguments'));
  if (!f) return null;
  const A = () => args.map(a => expr(a, scopes));
  switch (f.type) {
    case 'field_expression': {
      const o = field(f, 'argument'), fname = field(f, 'field'), name = fname ? bare(fname.text).split('::').pop().replace(/^~/, '~') : '?';
      const op = field(f, 'operator');   // . or ->: opt.value() is the wrapper's own, opt->x() the value's
      return { k: 'call', recv: o && o.type === 'this' ? { k: 'this' } : expr(o, scopes), n: name, argc: args.length, args: A(), dot: !!op && op.text === '.' }; }
    case 'identifier': {
      const nm = f.text;
      if (/^[A-Z]/.test(nm) && lookup(scopes, nm) === undefined) return { k: 'type', t: named(nm, []), argc: args.length };   // Order(...) builds an Order
      return { k: 'call', recv: null, n: nm, argc: args.length, args: A() }; }
    case 'template_function': {
      const nm = field(f, 'name').text, ta = targs(field(f, 'arguments'));
      if (MAKE.test(nm) && ta[0]) return { k: 'type', t: ta[0], argc: args.length, made: true };
      if (CASTS.test(nm) && ta[0]) return { k: 'type', t: ta[0], cast: true };
      return { k: 'call', recv: null, n: nm, argc: args.length, args: A() }; }
    case 'qualified_identifier': {
      const q = qualParts(f), last = q.name.replace(/<.*$/, '');
      const inner = (function deep(x) { while (x && x.type === 'qualified_identifier') x = field(x, 'name'); return x; })(f);
      if (inner && inner.type === 'template_function') {
        const ta = targs(field(inner, 'arguments'));
        if (MAKE.test(last) && ta[0]) return { k: 'type', t: ta[0], argc: args.length, made: true };
        if (CASTS.test(last) && ta[0]) return { k: 'type', t: ta[0], cast: true };
      }
      // Foo::Foo(...) / ns::Order(...): building an object
      if (q.scope.length && q.scope[q.scope.length - 1] === last) return { k: 'type', t: named(q.scope.join('.'), []), argc: args.length };
      // ::waitpid(...): a global function
      if (!q.scope.length) return { k: 'call', recv: null, n: last, argc: args.length, args: A() };
      // ns::helper(...) or Type::staticMethod(...) or Base::method(...): the resolver decides which
      return { k: 'call', recv: { k: 'name', n: dots(q.scope.join('::')), qual: true }, n: last, argc: args.length, args: A() }; }
    default: return { k: 'call', recv: null, n: bare(f.text).split(/::|\.|->/).pop(), argc: args.length, args: A(), indirect: true };
  }
}

// what a lambda is handed to, e.g. "std::for_each(...)"
function via(n) {
  let p = n.parent;
  while (p && p.type !== 'argument_list' && !/statement|declaration|definition/.test(p.type)) p = p.parent;
  if (!p || p.type !== 'argument_list' || !p.parent || p.parent.type !== 'call_expression') return null;
  const f = field(p.parent, 'function'); return f ? bare(f.text.replace(/\s+/g, '')) + '(...)' : null;
}

function ctorCall(fn, t, at, argsNode, ctx, argc, scopes) {
  if (!t || /^(int|long|short|byte|double|float|boolean|char|void|String|List|Set|Map|Object|Function)$/.test(t.n)) return;
  const as = kids(argsNode).filter(c => c.type !== 'comment');
  fn.calls.push({ line: line(at), n: '<init>', argc: argc != null ? argc : as.length, recv: { k: 'type', t, static: true }, args: scopes ? as.map(a => a.type === 'parameter_declaration' ? (lookup(scopes, a.text) || { k: 'name', n: a.text }) : expr(a, scopes)) : [], text: argsText(argsNode), ctx, ctor: true });
}

function walk(n, scopes, fn, ctx) {
  if (!n) return;
  switch (n.type) {
    case 'compound_statement': case 'for_statement': case 'catch_clause': case 'if_statement': case 'while_statement': case 'switch_statement': {
      const inner = [...scopes, new Map()];
      if (n.type === 'catch_clause') for (const p of kids(field(n, 'parameters'))) if (p.type === 'parameter_declaration' && field(p, 'declarator')) inner[inner.length - 1].set(declName(field(p, 'declarator')), { k: 'type', t: typeRef(field(p, 'type')) });
      for (const c of kids(n)) walk(c, inner, fn, ctx);
      return; }
    case 'for_range_loop': {
      const right = field(n, 'right'); walk(right, scopes, fn, ctx);
      const s = new Map(), d = field(n, 'declarator'), ty = field(n, 'type');
      const nm = d ? (d.type === 'structured_binding_declarator' ? null : declName(d)) : null;
      if (nm) s.set(nm, ty && ty.type !== 'placeholder_type_specifier' ? { k: 'type', t: typeRef(ty) } : { k: 'elem', of: expr(right, scopes) });
      if (d && d.type === 'structured_binding_declarator') for (const id of kids(d)) s.set(id.text, null);
      walk(field(n, 'body'), [...scopes, s], fn, ctx);
      return; }
    case 'declaration': case 'condition_clause': case 'init_statement': {
      if (n.type !== 'declaration') { for (const c of kids(n)) walk(c, scopes, fn, ctx); return; }
      const ty = field(n, 'type'), isAuto = !ty || ty.type === 'placeholder_type_specifier';
      for (const d of declarators(n)) {
        const u = unwrap(d), v = field(d, 'value');
        if (v) walk(v, scopes, fn, ctx);
        const name = u.name ? bare(u.name.text) : null; if (!name) continue;
        const t = isAuto ? null : typeRef(ty, d);
        const top = scopes[scopes.length - 1];
        if (u.fdecl && u.name.type === 'identifier') {   // Order o(repo, 3): most vexing parse, a variable built with arguments
          top.set(name, { k: 'type', t }); ctorCall(fn, t, u.name, field(u.fdecl, 'parameters'), ctx, null, scopes); continue; }
        top.set(name, isAuto ? (v ? expr(v, scopes) : null) : { k: 'type', t });
        // Order o; Order o{1, 2}; Order o = {..}: the constructor runs (when the class declares one)
        if (!isAuto && t && !/pointer_declarator|reference_declarator/.test(d.type) && !(d.type === 'init_declarator' && /pointer_declarator|reference_declarator/.test((field(d, 'declarator') || {}).type || ''))) {
          if (!v) ctorCall(fn, t, u.name, null, ctx, 0, scopes);
          else if (v.type === 'argument_list' || v.type === 'initializer_list') ctorCall(fn, t, u.name, v, ctx, null, scopes);
        }
      }
      return; }
    case 'lambda_expression': {
      const s = new Map(); const dcl = field(n, 'declarator');
      for (const p of kids(dcl ? field(dcl, 'parameters') : null)) if (/parameter_declaration/.test(p.type) && field(p, 'declarator')) s.set(declName(field(p, 'declarator')), field(p, 'type') && field(p, 'type').type !== 'placeholder_type_specifier' ? { k: 'type', t: typeRef(field(p, 'type')) } : null);
      const v = via(n);
      walk(field(n, 'body'), [...scopes, s], fn, v && !/^(std::)?(sort|stable_sort|find_if|count_if|any_of|all_of|none_of|remove_if|min_element|max_element|transform|accumulate)\(/.test(v) ? { kind: 'lambda', via: v, label: `lambda passed to ${v}` } : ctx || { kind: 'lambda', via: null, label: 'lambda' });
      return; }
    case 'new_expression': {
      for (const c of kids(n)) walk(c, scopes, fn, ctx);
      const t = typeRef(field(n, 'type')), a = field(n, 'arguments');
      ctorCall(fn, t, field(n, 'type') || n, a, ctx, a ? kids(a).length : 0, scopes);
      return; }
    case 'compound_literal_expression': {   // Order{1, 2}
      for (const c of kids(n)) walk(c, scopes, fn, ctx);
      const v = field(n, 'value'); ctorCall(fn, typeRef(field(n, 'type')), n, v, ctx, null, scopes); return; }
    case 'call_expression': {
      const f = field(n, 'function');
      if (f && f.type === 'field_expression') walk(field(f, 'argument'), scopes, fn, ctx);
      for (const a of kids(field(n, 'arguments'))) walk(a, scopes, fn, ctx);
      const e = callExpr(n, scopes); if (!e) return;
      const nameN = f && f.type === 'field_expression' ? field(f, 'field') : f;
      if (e.k === 'call' && (e.indirect || PRIM[e.n])) return;   // (*fp)(x), callback_(x), int(x)
      if (e.k === 'call') fn.calls.push({ line: line(nameN || n), n: e.n, argc: e.argc, recv: e.recv, args: e.args, text: argsText(field(n, 'arguments')), ctx, ...(e.dot ? { dot: true } : {}) });
      else if (e.k === 'type' && !e.cast) ctorCall(fn, e.t, nameN || n, field(n, 'arguments'), ctx, e.argc, scopes);
      return; }
  }
  for (const c of kids(n)) walk(c, scopes, fn, ctx);
}

export function argsText(n) {
  if (!n) return '';
  const parts = kids(n).filter(c => c.type !== 'comment').map(a => a.type === 'lambda_expression' ? '[..](..) { ... }' : a.text.replace(/\s+/g, ' '));
  let s = parts.join(', ');
  if (s.length > 600) s = s.slice(0, 597) + '...';
  return s;
}

// ---- once every file is read: definitions to declarations, free functions onto namespace types ----
// models: the C++ file models of the project (changed in place)
export function link(models) {
  const types = new Map(), nss = new Set(['']);
  const fq = (pkg, name) => (pkg ? pkg + '.' : '') + name;
  for (const fm of models) {
    (function index(list, prefix) { for (const t of list) { const id = prefix ? prefix + '.' + t.name : fq(t.pkg, t.name); types.set(id, t); index(t.nested || [], id); } })(fm.types, null);
    for (const t of fm.types) { let p = t.pkg || ''; while (p) { nss.add(p); p = p.split('.').slice(0, -1).join('.'); } }
    for (const f of fm.fns) { let p = f.pkg || ''; while (p) { nss.add(p); p = p.split('.').slice(0, -1).join('.'); } }
  }
  // a name as written inside namespace `ns` of file `fm` -> the full name it means (inner namespaces first, then using namespace)
  const prefixes = ns => { const out = [], parts = ns ? ns.split('.') : []; for (let i = parts.length; i >= 0; i--) out.push(parts.slice(0, i).join('.')); return out; };
  const aliasOf = (fm, head) => { const a = fm.imports.find(i => i.alias === head && (i.nsAlias || !i.star)); return a ? a.path : null; };
  function find(fm, ns, dotted, have) {
    const [head, ...rest] = dotted.split('.'); const al = aliasOf(fm, head); const names = al ? [[al, ...rest].join('.'), dotted] : [dotted];
    for (const nm of names) {
      for (const p of prefixes(ns)) { const id = fq(p, nm); if (have(id)) return id; }
      for (const im of fm.imports) if (im.star) for (const p of prefixes(im.ns || '')) { const id = fq(fq(p, im.path), nm); if (have(id)) return id; }
    }
    return null;
  }
  const sameParams = (a, b) => a.params.length === b.params.length && a.params.every((p, i) => !p.t || !b.params[i].t || p.t.n.split('.').pop() === b.params[i].t.n.split('.').pop());
  const nsFns = new Map();   // namespace -> [{ fn, fm }]
  const addFn = (ns, fn, fm) => { if (!nsFns.has(ns)) nsFns.set(ns, []); nsFns.get(ns).push({ fn, fm }); };
  for (const fm of models) for (const fn of fm.fns) addFn(fn.pkg || '', fn, fm);
  for (const fm of models) {
    for (const { ns, qual, fn } of fm.defs) {
      const tid = find(fm, ns, qual.join('.'), id => types.has(id));
      fn.srcFile = fm;
      if (tid) {
        const t = types.get(tid);
        if (fn.ctor || qual[qual.length - 1] === fn.name) { fn.ctor = true; fn.name = '<init>'; fn.ret = null; }
        const cands = t.methods.filter(m => m.name === fn.name && m.proto);
        const decl = cands.find(m => sameParams(m, fn)) || (cands.length === 1 && cands[0].params.length === fn.params.length ? cands[0] : null);
        if (decl) {
          // the declaration keeps what only it knows (virtual, static, access, = 0); the body, place and parameter names come from the definition
          Object.assign(decl, { line: fn.line, endLine: fn.endLine, calls: fn.calls, params: fn.params.map((p, i) => ({ ...p, t: p.t || (decl.params[i] && decl.params[i].t) })), srcFile: fm, proto: false, declLine: decl.line,
            tparams: fn.tparams.length ? fn.tparams : decl.tparams, ret: decl.ret || fn.ret });
          decl.annotations = [...new Set([...decl.annotations, ...fn.annotations])];
        } else { fn.isPrivate = false; t.methods.push(fn); }
        continue;
      }
      // void svc::helper() { }: a function of a namespace
      const nid = find(fm, ns, qual.join('.'), id => nss.has(id));
      addFn(nid != null ? nid : fq(ns, qual.join('.')), fn, fm);
    }
    delete fm.defs;
  }
  // free functions: a definition replaces its declarations; one type per namespace, global ones per file
  for (const fm of models) fm.facades = [];
  for (const [ns, list] of nsFns) {
    const defined = list.filter(x => !x.fn.proto), keep = [];
    for (const x of list) {
      if (x.fn.proto && defined.some(y => y.fn.name === x.fn.name && sameParams(y.fn, x.fn))) continue;
      if (!x.fn.proto) { const p = list.find(y => y.fn.proto && y.fn.name === x.fn.name && sameParams(y.fn, x.fn)); if (p && !x.fn.ret) x.fn.ret = p.fn.ret;
        if (p && p.fm !== x.fm) { x.fn.declLine = p.fn.line; x.fn.declFile = p.fm.path; } }   // declared in a header: where
      x.fn.srcFile = x.fm; keep.push(x);
    }
    if (!keep.length) continue;
    if (ns) {
      const home = (keep.find(x => !x.fn.proto) || keep[0]).fm;
      home.facades.push({ fqn: ns, name: ns.split('.').pop(), ns, kind: 'file', line: 1, fields: [], methods: keep.map(x => x.fn), nested: [], supers: [], annotations: ['namespace'] });
    } else {
      const byFile = new Map(); for (const x of keep) { if (!byFile.has(x.fm)) byFile.set(x.fm, []); byFile.get(x.fm).push(x.fn); }
      for (const [fm, fns] of byFile) { const stem = fm.path.split('/').pop().replace(/\.\w+$/, '');
        fm.facades.push({ fqn: '::' + fm.path.replace(/\.\w+$/, ''), name: stem, ns: '', kind: 'file', line: 1, fields: [], methods: fns, nested: [], supers: [], annotations: ['file'] }); }
    }
  }
  for (const fm of models) fm.fns = [];
  return { namespaces: nss };
}
