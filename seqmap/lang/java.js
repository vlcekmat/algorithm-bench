// Java frontend: tree-sitter syntax tree -> file model (see ../model.md). Purely syntactic: no cross-file
// knowledge here. Local variables are tracked in scopes; anything else is left as an expression for the
// resolver to type later.

const PRIM = { integral_type: 1, floating_point_type: 1, boolean_type: 1, void_type: 1 };
const line = n => n.startPosition.row + 1;
const kids = n => n ? n.namedChildren : [];
const kid = (n, type) => kids(n).find(c => c.type === type) || null;
const field = (n, f) => n ? n.childForFieldName(f) : null;
const modText = n => { const m = kid(n, 'modifiers'); return m ? m.text : ''; };
const hasMod = (n, word) => new RegExp(`(^|\\s)${word}(\\s|$)`).test(modText(n).replace(/@\w+(\([^)]*\))?/g, ' '));
const annotations = n => { const m = kid(n, 'modifiers'); return m ? kids(m).filter(c => /annotation/.test(c.type)).map(a => (field(a, 'name') || a).text.replace(/^@/, '')) : []; };

export function typeRef(n) {
  if (!n) return null;
  switch (n.type) {
    case 'type_identifier': case 'identifier': return { n: n.text, args: [] };
    case 'scoped_type_identifier': case 'scoped_identifier': return { n: n.text.replace(/\s+/g, '').replace(/<[^>]*>/g, ''), args: [] };
    case 'generic_type': { const base = kids(n).find(c => c.type !== 'type_arguments'); const ta = kid(n, 'type_arguments');
      return { n: typeRef(base).n, args: kids(ta).map(typeRef).filter(Boolean) }; }
    case 'array_type': { const el = typeRef(field(n, 'element')); return { n: 'Array', args: el ? [el] : [], array: true }; }
    case 'wildcard': { const b = kids(n).find(c => c.type !== 'super' && c.type !== 'extends'); return b ? typeRef(b) : { n: 'Object', args: [] }; }
    case 'annotated_type': return typeRef(kids(n).find(c => c.type !== 'marker_annotation' && c.type !== 'annotation'));
    default: if (PRIM[n.type]) return { n: n.text, args: [] }; return { n: n.text.replace(/<.*$/, ''), args: [] };
  }
}

const tparams = n => kids(kid(n, 'type_parameters')).map(tp => (kid(tp, 'type_identifier') || kid(tp, 'identifier') || tp).text);

export function extract(tree, path) {
  const root = tree.rootNode;
  const fm = { path, lang: 'java', pkg: '', imports: [], types: [], fns: [] };
  for (const c of kids(root)) {
    if (c.type === 'package_declaration') fm.pkg = kids(c).find(x => /identifier/.test(x.type))?.text || '';
    else if (c.type === 'import_declaration') {
      const isStatic = /^import\s+static\b/.test(c.text), star = !!kid(c, 'asterisk');
      const p = kids(c).find(x => /identifier/.test(x.type))?.text || '';
      fm.imports.push({ path: p, alias: star ? null : p.split('.').pop(), star, isStatic });
    } else { const t = typeDecl(c, null); if (t) fm.types.push(t); }
  }
  return fm;
}

function typeDecl(n, outer) {
  const kinds = { class_declaration: 'class', interface_declaration: 'interface', enum_declaration: 'enum', record_declaration: 'record' };
  const kind = kinds[n.type]; if (!kind) return null;
  const t = { name: field(n, 'name').text, kind, line: line(n), endLine: n.endPosition.row + 1, abstract: kind === 'interface' || hasMod(n, 'abstract'),
    annotations: annotations(n), supers: [], fields: [], methods: [], nested: [], tparams: tparams(n) };
  const sc = field(n, 'superclass'); if (sc) t.supers.push(typeRef(kids(sc)[0]));
  for (const f of ['interfaces']) { const s = field(n, f); if (s) for (const x of kids(kid(s, 'type_list'))) t.supers.push(typeRef(x)); }
  const ext = kid(n, 'extends_interfaces'); if (ext) for (const x of kids(kid(ext, 'type_list'))) t.supers.push(typeRef(x));
  if (kind === 'record') for (const p of kids(field(n, 'parameters'))) if (p.type === 'formal_parameter') t.fields.push({ n: field(p, 'name').text, t: { k: 'type', t: typeRef(field(p, 'type')) }, line: line(p), endLine: p.endPosition.row + 1 });
  let body = field(n, 'body');
  if (kind === 'enum') t.constants = kids(body).filter(c => c.type === 'enum_constant').map(c => (field(c, 'name') || c).text);
  if (kind === 'enum') body = kid(body, 'enum_body_declarations') || body;
  for (const m of kids(body)) member(m, t, kind);
  return t;
}

function member(m, t, kind) {
  switch (m.type) {
    case 'field_declaration': case 'constant_declaration': {
      const ty = typeRef(field(m, 'type'));
      for (const d of kids(m).filter(c => c.type === 'variable_declarator')) t.fields.push({ n: field(d, 'name').text, t: { k: 'type', t: ty }, isStatic: hasMod(m, 'static'), line: line(m), endLine: m.endPosition.row + 1 });
      break; }
    case 'method_declaration': case 'constructor_declaration': {
      const ctor = m.type === 'constructor_declaration', body = field(m, 'body');
      const fn = { name: ctor ? '<init>' : field(m, 'name').text, line: line(m), endLine: m.endPosition.row + 1, ctor,
        params: params(field(m, 'parameters')), ret: ctor ? null : typeRef(field(m, 'type')), tparams: tparams(m),
        abstract: !body && !ctor, isPrivate: hasMod(m, 'private'), isStatic: hasMod(m, 'static'), annotations: annotations(m), calls: [] };
      if (body) { const scope = new Map(fn.params.map(p => [p.n, { k: 'type', t: p.t }])); walk(body, [scope], fn, null); }
      if (!ctor) t.methods.push(fn); else if (fn.calls.length) t.methods.push(fn);
      break; }
    case 'class_declaration': case 'interface_declaration': case 'enum_declaration': case 'record_declaration': t.nested.push(typeDecl(m, t)); break;
  }
}

function params(n) {
  const out = [];
  for (const p of kids(n)) {
    if (p.type === 'formal_parameter') out.push({ n: field(p, 'name').text, t: typeRef(field(p, 'type')) });
    else if (p.type === 'spread_parameter') { const ty = typeRef(kids(p).find(c => /type/.test(c.type) && c.type !== 'variable_declarator'));
      const d = kid(p, 'variable_declarator'); out.push({ n: d ? field(d, 'name').text : '_', t: ty, vararg: true }); }
  }
  return out;
}

const lookup = (scopes, n) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(n)) return scopes[i].get(n); return undefined; };

export function expr(n, scopes) {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': { const v = lookup(scopes, n.text); return v !== undefined ? v : { k: 'name', n: n.text }; }
    case 'this': return { k: 'this' };
    case 'super': return { k: 'super' };
    case 'parenthesized_expression': return expr(kids(n)[0], scopes);
    case 'cast_expression': return { k: 'type', t: typeRef(field(n, 'type')) };
    case 'object_creation_expression': return { k: 'type', t: typeRef(field(n, 'type')) };
    case 'array_creation_expression': return { k: 'type', t: { n: 'Array', args: [typeRef(field(n, 'type'))], array: true } };
    case 'field_access': { const o = field(n, 'object'), f = field(n, 'field').text;
      if (o.type === 'this') return { k: 'name', n: f, own: true };
      return { k: 'field', recv: expr(o, scopes), n: f, text: n.text }; }
    case 'scoped_identifier': return { k: 'name', n: n.text };
    case 'method_invocation': return callExpr(n, scopes);
    case 'string_literal': case 'text_block': return { k: 'lit', t: 'String' };
    case 'decimal_integer_literal': case 'hex_integer_literal': case 'octal_integer_literal': case 'binary_integer_literal': return { k: 'lit', t: /[lL]$/.test(n.text) ? 'long' : 'int' };
    case 'decimal_floating_point_literal': return { k: 'lit', t: /[fF]$/.test(n.text) ? 'float' : 'double' };
    case 'true': case 'false': return { k: 'lit', t: 'boolean' };
    case 'character_literal': return { k: 'lit', t: 'char' };
    case 'null_literal': return { k: 'null' };
    case 'class_literal': return { k: 'type', t: { n: 'Class', args: [typeRef(kids(n)[0])] } };
    case 'binary_expression': { const op = field(n, 'operator')?.text || n.child(1)?.text;
      if (/^(==|!=|<|>|<=|>=|&&|\|\||instanceof)$/.test(op)) return { k: 'lit', t: 'boolean' };
      const l = expr(field(n, 'left'), scopes), r = expr(field(n, 'right'), scopes);
      if (op === '+') return { k: 'plus', a: l, b: r };
      return l; }
    case 'ternary_expression': return expr(field(n, 'consequence'), scopes);
    case 'array_access': return { k: 'elem', of: expr(field(n, 'array'), scopes) };
    case 'assignment_expression': return expr(field(n, 'left'), scopes);
    case 'lambda_expression': case 'method_reference': return { k: 'fn' };
    default: return null;
  }
}

function callExpr(n, scopes) {
  const o = field(n, 'object'), args = kids(field(n, 'arguments'));
  return { k: 'call', recv: o ? expr(o, scopes) : null, n: field(n, 'name').text, argc: args.length, args: args.map(a => expr(a, scopes)) };
}

// what a lambda or anonymous class is handed to, e.g. "taskExecutor.execute(...)"
function via(n) {
  let p = n.parent;
  while (p && p.type !== 'argument_list' && !/statement|block|declaration/.test(p.type)) p = p.parent;
  if (!p || p.type !== 'argument_list') return null;
  const inv = p.parent; if (!inv) return null;
  if (inv.type === 'method_invocation') { const o = field(inv, 'object'); return (o ? o.text.replace(/\s+/g, '') + '.' : '') + field(inv, 'name').text + '(...)'; }
  if (inv.type === 'object_creation_expression') return 'new ' + field(inv, 'type').text + '(...)';
  return null;
}

function walk(n, scopes, fn, ctx) {
  switch (n.type) {
    case 'local_variable_declaration': {
      const tn = field(n, 'type'), isVar = tn && tn.text === 'var', ty = typeRef(tn);
      for (const d of kids(n).filter(c => c.type === 'variable_declarator')) {
        const v = field(d, 'value'); if (v) walk(v, scopes, fn, ctx);
        scopes[scopes.length - 1].set(field(d, 'name').text, isVar ? expr(v, scopes) : { k: 'type', t: ty });
      }
      return; }
    case 'enhanced_for_statement': {
      const v = field(n, 'value'); walk(v, scopes, fn, ctx);
      const tn = field(n, 'type'), s = new Map([[field(n, 'name').text, tn.text === 'var' ? { k: 'elem', of: expr(v, scopes) } : { k: 'type', t: typeRef(tn) }]]);
      walk(field(n, 'body'), [...scopes, s], fn, ctx); return; }
    case 'catch_clause': {
      const p = kid(n, 'catch_formal_parameter'), s = new Map();
      if (p) { const ct = kid(p, 'catch_type'); s.set(field(p, 'name').text, { k: 'type', t: typeRef(kids(ct)[0]) }); }
      walk(field(n, 'body'), [...scopes, s], fn, ctx); return; }
    case 'block': case 'switch_block': case 'for_statement': case 'try_with_resources_statement': {
      const inner = [...scopes, new Map()]; for (const c of kids(n)) walk(c, inner, fn, ctx); return; }
    case 'resource': { const v = field(n, 'value'); if (v) walk(v, scopes, fn, ctx);
      const nm = field(n, 'name'); if (nm) scopes[scopes.length - 1].set(nm.text, field(n, 'type') ? { k: 'type', t: typeRef(field(n, 'type')) } : expr(v, scopes)); return; }
    case 'lambda_expression': {
      const ps = field(n, 'parameters'), s = new Map();
      if (ps) { if (ps.type === 'identifier') s.set(ps.text, null);
        else for (const p of kids(ps)) { if (p.type === 'identifier') s.set(p.text, null); else if (p.type === 'formal_parameter') s.set(field(p, 'name').text, { k: 'type', t: typeRef(field(p, 'type')) }); } }
      const v = via(n);
      walk(field(n, 'body'), [...scopes, s], fn, { kind: 'lambda', via: v, label: v ? `lambda passed to ${v}` : 'lambda' }); return; }
    case 'object_creation_expression': {
      for (const c of kids(n)) if (c.type !== 'class_body') walk(c, scopes, fn, ctx);
      const body = kid(n, 'class_body');
      if (body) { const ty = field(n, 'type').text.replace(/<.*$/, ''), v = via(n);
        for (const m of kids(body)) if (m.type === 'method_declaration') {
          const ps = params(field(m, 'parameters')), s = new Map(ps.map(p => [p.n, { k: 'type', t: p.t }]));
          const label = `anonymous ${ty}.${field(m, 'name').text}()` + (v ? ` passed to ${v}` : '');
          const b = field(m, 'body'); if (b) walk(b, [...scopes, s], fn, { kind: 'anonymous', via: v, label });
        } }
      return; }
    case 'method_invocation': {
      for (const c of kids(n)) walk(c, scopes, fn, ctx);   // receiver and arguments run first
      const e = callExpr(n, scopes);
      fn.calls.push({ line: line(field(n, 'name')), n: e.n, argc: e.argc, recv: e.recv, args: e.args, text: argsText(field(n, 'arguments')), ctx });
      return; }
    case 'method_reference': {
      const parts = kids(n), name = parts[parts.length - 1];
      if (name && name.type === 'identifier' && parts.length >= 2) {
        const left = parts[0];
        const recv = left.type === 'type_identifier' || left.type === 'scoped_type_identifier' || left.type === 'generic_type' ? { k: 'type', t: typeRef(left), static: true } : expr(left, scopes);
        fn.calls.push({ line: line(n), n: name.text, argc: -1, recv, args: [], text: '', ref: true, ctx: { kind: 'ref', label: 'method reference ' + n.text } });
      }
      return; }
  }
  for (const c of kids(n)) walk(c, scopes, fn, ctx);
}

export function argsText(n) {
  if (!n) return '';
  const parts = kids(n).map(a => a.type === 'lambda_expression' ? '{ ... }' : a.text.replace(/\s+/g, ' '));
  let s = parts.join(', ');
  if (s.length > 600) s = s.slice(0, 597) + '...';   // shortened for display later (core.js), kept whole here
  return s;
}
