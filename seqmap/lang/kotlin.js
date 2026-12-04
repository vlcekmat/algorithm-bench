// Kotlin frontend: tree-sitter syntax tree (tree-sitter-grammars/tree-sitter-kotlin) -> file model.
// Same model as the Java frontend; the shared resolver does the typing.

const line = n => n.startPosition.row + 1;
const kids = n => n ? n.namedChildren : [];
const kid = (n, ...types) => kids(n).find(c => types.includes(c.type)) || null;
const tok = (n, word) => { if (!n) return false; for (let i = 0; i < n.childCount; i++) if (n.child(i).type === word) return true; return false; };
const modText = n => { const m = kid(n, 'modifiers'); return m ? m.text : ''; };
const hasMod = (n, w) => new RegExp(`(^|\\s)${w}(\\s|$)`).test(modText(n).replace(/@[\w.]+(\([^)]*\))?/g, ' '));
const annotations = n => { const m = kid(n, 'modifiers'); return m ? kids(m).filter(c => c.type === 'annotation').map(a => a.text.replace(/^@/, '').replace(/\(.*$/s, '')) : []; };
// lambdas handed to these run right away, on the same thread: no "lambda" group in the diagram
const INLINE = new Set(['let', 'run', 'apply', 'also', 'with', 'takeIf', 'takeUnless', 'use', 'forEach', 'forEachIndexed', 'map', 'mapNotNull', 'flatMap', 'filter',
  'filterNot', 'any', 'all', 'none', 'first', 'firstOrNull', 'find', 'sumOf', 'count', 'associate', 'associateBy', 'associateWith', 'groupBy', 'sortedBy', 'onEach',
  'mapIndexed', 'fold', 'reduce', 'repeat', 'synchronized', 'buildList', 'buildMap', 'buildString', 'require', 'check', 'requireNotNull', 'checkNotNull',
  'getOrElse', 'getOrPut', 'orElseGet', 'orElseThrow', 'ifEmpty', 'maxByOrNull', 'minByOrNull', 'partition', 'lazy', 'measureTimeMillis', 'runCatching', 'transaction']);
const IT_IS_RECEIVER = /^(let|also|takeIf|takeUnless|use)$/;
const IT_IS_ELEMENT = /^(forEach|forEachIndexed|map|mapIndexed|mapNotNull|flatMap|filter|filterNot|any|all|none|first|firstOrNull|find|onEach|sumOf|count|associateBy|associateWith|groupBy|sortedBy|maxByOrNull|minByOrNull|partition)$/;

const TYPE_NODES = ['user_type', 'nullable_type', 'function_type', 'parenthesized_type'];
const typeChild = n => kid(n, ...TYPE_NODES);
const tparams = n => kids(kid(n, 'type_parameters')).map(tp => (kid(tp, 'identifier', 'type_identifier') || tp).text);

export function typeRef(n) {
  if (!n) return null;
  switch (n.type) {
    case 'nullable_type': case 'parenthesized_type': case 'type_projection': return typeRef(kids(n)[0]);
    case 'user_type': {
      const ids = kids(n).filter(c => c.type === 'identifier' || c.type === 'type_identifier').map(c => c.text);
      const ta = kids(n).filter(c => c.type === 'type_arguments').pop();
      return { n: ids.join('.'), args: kids(ta).map(p => typeRef(p.type === 'type_projection' ? kids(p)[0] : p)).filter(Boolean) };
    }
    case 'function_type': return { n: 'Function', args: [] };
    default: return { n: n.text.replace(/<.*$/s, '').replace(/\?$/, ''), args: [] };
  }
}

export function extract(tree, path) {
  const fm = { path, lang: 'kotlin', pkg: '', imports: [], types: [], fns: [], props: [] };
  for (const c of kids(tree.rootNode)) {
    if (c.type === 'package_header') fm.pkg = kid(c, 'qualified_identifier', 'identifier')?.text || '';
    else if (c.type === 'import') {
      const q = kid(c, 'qualified_identifier', 'identifier'), alias = kids(c).find(x => x !== q && x.type === 'identifier');
      const star = /\*\s*$/.test(c.text), p = q ? q.text : '';
      fm.imports.push({ path: p, alias: star ? null : alias ? alias.text : p.split('.').pop(), star });
    }
    else if (c.type === 'class_declaration' || c.type === 'object_declaration') fm.types.push(typeDecl(c));
    else if (c.type === 'function_declaration') fm.fns.push(fun(c, false));
    else if (c.type === 'property_declaration') prop(c, fm.props);
  }
  return fm;
}

function typeDecl(n) {
  const isObj = n.type === 'object_declaration' || n.type === 'companion_object';
  const iface = tok(n, 'interface');
  const kind = isObj ? 'object' : iface ? 'interface' : /(^|\s)enum(\s|$)/.test(modText(n)) ? 'enum' : 'class';
  const name = kid(n, 'identifier', 'type_identifier');
  const t = { name: name ? name.text : 'Companion', kind, line: line(n), endLine: n.endPosition.row + 1, abstract: iface || hasMod(n, 'abstract') || hasMod(n, 'sealed'),
    annotations: annotations(n), supers: [], fields: [], methods: [], nested: [], tparams: tparams(n), data: /(^|\s)data(\s|$)/.test(modText(n)) };
  if (kind === 'enum') t.constants = kids(kid(n, 'enum_class_body')).filter(c => c.type === 'enum_entry').map(c => { const i = kid(c, 'identifier', 'simple_identifier'); return i ? i.text : c.text.split(/[\s(]/)[0]; });
  for (const ds of kids(kid(n, 'delegation_specifiers'))) {
    const u = kid(ds, 'user_type', 'constructor_invocation', 'explicit_delegation');
    const ty = u && (u.type === 'user_type' ? u : kid(u, 'user_type'));
    if (ty) t.supers.push(typeRef(ty));
  }
  for (const p of kids(kid(kid(n, 'primary_constructor'), 'class_parameters'))) {
    if (p.type !== 'class_parameter') continue;
    const id = kid(p, 'identifier', 'simple_identifier');
    if (id) t.fields.push({ n: id.text, t: { k: 'type', t: typeRef(typeChild(p)) }, line: line(p), endLine: p.endPosition.row + 1 });
  }
  for (const m of kids(kid(n, 'class_body', 'enum_class_body'))) {
    switch (m.type) {
      case 'function_declaration': t.methods.push(fun(m, iface)); break;
      case 'property_declaration': prop(m, t.fields); break;
      case 'class_declaration': case 'object_declaration': t.nested.push(typeDecl(m)); break;
      case 'companion_object': {   // companion members behave like static members of the class
        const c = typeDecl(m);
        for (const f of c.methods) { f.isStatic = true; t.methods.push(f); }
        t.fields.push(...c.fields); t.nested.push(...c.nested);
        break; }
    }
  }
  return t;
}

function prop(m, into) {
  const vd = kid(m, 'variable_declaration'); if (!vd) return;
  const id = kid(vd, 'identifier', 'simple_identifier'); if (!id) return;
  const ty = typeChild(vd), deleg = kid(m, 'property_delegate');
  const init = kids(m).find(c => c !== vd && c.type !== 'modifiers' && !/getter|setter|property_delegate|type_constraints|type_parameters/.test(c.type));
  let t = ty ? { k: 'type', t: typeRef(ty) } : init ? expr(init, []) : null;
  if (!t && deleg) { const lz = kids(deleg)[0]; const p = lz && lz.type === 'call_expression' ? flatten(lz) : null;   // by lazy { Foo() }
    const lam = p && p.lambdas[0] && (kid(p.lambdas[0], 'lambda_literal') || p.lambdas[0]); const last = lam && kids(lam).filter(c => c.type !== 'lambda_parameters').pop();
    t = last ? expr(last.type === 'statements' ? kids(last).pop() : last, []) : null; }
  into.push({ n: id.text, t, line: m.startPosition.row + 1, endLine: m.endPosition.row + 1 });
}

function params(n) {
  const out = [], all = kids(n);
  for (const p of all) if (p.type === 'parameter') {
    const id = kid(p, 'identifier', 'simple_identifier');
    const prev = p.previousNamedSibling, mods = prev && /modifiers/.test(prev.type) ? prev.text : '';
    out.push({ n: id ? id.text : '_', t: typeRef(typeChild(p)), vararg: /vararg/.test(mods) });
  }
  // a default value sits right after the parameter it belongs to
  for (let i = 0, k = -1; i < all.length; i++) { if (all[i].type === 'parameter') k++; else if (k >= 0 && !/modifiers/.test(all[i].type)) out[k].opt = true; }
  return out;
}

function fun(n, inInterface) {
  const nameN = n.childForFieldName('name') || kid(n, 'identifier', 'simple_identifier');
  const body = kid(n, 'function_body');
  const ps = params(kid(n, 'function_value_parameters'));
  const retN = kids(n).find(c => TYPE_NODES.includes(c.type) && c.previousSibling && c.previousSibling.type === ':');
  const fn = { name: nameN ? nameN.text : '?', line: line(n), endLine: n.endPosition.row + 1, params: ps, tparams: tparams(n),
    abstract: !body && (inInterface || hasMod(n, 'abstract')), isPrivate: hasMod(n, 'private'), isStatic: false,
    annotations: annotations(n), calls: [], ret: retN ? typeRef(retN) : null };
  if (body) {
    const scope = new Map(ps.map(p => [p.n, { k: 'type', t: p.t }]));
    const b = kids(body)[0];
    if (b) {
      walk(b, [scope], fn, null);
      if (!fn.ret && b.type !== 'block') fn.ret = expr(b, [scope]) || null;   // fun f() = expr: type of the expression
    }
  }
  return fn;
}

const lookup = (scopes, n) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(n)) return scopes[i].get(n); return undefined; };
const argExpr = a => { const ks = kids(a); return ks[ks.length - 1] || null; };   // value_argument: [label =] expr

// call_expression -> { recvNode, nameN, args[], lambdas[] }
function callParts(n) {
  const callee = kids(n)[0]; if (!callee) return null;
  let recvNode = null, nameN = null;
  if (callee.type === 'navigation_expression') { const ks = kids(callee); recvNode = ks[0]; nameN = ks[ks.length - 1]; if (ks.length < 2 || !/identifier/.test(nameN.type)) return null; }
  else if (callee.type === 'identifier' || callee.type === 'simple_identifier') nameN = callee;
  else return null;
  return { recvNode, nameN, args: kids(kid(n, 'value_arguments')).map(argExpr), lambdas: kids(n).filter(c => c.type === 'annotated_lambda') };
}
// `x.f(a) { }` can parse as call(call(x.f, (a)), lambda): fold the trailing lambda into the inner call
function flatten(n) {
  const first = kids(n)[0];
  if (first && first.type === 'call_expression' && !kid(n, 'value_arguments') && kid(n, 'annotated_lambda')) {
    const inner = callParts(first); if (inner) { inner.lambdas = inner.lambdas.concat(kids(n).filter(c => c.type === 'annotated_lambda')); inner.inner = first; return inner; }
  }
  return callParts(n);
}

export function expr(n, scopes) {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': case 'simple_identifier': { const v = lookup(scopes, n.text); return v !== undefined ? v : { k: 'name', n: n.text }; }
    case 'this_expression': return { k: 'this' };
    case 'super_expression': return { k: 'super' };
    case 'parenthesized_expression': return expr(kids(n)[0], scopes);
    case 'string_literal': case 'multiline_string_literal': return { k: 'lit', t: 'String' };
    case 'number_literal': case 'integer_literal': return { k: 'lit', t: /[lL]$/.test(n.text) ? 'long' : /\./.test(n.text) ? 'double' : 'int' };
    case 'long_literal': return { k: 'lit', t: 'long' };
    case 'real_literal': case 'float_literal': return { k: 'lit', t: 'double' };
    case 'boolean_literal': return { k: 'lit', t: 'boolean' };
    case 'character_literal': return { k: 'lit', t: 'char' };
    case 'null': case 'null_literal': return { k: 'null' };
    case 'as_expression': return { k: 'type', t: typeRef(typeChild(n)) };
    case 'unary_expression': case 'postfix_expression': return expr(n.childForFieldName('argument') || kids(n)[0], scopes);   // x!!
    case 'navigation_expression': {
      const ks = kids(n), r = ks[0], last = ks[ks.length - 1];
      if (r.type === 'this_expression' && !kid(r, 'identifier')) return { k: 'name', n: last.text, own: true };
      return { k: 'field', recv: expr(r, scopes), n: last.text, text: n.text };
    }
    case 'call_expression': {
      const p = flatten(n); if (!p) return null;
      const name = p.nameN.text;
      if (p.recvNode && /^(also|apply|takeIf|takeUnless)$/.test(name)) return expr(p.recvNode, scopes);
      return { k: 'call', recv: p.recvNode ? expr(p.recvNode, scopes) : null, n: name, argc: p.args.length + p.lambdas.length, args: p.args.map(a => expr(a, scopes)) };
    }
    case 'binary_expression': case 'additive_expression': case 'multiplicative_expression': case 'comparison_expression': case 'equality_expression':
    case 'conjunction_expression': case 'disjunction_expression': case 'elvis_expression': case 'range_expression': case 'infix_expression': case 'check_expression': {
      const ks = kids(n), op = n.child(1) ? n.child(1).text : '';
      if (/^(==|!=|===|!==|<|>|<=|>=|&&|\|\||is|!is|in|!in)$/.test(op) || /comparison|equality|conjunction|disjunction|check/.test(n.type)) return { k: 'lit', t: 'boolean' };
      if (op === '+') return { k: 'plus', a: expr(ks[0], scopes), b: expr(ks[ks.length - 1], scopes) };
      return expr(ks[0], scopes); }
    case 'lambda_literal': case 'anonymous_function': case 'callable_reference': return { k: 'fn' };
    case 'object_literal': { const ds = kid(n, 'delegation_specifiers'), u = ds && kids(ds)[0], ty = u && (u.type === 'user_type' ? u : kid(u, 'user_type')); return ty ? { k: 'type', t: typeRef(ty) } : null; }
    case 'indexing_expression': return { k: 'elem', of: expr(kids(n)[0], scopes) };
    default: return null;
  }
}

function lambdaScope(lam, recvExpr, fname) {
  const s = new Map(), lit = kid(lam, 'lambda_literal') || lam;
  const itType = recvExpr && IT_IS_RECEIVER.test(fname) ? recvExpr : recvExpr && IT_IS_ELEMENT.test(fname) ? { k: 'elem', of: recvExpr } : null;
  const ps = kid(lit, 'lambda_parameters');
  if (ps) { const names = kids(ps).map(p => p.type === 'identifier' ? p : kid(p, 'identifier', 'simple_identifier')).filter(Boolean);
    names.forEach((p, i) => s.set(p.text, i === 0 ? itType : null)); }
  else s.set('it', itType);
  return { s, body: lit };
}

const viaText = p => (p.recvNode ? p.recvNode.text.replace(/\s+/g, '') + '.' : '') + p.nameN.text + '(...)';
function viaOf(n) {
  let p = n.parent;
  while (p && p.type !== 'value_arguments' && p.type !== 'annotated_lambda' && !/statement|block|declaration/.test(p.type)) p = p.parent;
  if (!p || !p.parent) return null;
  const call = p.parent.type === 'call_expression' ? p.parent : null;
  const c = call && flatten(call); return c ? viaText(c) : null;
}

function walk(n, scopes, fn, ctx) {
  if (!n) return;
  switch (n.type) {
    case 'property_declaration': {   // local val / var
      const vd = kid(n, 'variable_declaration'), md = kid(n, 'multi_variable_declaration');
      const init = kids(n).find(c => c !== vd && c !== md && !/modifiers|property_delegate/.test(c.type));
      if (init) walk(init, scopes, fn, ctx);
      const top = scopes[scopes.length - 1];
      if (vd) { const id = kid(vd, 'identifier', 'simple_identifier'), ty = typeChild(vd); if (id) top.set(id.text, ty ? { k: 'type', t: typeRef(ty) } : expr(init, scopes)); }
      if (md) for (const v of kids(md)) { const id = kid(v, 'identifier', 'simple_identifier'); if (id) top.set(id.text, typeChild(v) ? { k: 'type', t: typeRef(typeChild(v)) } : null); }
      return; }
    case 'for_statement': {
      const vd = kid(n, 'variable_declaration', 'multi_variable_declaration');
      const rest = kids(n).filter(c => c !== vd && !/annotation/.test(c.type));
      const coll = rest[0], body = rest.slice(1);
      walk(coll, scopes, fn, ctx);
      const s = new Map();
      if (vd && vd.type === 'variable_declaration') { const id = kid(vd, 'identifier', 'simple_identifier'), ty = typeChild(vd); if (id) s.set(id.text, ty ? { k: 'type', t: typeRef(ty) } : { k: 'elem', of: expr(coll, scopes) }); }
      for (const c of body) walk(c, [...scopes, s], fn, ctx);
      return; }
    case 'catch_block': {
      const id = kid(n, 'identifier', 'simple_identifier'), ty = typeChild(n), s = new Map();
      if (id) s.set(id.text, ty ? { k: 'type', t: typeRef(ty) } : null);
      for (const c of kids(n)) if (c !== id && c !== ty) walk(c, [...scopes, s], fn, ctx);
      return; }
    case 'block': case 'statements': case 'control_structure_body': {
      const inner = [...scopes, new Map()]; for (const c of kids(n)) walk(c, inner, fn, ctx); return; }
    case 'object_literal': {   // object : Runnable { override fun run() { ... } }
      const ds = kid(n, 'delegation_specifiers'), u = ds && kids(ds)[0];
      const tyName = u ? u.text.replace(/\(.*$/s, '').replace(/<.*$/s, '') : 'object', v = viaOf(n);
      for (const m of kids(kid(n, 'class_body'))) if (m.type === 'function_declaration') {
        const ps = params(kid(m, 'function_value_parameters')), s = new Map(ps.map(p => [p.n, { k: 'type', t: p.t }]));
        const b = kid(m, 'function_body'), nm = m.childForFieldName('name') || kid(m, 'identifier');
        if (b) walk(kids(b)[0], [...scopes, s], fn, { kind: 'anonymous', via: v, label: `anonymous ${tyName}.${nm ? nm.text : '?'}()` + (v ? ` passed to ${v}` : '') });
      }
      return; }
    case 'call_expression': {
      const p = flatten(n);
      if (!p) { for (const c of kids(n)) walk(c, scopes, fn, ctx); return; }
      if (p.recvNode) walk(p.recvNode, scopes, fn, ctx);
      for (const a of p.args) walk(a, scopes, fn, ctx);
      const name = p.nameN.text, recv = p.recvNode ? expr(p.recvNode, scopes) : null;
      for (const lam of p.lambdas) {
        const { s, body } = lambdaScope(lam, recv, name);
        const lctx = INLINE.has(name) ? ctx : { kind: 'lambda', via: viaText(p), label: `lambda passed to ${viaText(p)}` };
        for (const c of kids(body)) if (c.type !== 'lambda_parameters') walk(c, [...scopes, s], fn, lctx);
      }
      fn.calls.push({ line: line(p.nameN), n: name, argc: p.args.length + p.lambdas.length, recv, args: p.args.map(a => expr(a, scopes)), text: argsText(p), ctx });
      return; }
    case 'lambda_literal': {   // a lambda passed as a plain argument f({ ... }) or stored: val g = { ... }
      const v = viaOf(n), { s, body } = lambdaScope(n, null, '');
      for (const c of kids(body)) if (c.type !== 'lambda_parameters') walk(c, [...scopes, s], fn, { kind: 'lambda', via: v, label: v ? `lambda passed to ${v}` : 'lambda' });
      return; }
    case 'callable_reference': {   // ::helper, this::helper, Foo::bar
      const ks = kids(n), name = ks[ks.length - 1];
      if (name && /identifier/.test(name.type)) {
        const left = ks.length > 1 ? ks[0] : null;
        const recv = left ? (/type/.test(left.type) ? { k: 'type', t: typeRef(left), static: true } : expr(left, scopes)) : null;
        fn.calls.push({ line: line(n), n: name.text, argc: -1, recv, args: [], text: '', ref: true, ctx: { kind: 'ref', label: 'function reference ' + n.text } });
      }
      return; }
  }
  for (const c of kids(n)) walk(c, scopes, fn, ctx);
}

function argsText(p) {
  const parts = p.args.map(a => a ? (a.type === 'lambda_literal' ? '{ ... }' : a.text.replace(/\s+/g, ' ')) : '');
  if (p.lambdas.length) parts.push('{ ... }');
  let s = parts.join(', ');
  if (s.length > 600) s = s.slice(0, 597) + '...';   // shortened for display later (core.js), kept whole here
  return s;
}
