// Python frontend: tree-sitter syntax tree (tree-sitter-python) -> file model, the same model as Java and Kotlin.
// A module is the "package" of what it defines: app/services/orders.py defines app.services.orders.OrderService and
// app.services.orders.create_order (module functions sit on a module type, like Kotlin top-level functions).
// Types come from annotations (def f(x: Order) -> list[Item]), constructor calls and self.x assignments.
// Imports are rewritten here to full module names, matched against the project's own modules (so a project under
// src/ or backend/ still resolves `from app.models import Order`).

const line = n => n.startPosition.row + 1;
const kids = n => n ? n.namedChildren : [];
const kid = (n, ...types) => kids(n).find(c => types.includes(c.type)) || null;
const field = (n, f) => n ? n.childForFieldName(f) : null;

// project-relative path -> dotted module name
export const moduleOf = path => path.replace(/\.pyi?$/, '').split('/').filter(Boolean).join('.').replace(/\.__init__$/, '');

const WRAP = { list: 'List', List: 'List', Sequence: 'List', MutableSequence: 'List', Iterable: 'List', Iterator: 'List', Collection: 'List', tuple: 'List', Tuple: 'List',
  Generator: 'List', AsyncIterator: 'List', AsyncIterable: 'List', AsyncGenerator: 'List', deque: 'List', QuerySet: 'List',
  set: 'Set', Set: 'Set', frozenset: 'Set', FrozenSet: 'Set', AbstractSet: 'Set', MutableSet: 'Set',
  dict: 'Map', Dict: 'Map', Mapping: 'Map', MutableMapping: 'Map', defaultdict: 'Map', OrderedDict: 'Map', Counter: 'Map' };
const UNWRAP = /^(Optional|Annotated|Final|ClassVar|Required|NotRequired|ReadOnly|Awaitable|Coroutine|Type|type)$/;
const PRIMS = { str: 'String', bytes: 'String', int: 'int', float: 'double', bool: 'boolean', None: 'void', complex: 'double', Decimal: 'double', object: 'Object', Any: 'Object' };
const DATA_SUPER = /^(BaseModel|Model|Base|DeclarativeBase|TypedDict|NamedTuple|Schema|Struct|SQLModel|Document|EmbeddedDocument|BaseSettings|Serializer|ModelSerializer)$/;
const VIEW_SUPER = /^(APIView|GenericAPIView|ViewSet|ModelViewSet|GenericViewSet|ReadOnlyModelViewSet|View|TemplateView|ListView|DetailView|CreateView|UpdateView|DeleteView|FormView|MethodView|Resource|HTTPEndpoint|RequestHandler)$/;
const ROUTE_DEC = /(^|\.)(get|post|put|delete|patch|head|options|route|api_route|websocket|api_view|action|task|shared_task|subscriber|listener|command)$/;
const ENUM_SUPER = /^(Enum|IntEnum|StrEnum|Flag|IntFlag|TextChoices|IntegerChoices|Choices)$/;

// state of the file being read (imports, module aliases); set in extract()
let F = null;

function resolveModule(dotted) {
  if (!dotted) return dotted;
  const mods = F.modules;
  if (!mods || mods.has(dotted)) return dotted;
  // the longest project module whose name ends with the import (backend.src.app.models for app.models)
  let best = null;
  for (const m of mods) if (m.endsWith('.' + dotted) && (!best || m.length < best.length)) best = m;
  if (best) return best;
  // `from app.models.order import X` where only part of it is a module of ours
  const parts = dotted.split('.');
  for (let i = parts.length - 1; i > 0; i--) { const head = resolveModule0(parts.slice(0, i).join('.')); if (head) return head + '.' + parts.slice(i).join('.'); }
  return dotted;
}
function resolveModule0(d) { const mods = F.modules; if (mods.has(d)) return d; let best = null; for (const m of mods) if (m.endsWith('.' + d) && (!best || m.length < best.length)) best = m; return best; }

function relative(prefixDots, rest) {
  // from . import x / from ..models import y, relative to this module's package
  const pkgParts = F.pkg.split('.').filter(Boolean); if (!F.isInit) pkgParts.pop();
  const up = prefixDots - 1; const base = up > 0 ? pkgParts.slice(0, Math.max(0, pkgParts.length - up)) : pkgParts;
  return [...base, ...(rest ? rest.split('.') : [])].join('.');
}

// a dotted name as written -> the full name it refers to (module aliases replaced)
function fullName(dotted) {
  const [head, ...rest] = dotted.split('.');
  const im = F.alias.get(head);
  return im ? [im, ...rest].join('.') : dotted;
}

export function typeRef(n) {
  if (!n) return null;
  switch (n.type) {
    case 'type': return typeRef(kids(n)[0]);
    case 'identifier': { const t = n.text; if (PRIMS[t]) return { n: PRIMS[t], args: [] }; if (WRAP[t]) return { n: WRAP[t], args: [] }; return { n: fullName(t), args: [] }; }
    case 'attribute': { const t = n.text.replace(/\s+/g, ''); const last = t.split('.').pop(); if (WRAP[last]) return { n: WRAP[last], args: [] }; return { n: fullName(t), args: [] }; }
    case 'none': return { n: 'void', args: [] };
    case 'string': { const s = n.text.replace(/^[rbuf]*['"]{1,3}|['"]{1,3}$/gi, '').trim(); const m = /^(?:Optional\[)?([\w.]+)/.exec(s); return m ? { n: PRIMS[m[1]] || fullName(m[1]), args: [] } : null; }
    case 'binary_operator': {   // X | None
      const parts = [field(n, 'left'), field(n, 'right')].map(typeRef).filter(Boolean);
      return parts.find(p => p.n !== 'void') || parts[0] || null; }
    case 'generic_type': case 'subscript': {
      const base = n.type === 'subscript' ? field(n, 'value') : kids(n)[0];
      const name = base ? base.text.replace(/\s+/g, '').split('.').pop() : '';
      const params = n.type === 'subscript' ? kids(n).slice(1) : kids(kid(n, 'type_parameter'));
      const args = params.map(typeRef).filter(Boolean);
      if (UNWRAP.test(name)) return args[0] || null;
      if (name === 'Union') return args.find(a => a.n !== 'void') || args[0] || null;
      if (name === 'Callable') return { n: 'Function', args: [] };
      if (WRAP[name]) { const w = WRAP[name]; return { n: w, args: w === 'Map' ? args.slice(0, 2) : name === 'Tuple' || name === 'tuple' ? args.slice(0, 1) : args.slice(0, 1) }; }
      return { n: fullName(base ? base.text.replace(/\s+/g, '') : name), args }; }
    case 'list': return { n: 'List', args: kids(n).map(typeRef).filter(Boolean).slice(0, 1) };
    default: return { n: n.text.replace(/\[.*$/s, ''), args: [] };
  }
}

const decorators = d => d && d.type === 'decorated_definition' ? kids(d).filter(c => c.type === 'decorator').map(c => { const e = kids(c)[0]; const f = e && e.type === 'call' ? field(e, 'function') : e; return f ? f.text.replace(/\s+/g, '') : c.text.slice(1); }) : [];

export function extract(tree, path, ctx = {}) {
  const pkg = moduleOf(path);
  F = { pkg, isInit: /(^|\/)__init__\.pyi?$/.test(path), modules: ctx.modules || null, alias: new Map() };
  const fm = { path, lang: 'python', pkg, imports: [], types: [], fns: [], props: [], annotations: [] };
  try {
    const top = new Map();   // module-level names -> expression (for typing module variables)
    for (const c of kids(tree.rootNode)) {
      const n = c.type === 'decorated_definition' ? field(c, 'definition') : c;
      if (!n) continue;
      if (c.type === 'import_statement' || c.type === 'import_from_statement' || c.type === 'future_import_statement') imports(c, fm);
      else if (n.type === 'class_definition') fm.types.push(classDef(n, c));
      else if (n.type === 'function_definition') { const f = fun(n, c, null); fm.fns.push(f); if (f.annotations.some(a => ROUTE_DEC.test(a))) f.route = true; }
      else if (c.type === 'expression_statement') { const a = kids(c)[0]; if (a && a.type === 'assignment') moduleVar(a, fm, top); }
      else if (c.type === 'if_statement' || c.type === 'try_statement') {   // imports under `if TYPE_CHECKING:` / try: import x except ImportError
        (function scan(x) { for (const k of kids(x)) { if (k.type === 'import_statement' || k.type === 'import_from_statement') imports(k, fm); else if (/block|clause/.test(k.type)) scan(k); } })(c);
      }
    }
    // a module with route functions (FastAPI / Flask / Django views) plays the controller
    if (fm.fns.some(f => f.route)) fm.annotations.push('Controller');
  } finally { F = null; }
  return fm;
}

function imports(c, fm) {
  if (c.type === 'import_statement') {
    for (const x of kids(c)) {
      if (x.type === 'aliased_import') { const p = resolveModule(field(x, 'name').text); const a = field(x, 'alias').text; F.alias.set(a, p); fm.imports.push({ path: p, alias: a, star: false, module: true }); }
      else if (x.type === 'dotted_name') { const p = resolveModule(x.text); const head = x.text.split('.')[0];
        // import a.b.c binds `a`; a.b.c.X then reads as the full name
        F.alias.set(head, resolveModule(head) === head && p !== x.text ? p.slice(0, p.length - x.text.length + head.length) : resolveModule(head)); fm.imports.push({ path: p, alias: head, star: false, module: true }); }
    }
    return;
  }
  const modN = field(c, 'module_name');
  let mod = '';
  if (modN && modN.type === 'relative_import') { const pre = kid(modN, 'import_prefix'), dn = kid(modN, 'dotted_name'); mod = relative(pre ? pre.text.length : 1, dn ? dn.text : ''); }
  else if (modN) mod = modN.text;
  mod = resolveModule(mod);
  if (kid(c, 'wildcard_import')) { fm.imports.push({ path: mod, alias: null, star: true }); return; }
  for (const x of kids(c)) {
    if (x === modN || x.id === (modN && modN.id)) continue;
    let name, alias;
    if (x.type === 'aliased_import') { name = field(x, 'name').text; alias = field(x, 'alias').text; }
    else if (x.type === 'dotted_name') { name = x.text; alias = x.text.split('.').pop(); }
    else continue;
    const p = (mod ? mod + '.' : '') + name;
    F.alias.set(alias, p);
    fm.imports.push({ path: p, alias, star: false });
  }
}

function moduleVar(a, fm, top) {
  const left = field(a, 'left'); if (!left || left.type !== 'identifier') return;
  const ty = field(a, 'type'), right = field(a, 'right');
  const t = ty ? { k: 'type', t: typeRef(ty) } : right ? expr(right, [top]) : null;
  top.set(left.text, t);
  fm.props.push({ n: left.text, t, line: line(a), endLine: a.endPosition.row + 1 });
}

function classDef(n, outerNode) {
  const name = field(n, 'name').text, decs = decorators(outerNode);
  const supers = [], supNames = [];
  for (const s of kids(field(n, 'superclasses'))) {
    if (s.type === 'keyword_argument') continue;   // metaclass=ABCMeta
    const r = typeRef(s); if (!r) continue;
    const simple = s.text.replace(/\[.*$/s, '').split('.').pop();
    supNames.push(simple);
    if (/^(object|Generic|ABC|Protocol)$/.test(simple)) continue;
    supers.push(r);
  }
  const tparams = [];
  for (const s of kids(field(n, 'superclasses'))) if (s.type === 'subscript' || s.type === 'generic_type') { const base = (s.type === 'subscript' ? field(s, 'value') : kids(s)[0]); if (base && /^(Generic|Protocol)$/.test(base.text)) for (const p of kids(s).slice(1)) tparams.push(p.text); }
  for (const p of kids(field(n, 'type_parameters'))) tparams.push(p.text.split(/[:=\s]/)[0]);
  const isProto = supNames.includes('Protocol'), isEnum = supNames.some(s => ENUM_SUPER.test(s));
  const t = { name, kind: isProto ? 'interface' : isEnum ? 'enum' : 'class', line: line(outerNode), endLine: n.endPosition.row + 1,
    abstract: isProto || supNames.includes('ABC') || /metaclass\s*=\s*(abc\.)?ABCMeta/.test(field(n, 'superclasses')?.text || ''),
    annotations: decs.map(d => d.split('.').pop()), supers, fields: [], methods: [], nested: [], tparams,
    data: decs.some(d => /(^|\.)dataclass$|^attrs?\.|^(define|frozen|mutable)$/.test(d)) || supNames.some(s => DATA_SUPER.test(s)) };
  if (supNames.some(s => VIEW_SUPER.test(s))) t.annotations.push('Controller');
  if (t.data) t.annotations.push('Data');
  if (isEnum) t.constants = [];
  const own = new Map();   // field name -> index, so self.x in several methods adds one field
  const addField = (f) => { if (own.has(f.n)) { const g = t.fields[own.get(f.n)]; if (!g.t && f.t) g.t = f.t; return; } own.set(f.n, t.fields.length); t.fields.push(f); };
  for (const c of kids(field(n, 'body'))) {
    const d = c.type === 'decorated_definition' ? field(c, 'definition') : c;
    if (!d) continue;
    if (d.type === 'function_definition') {
      const f = fun(d, c, t); t.methods.push(f);
      if (f.annotations.some(a => /^(property|cached_property|computed_field|hybrid_property)$/.test(a.split('.').pop()))) addField({ n: f.name, t: f.ret ? { k: 'type', t: f.ret } : null, line: f.line, endLine: f.endLine, property: true });
      for (const s of f.selfFields || []) addField(s);
      delete f.selfFields;
    } else if (d.type === 'class_definition') t.nested.push(classDef(d, c));
    else if (c.type === 'expression_statement') {
      const a = kids(c)[0]; if (!a || a.type !== 'assignment') continue;
      const left = field(a, 'left'), ty = field(a, 'type'), right = field(a, 'right');
      if (!left || left.type !== 'identifier' || /^__\w+__$/.test(left.text)) continue;   // __tablename__, __slots__
      if (isEnum && !ty) { t.constants.push(left.text); continue; }
      // x: T = Field(...) / x = models.ForeignKey(Order, ...)
      let tt = ty ? { k: 'type', t: typeRef(ty) } : right ? djangoField(right) || expr(right, []) : null;
      addField({ n: left.text, t: tt, line: line(c), endLine: c.endPosition.row + 1 });
    }
  }
  if (t.abstract || isProto) for (const m of t.methods) if (m.stub) m.abstract = true;
  for (const m of t.methods) delete m.stub;
  return t;
}

// Django / SQLAlchemy relation fields name the other model: ForeignKey(Order) / relationship("Order")
function djangoField(right) {
  if (!right || right.type !== 'call') return null;
  const fn = field(right, 'function'); const nm = fn ? fn.text.split('.').pop() : '';
  const a0 = kids(field(right, 'arguments'))[0];
  if (/^(ForeignKey|OneToOneField|relationship|ReferenceField|EmbeddedDocumentField)$/.test(nm) && a0) {
    const t = a0.type === 'string' ? typeRef(a0) : a0.type === 'identifier' || a0.type === 'attribute' ? { n: fullName(a0.text), args: [] } : null;
    return t ? { k: 'type', t } : null; }
  if (/^(ManyToManyField|ListField)$/.test(nm) && a0) { const t = a0.type === 'string' ? typeRef(a0) : { n: fullName(a0.text), args: [] }; return { k: 'type', t: { n: 'List', args: [t] } }; }
  const sc = scalar(nm); if (sc) return sc;
  // Column(Integer, ...) / mapped_column(String(80)) / Column(ForeignKey("orders.id"))
  if (/^(Column|mapped_column)$/.test(nm)) for (const a of kids(field(right, 'arguments'))) {
    const x = a.type === 'call' ? field(a, 'function') : a; const r = x && scalar(x.text.split('.').pop()); if (r) return r; }
  return null;
}
function scalar(nm) {
  if (/^(CharField|TextField|EmailField|SlugField|URLField|UUIDField|String|Text|Unicode|UnicodeText)$/.test(nm)) return { k: 'lit', t: 'String' };
  if (/^(IntegerField|BigIntegerField|SmallIntegerField|PositiveIntegerField|AutoField|BigAutoField|Integer|BigInteger|SmallInteger)$/.test(nm)) return { k: 'lit', t: 'int' };
  if (/^(FloatField|DecimalField|Float|Numeric|DECIMAL)$/.test(nm)) return { k: 'lit', t: 'double' };
  if (/^(BooleanField|Boolean)$/.test(nm)) return { k: 'lit', t: 'boolean' };
  if (/^(DateTimeField|DateField|DateTime|Date)$/.test(nm)) return { k: 'type', t: { n: 'datetime', args: [] } };
  return null;
}

function params(ps, dropFirst) {
  const out = [];
  for (const p of kids(ps)) {
    let n = null, t = null, opt = false, vararg = false;
    switch (p.type) {
      case 'identifier': n = p.text; break;
      case 'typed_parameter': { const id = kids(p).find(c => c.type === 'identifier' || /splat_pattern/.test(c.type));
        if (id && /splat_pattern/.test(id.type)) { vararg = true; n = kid(id, 'identifier')?.text || '_'; } else n = id ? id.text : '_';
        t = typeRef(field(p, 'type')); break; }
      case 'default_parameter': n = field(p, 'name').text; opt = true; break;
      case 'typed_default_parameter': n = field(p, 'name').text; t = typeRef(field(p, 'type')); opt = true; break;
      case 'list_splat_pattern': case 'dictionary_splat_pattern': n = kid(p, 'identifier')?.text || '_'; vararg = true; break;
      default: continue;   // / and * markers
    }
    out.push({ n, t, opt, vararg });
  }
  if (dropFirst && out.length && !out[0].t && /^(self|cls|mcs)$/.test(out[0].n)) out.shift();
  else if (dropFirst && out.length && /^(self|cls)$/.test(out[0].n)) out.shift();
  return out;
}

function fun(n, outerNode, owner) {
  const decs = decorators(outerNode), name = field(n, 'name').text, simpleDecs = decs.map(d => d.split('.').pop());
  const isStatic = simpleDecs.includes('staticmethod'), isClassM = simpleDecs.includes('classmethod');
  const ps = params(field(n, 'parameters'), !!owner && !isStatic);
  const body = field(n, 'body');
  const stmts = kids(body).filter(c => c.type !== 'comment' && !(c.type === 'expression_statement' && kids(c)[0] && kids(c)[0].type === 'string'));
  const stub = stmts.length === 0 || stmts.every(c => c.type === 'pass_statement' || (c.type === 'expression_statement' && kids(c)[0] && kids(c)[0].type === 'ellipsis') || (c.type === 'raise_statement' && /NotImplementedError/.test(c.text)));
  const ctor = !!owner && name === '__init__';
  const fn = { name: ctor ? '<init>' : name, line: line(n), endLine: n.endPosition.row + 1, ctor, params: ps, ret: typeRef(field(n, 'return_type')), tparams: kids(field(n, 'type_parameters')).map(p => p.text.split(/[:=\s]/)[0]),
    abstract: simpleDecs.includes('abstractmethod'), stub, isPrivate: /^__[^_].*[^_]$|^__[^_]$/.test(name) && !!owner, isStatic: isStatic || isClassM, annotations: decs, calls: [], async: /^async\b/.test(n.text) };
  if (fn.ret && fn.ret.n === 'void' && ctor) fn.ret = null;
  const scope = new Map(ps.map(p => [p.n, p.t ? { k: 'type', t: p.t } : null]));
  scope.set('self', { k: 'this' }); scope.set('cls', { k: 'this' });
  if (!owner) { scope.delete('self'); scope.delete('cls'); }
  const sf = []; fn.selfFields = sf;
  if (body) walk(body, [scope], fn, null, sf);
  if (!owner) delete fn.selfFields;
  return fn;
}

const lookup = (scopes, n) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(n)) return scopes[i].get(n); return undefined; };

export function expr(n, scopes) {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': { const v = lookup(scopes, n.text); if (v !== undefined) return v;
      if (F && F.alias.has(n.text)) return { k: 'name', n: F.alias.get(n.text) };
      if (PRIMS[n.text]) return { k: 'type', t: { n: PRIMS[n.text], args: [] }, static: true };
      return { k: 'name', n: n.text }; }
    case 'parenthesized_expression': return expr(kids(n)[0], scopes);
    case 'await': return expr(kids(n)[0], scopes);
    case 'string': case 'concatenated_string': return { k: 'lit', t: 'String' };
    case 'integer': return { k: 'lit', t: 'int' };
    case 'float': return { k: 'lit', t: 'double' };
    case 'true': case 'false': return { k: 'lit', t: 'boolean' };
    case 'none': return { k: 'null' };
    case 'list': case 'list_comprehension': { const el = n.type === 'list' ? kids(n)[0] : field(n, 'body'); const e = n.type === 'list' ? expr(el, scopes) : null; return { k: 'type', t: { n: 'List', args: e && e.k === 'type' ? [e.t] : [] } }; }
    case 'set': case 'set_comprehension': return { k: 'type', t: { n: 'Set', args: [] } };
    case 'dictionary': case 'dictionary_comprehension': return { k: 'type', t: { n: 'Map', args: [] } };
    case 'tuple': return { k: 'type', t: { n: 'List', args: [] } };
    case 'attribute': {
      const o = field(n, 'object'), a = field(n, 'attribute').text;
      const r = expr(o, scopes);
      if (r && r.k === 'this') return { k: 'name', n: a, own: true };
      if (r && r.k === 'name' && F && [...F.alias.values()].some(p => r.n === p || r.n.startsWith(p + '.'))) return { k: 'name', n: r.n + '.' + a };   // module.member
      return { k: 'field', recv: r, n: a, text: n.text }; }
    case 'call': return callExpr(n, scopes);
    case 'subscript': return { k: 'elem', of: expr(field(n, 'value'), scopes) };
    case 'binary_operator': { const op = n.child(1) ? n.child(1).text : '';
      const l = expr(field(n, 'left'), scopes), r = expr(field(n, 'right'), scopes);
      if (op === '+') return { k: 'plus', a: l, b: r };
      return l; }
    case 'comparison_operator': case 'boolean_operator': case 'not_operator': return { k: 'lit', t: 'boolean' };
    case 'conditional_expression': return expr(kids(n)[0], scopes);
    case 'lambda': return { k: 'fn' };
    case 'named_expression': return expr(field(n, 'value'), scopes);
    default: return null;
  }
}

function callExpr(n, scopes) {
  const f = field(n, 'function'), args = argList(field(n, 'arguments'));
  if (!f) return null;
  if (f.type === 'identifier' && f.text === 'super') return { k: 'super' };
  if (f.type === 'attribute') {
    const o = field(f, 'object'), name = field(f, 'attribute').text;
    // super().save() / super(Foo, self).save()
    const recv = o.type === 'call' && field(o, 'function') && field(o, 'function').text === 'super' ? { k: 'super' } : expr(o, scopes);
    if (recv && recv.k === 'name' && F && [...F.alias.values()].some(p => recv.n === p || recv.n.startsWith(p + '.'))) {
      // module.func(...) or module.Class(...): call on the module type
      if (/^[A-Z]/.test(name)) return { k: 'type', t: { n: recv.n + '.' + name, args: [] } };
    }
    return { k: 'call', recv, n: name, argc: args.length, args: args.map(a => expr(a, scopes)) };
  }
  if (f.type === 'identifier') {
    const nm = f.text, alias = F && F.alias.get(nm);
    if (/^[A-Z]/.test(nm) && !lookup(scopes, nm)) return { k: 'type', t: { n: alias || nm, args: [] } };   // Order(...) builds an Order
    if (/^(list|dict|set|tuple|sorted|reversed)$/.test(nm)) { const a = args[0] ? expr(args[0], scopes) : null; return nm === 'dict' ? { k: 'type', t: { n: 'Map', args: [] } } : a && a.k === 'type' && /^(List|Set)$/.test(a.t.n) ? a : { k: 'type', t: { n: nm === 'set' ? 'Set' : 'List', args: [] } }; }
    if (/^(str|repr|format|input)$/.test(nm)) return { k: 'lit', t: 'String' };
    if (/^(int|len|ord|hash|round|sum|abs)$/.test(nm)) return { k: 'lit', t: 'int' };
    if (/^(float)$/.test(nm)) return { k: 'lit', t: 'double' };
    if (/^(bool|isinstance|issubclass|hasattr|callable|any|all)$/.test(nm)) return { k: 'lit', t: 'boolean' };
    if (/^(next|min|max)$/.test(nm) && args[0]) return { k: 'elem', of: expr(args[0], scopes) };
    if (alias) return { k: 'call', recv: null, n: nm, argc: args.length, args: args.map(a => expr(a, scopes)), imported: alias };
    return { k: 'call', recv: null, n: nm, argc: args.length, args: args.map(a => expr(a, scopes)) };
  }
  return null;
}

// positional and keyword arguments (the value of name=value)
const argList = a => kids(a).filter(c => c.type !== 'comment').map(c => c.type === 'keyword_argument' ? field(c, 'value') : /splat/.test(c.type) ? kids(c)[0] : c).filter(Boolean);

function via(n) {
  let p = n.parent;
  while (p && p.type !== 'argument_list' && !/statement|block|definition/.test(p.type)) p = p.parent;
  if (!p || p.type !== 'argument_list' || !p.parent || p.parent.type !== 'call') return null;
  const f = field(p.parent, 'function'); return f ? f.text.replace(/\s+/g, '') + '(...)' : null;
}

// binds the names of a for / with / except target
function bind(target, value, scopes) {
  const top = scopes[scopes.length - 1];
  if (!target) return;
  if (target.type === 'identifier') top.set(target.text, value);
  else if (/pattern_list|tuple_pattern|list_pattern|tuple|list/.test(target.type)) for (const c of kids(target)) bind(c, null, scopes);
}

function walk(n, scopes, fn, ctx, selfFields) {
  if (!n) return;
  switch (n.type) {
    case 'function_definition': case 'class_definition': case 'decorated_definition': {   // a function inside the function: its calls run when it is called; shown as a group
      const d = n.type === 'decorated_definition' ? field(n, 'definition') : n;
      if (!d || d.type !== 'function_definition') return;
      const nm = field(d, 'name').text, ps = params(field(d, 'parameters'), false), s = new Map(ps.map(p => [p.n, p.t ? { k: 'type', t: p.t } : null]));
      walk(field(d, 'body'), [...scopes, s], fn, { kind: 'lambda', via: null, label: `inner function ${nm}()` }, null);
      return; }
    case 'assignment': case 'augmented_assignment': {
      const left = field(n, 'left'), right = field(n, 'right'), ty = field(n, 'type');
      if (right) walk(right, scopes, fn, ctx, selfFields);
      const val = ty ? { k: 'type', t: typeRef(ty) } : right ? expr(right, scopes) : null;
      if (left && left.type === 'identifier' && n.type === 'assignment') { const top = scopes[0]; if (!top.has(left.text) || val) top.set(left.text, val); }   // function scope
      else if (left && left.type === 'attribute' && selfFields) {
        const o = field(left, 'object');
        if (o && o.type === 'identifier' && o.text === 'self') selfFields.push({ n: field(left, 'attribute').text, t: val, line: line(n), endLine: n.endPosition.row + 1 });
        walk(left, scopes, fn, ctx, selfFields);
      } else if (left && /pattern_list|tuple_pattern|list_pattern/.test(left.type)) for (const c of kids(left)) if (c.type === 'identifier') scopes[0].set(c.text, null);
      else if (left) walk(left, scopes, fn, ctx, selfFields);
      return; }
    case 'for_statement': case 'for_in_clause': {
      const left = field(n, 'left'), right = field(n, 'right');
      walk(right, scopes, fn, ctx, selfFields);
      const el = { k: 'elem', of: expr(right, scopes) };
      if (left && left.type === 'identifier') scopes[0].set(left.text, el); else bind(left, null, [scopes[0]]);
      for (const c of kids(n)) if (c !== left && c !== right && c.id !== left?.id && c.id !== right?.id) walk(c, scopes, fn, ctx, selfFields);
      return; }
    case 'list_comprehension': case 'set_comprehension': case 'dictionary_comprehension': case 'generator_expression': {
      // the for clauses bind the names the body uses, so read them first
      const body = field(n, 'body'), s = new Map(), inner = [...scopes, s];
      for (const c of kids(n)) if (c !== body && c.id !== body?.id) {
        if (c.type === 'for_in_clause') { const l = field(c, 'left'), r = field(c, 'right'); walk(r, inner, fn, ctx, selfFields); if (l && l.type === 'identifier') s.set(l.text, { k: 'elem', of: expr(r, inner) }); else bind(l, null, inner); }
        else walk(c, inner, fn, ctx, selfFields); }
      walk(body, inner, fn, ctx, selfFields);
      return; }
    case 'with_item': { const v = field(n, 'value');
      if (v && v.type === 'as_pattern') { const val = kids(v)[0], tgt = kid(v, 'as_pattern_target'); walk(val, scopes, fn, ctx, selfFields); const id = tgt && kids(tgt)[0]; if (id && id.type === 'identifier') scopes[0].set(id.text, expr(val, scopes)); }
      else walk(v, scopes, fn, ctx, selfFields);
      return; }
    case 'except_clause': {
      const v = kids(n).find(c => c.type !== 'block');
      if (v && v.type === 'as_pattern') { const ty = kids(v)[0], tgt = kid(v, 'as_pattern_target'), id = tgt && kids(tgt)[0];
        if (id && id.type === 'identifier') scopes[0].set(id.text, ty && ty.type !== 'tuple' ? { k: 'type', t: typeRef(ty) } : null); }
      for (const c of kids(n)) if (c.type === 'block') walk(c, scopes, fn, ctx, selfFields);
      return; }
    case 'lambda': {
      const s = new Map(); for (const p of kids(field(n, 'parameters'))) if (p.type === 'identifier') s.set(p.text, null);
      const v = via(n);
      walk(field(n, 'body'), [...scopes, s], fn, ctx || (v && !/^(sorted|map|filter|min|max|sort|key)\b/.test(v) ? { kind: 'lambda', via: v, label: `lambda passed to ${v}` } : ctx), selfFields);
      return; }
    case 'call': {
      const f = field(n, 'function');
      if (f && f.type === 'attribute') walk(field(f, 'object'), scopes, fn, ctx, selfFields);
      for (const a of kids(field(n, 'arguments'))) walk(a, scopes, fn, ctx, selfFields);
      const e = callExpr(n, scopes);
      if (!e) return;
      const nameN = f && f.type === 'attribute' ? field(f, 'attribute') : f;
      if (e.k === 'call') fn.calls.push({ line: line(nameN || n), n: e.n, argc: e.argc, recv: e.recv, args: e.args, text: argsText(field(n, 'arguments')), ctx });
      else if (e.k === 'type' && f) {   // Order(...) runs Order.__init__
        const recv = { k: 'type', t: e.t, static: true };
        fn.calls.push({ line: line(nameN || n), n: '<init>', argc: kids(field(n, 'arguments')).length, recv, args: [], text: argsText(field(n, 'arguments')), ctx, ctor: true });
      }
      return; }
  }
  for (const c of kids(n)) walk(c, scopes, fn, ctx, selfFields);
}

export function argsText(n) {
  if (!n) return '';
  const parts = kids(n).filter(c => c.type !== 'comment').map(a => a.type === 'lambda' ? 'lambda ...' : a.text.replace(/\s+/g, ' '));
  let s = parts.join(', ');
  if (s.length > 600) s = s.slice(0, 597) + '...';
  return s;
}
