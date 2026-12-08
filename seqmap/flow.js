// Detailed mode: one method's body as a flow of statements (assignments, calls, if / else, loops, try, switch / when,
// return, throw), its variables, and where each statement calls into the project. Syntax only, per language;
// the call graph adds which method a statement calls.
//
// flow model:
//   { method, file, line, params: [{ n, t }], locals: [{ n, t, line }], body: [stmt] }
//   stmt: { k: 'stmt', text, line, assign? }          plain statement (declaration, assignment, call)
//         { k: 'if', cond, then: [stmt], else: [stmt] | null, line }
//         { k: 'loop', kind: 'for' | 'foreach' | 'while' | 'do', head, body: [stmt], line }
//         { k: 'try', body, catches: [{ head, body }], fin: [stmt] | null, line }
//         { k: 'switch', subject, cases: [{ label, body }], line }
//         { k: 'block', head, body, line }                 synchronized (x) { ... }
//         { k: 'return' | 'throw', text, line }   { k: 'break' | 'continue', text, line }
//   every stmt may get calls: [{ id, label }] (project methods called on its line) and diff: 'added' | 'changed'

const kids = n => n ? n.namedChildren : [];
// (looked up by position: childForFieldName misses some fields of the Kotlin grammar)
const field = (n, f) => { if (!n) return null; for (let i = 0; i < n.childCount; i++) if (n.fieldNameForChild(i) === f) return n.child(i); return null; };
const line = n => n.startPosition.row + 1;
const MAX = 90;
export const clip = s => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > MAX ? s.slice(0, MAX - 3) + '...' : s; };
const unparen = s => String(s).replace(/^\((.*)\)$/s, '$1');
const headOf = (n, body) => clip(n.text.slice(0, body ? body.startIndex - n.startIndex : undefined).replace(/\{\s*$/, ''));
// Java lambdas and Kotlin trailing lambdas with a block shrink to { ... }
const bodyless = n => { let s = n.text; for (const c of descendants(n, x => (x.type === 'lambda_expression' && field(x, 'body') && (field(x, 'body').type === 'block' || field(x, 'body').type === 'compound_statement')) || x.type === 'annotated_lambda' || x.type === 'lambda_literal' || (x.type === 'class_body' && x.parent && x.parent.type === 'object_creation_expression')))
  s = s.replace(c.text, c.type === 'class_body' ? '{ ... }' : c.type === 'lambda_expression' && field(c, 'captures') ? c.text.slice(0, field(c, 'body').startIndex - c.startIndex) + '{ ... }' : c.type === 'lambda_expression' ? field(c, 'parameters') ? field(c, 'parameters').text + ' -> { ... }' : '{ ... }' : '{ ... }'); return clip(s); };
function descendants(n, pred, acc = []) { for (const c of kids(n)) { if (pred(c)) acc.push(c); else descendants(c, pred, acc); } return acc; }

// a plain statement spans its lines (a call inside a multi-line lambda still belongs to it)
const withEnd = (n, r) => { for (const x of r) if (!x.endLine && (x.k === 'stmt' || x.k === 'return' || x.k === 'throw') && x.line === line(n)) x.endLine = n.endPosition.row + 1; return r; };

// ---------------- Java ----------------
const java = {
  method: n => /^(method_declaration|constructor_declaration|compact_constructor_declaration)$/.test(n.type),
  params(m) { return kids(field(m, 'parameters')).filter(p => /formal_parameter|spread_parameter/.test(p.type)).map(p => ({ n: (field(p, 'name') || kids(p).at(-1)).text, t: (field(p, 'type') || kids(p)[0]).text })); },
  body: m => field(m, 'body'),
  stmts(n, V) { return n && n.type === 'block' ? kids(n).flatMap(c => java.stmt(c, V)) : n ? java.stmt(n, V) : []; },
  stmt(n, V) { return withEnd(n, java.stmt0(n, V)); },
  stmt0(n, V) {
    const L = line(n);
    switch (n.type) {
      case 'block': return java.stmts(n, V);
      case 'line_comment': case 'block_comment': case ';': return [];
      case 'labeled_statement': return java.stmt(kids(n).at(-1), V);
      case 'local_variable_declaration': {
        const t = field(n, 'type').text;
        for (const d of kids(n).filter(c => c.type === 'variable_declarator')) V.push({ n: field(d, 'name').text, t: t === 'var' && field(d, 'value') ? inferJava(field(d, 'value')) || 'var' : t, line: L });
        return [{ k: 'stmt', text: bodyless(n).replace(/;$/, ''), line: L, assign: kids(n).filter(c => c.type === 'variable_declarator').map(d => field(d, 'name').text).join(', ') }]; }
      case 'expression_statement': { const e = kids(n)[0]; const a = e && e.type === 'assignment_expression' ? field(e, 'left').text : e && e.type === 'update_expression' ? kids(e)[0].text : null;
        return [{ k: 'stmt', text: bodyless(n).replace(/;$/, ''), line: L, assign: a }]; }
      case 'if_statement': return [{ k: 'if', cond: clip(unparen(field(n, 'condition').text)), then: java.stmts(field(n, 'consequence'), V), else: field(n, 'alternative') ? java.stmts(field(n, 'alternative'), V) : null, line: L }];
      case 'enhanced_for_statement': V.push({ n: field(n, 'name').text, t: field(n, 'type').text, line: L });
        return [{ k: 'loop', kind: 'foreach', head: headOf(n, field(n, 'body')), var: field(n, 'name').text, body: java.stmts(field(n, 'body'), V), line: L }];
      case 'for_statement': for (const d of kids(n).filter(c => c.type === 'local_variable_declaration')) { const t = field(d, 'type').text; for (const v of kids(d).filter(c => c.type === 'variable_declarator')) V.push({ n: field(v, 'name').text, t, line: L }); }
        return [{ k: 'loop', kind: 'for', head: headOf(n, field(n, 'body')), body: java.stmts(field(n, 'body'), V), line: L }];
      case 'while_statement': return [{ k: 'loop', kind: 'while', head: 'while ' + clip(field(n, 'condition').text), body: java.stmts(field(n, 'body'), V), line: L }];
      case 'do_statement': return [{ k: 'loop', kind: 'do', head: 'do ... while ' + clip(field(n, 'condition').text), body: java.stmts(field(n, 'body'), V), line: L }];
      case 'try_statement': case 'try_with_resources_statement': {
        const res = field(n, 'resources'); if (res) for (const r of kids(res)) if (field(r, 'name')) V.push({ n: field(r, 'name').text, t: field(r, 'type') ? field(r, 'type').text : 'var', line: L });
        const catches = kids(n).filter(c => c.type === 'catch_clause').map(c => { const p = kids(c).find(x => x.type === 'catch_formal_parameter');
          if (p) V.push({ n: field(p, 'name') ? field(p, 'name').text : kids(p).at(-1).text, t: (kids(p).find(x => x.type === 'catch_type') || p).text, line: line(c) });
          return { head: 'catch (' + clip(p ? p.text : '') + ')', body: java.stmts(field(c, 'body') || kids(c).at(-1), V) }; });
        const fin = kids(n).find(c => c.type === 'finally_clause');
        return [{ k: 'try', head: res ? 'try ' + clip(res.text) : 'try', body: java.stmts(field(n, 'body'), V), catches, fin: fin ? java.stmts(kids(fin).at(-1), V) : null, line: L }]; }
      case 'switch_expression': case 'switch_statement': {
        const cases = [];
        for (const g of kids(field(n, 'body'))) {
          if (g.type === 'switch_block_statement_group') { const labels = kids(g).filter(c => c.type === 'switch_label'); cases.push({ label: labels.map(l => clip(l.text)).join(', '), body: kids(g).filter(c => c.type !== 'switch_label').flatMap(c => java.stmt(c, V)) }); }
          else if (g.type === 'switch_rule') { const lab = kids(g)[0], b = kids(g).at(-1); cases.push({ label: clip(lab.text), body: b.type === 'block' ? java.stmts(b, V) : b.type === 'expression_statement' || b.type === 'throw_statement' ? java.stmt(b, V) : [{ k: 'stmt', text: bodyless(b), line: line(b) }] }); }
        }
        return [{ k: 'switch', subject: clip(unparen(field(n, 'condition').text)), cases, line: L }]; }
      case 'synchronized_statement': return [{ k: 'block', head: headOf(n, field(n, 'body')), body: java.stmts(field(n, 'body'), V), line: L }];
      case 'return_statement': return [{ k: 'return', text: bodyless(n).replace(/;$/, ''), line: L }];
      case 'yield_statement': return [{ k: 'return', text: bodyless(n).replace(/;$/, ''), line: L }];
      case 'throw_statement': return [{ k: 'throw', text: bodyless(n).replace(/;$/, ''), line: L }];
      case 'break_statement': return [{ k: 'break', text: n.text.replace(/;$/, ''), line: L }];
      case 'continue_statement': return [{ k: 'continue', text: n.text.replace(/;$/, ''), line: L }];
      default: return [{ k: 'stmt', text: bodyless(n).replace(/;$/, ''), line: L }];
    }
  },
};
function inferJava(v) {
  if (v.type === 'object_creation_expression') return field(v, 'type').text;
  if (v.type === 'array_creation_expression') return field(v, 'type').text + '[]';
  if (v.type === 'string_literal') return 'String';
  if (/integer_literal/.test(v.type)) return 'int';
  if (/floating_point_literal/.test(v.type)) return 'double';
  if (v.type === 'true' || v.type === 'false') return 'boolean';
  return null;
}

// ---------------- Kotlin ----------------
const KT_COLL = /^(listOf|mutableListOf|arrayListOf|emptyList|setOf|mutableSetOf|hashSetOf|emptySet|mapOf|mutableMapOf|hashMapOf|linkedMapOf|emptyMap|arrayOf|intArrayOf|ArrayList|HashMap|HashSet|LinkedList|ArrayDeque)$/;
const kotlin = {
  method: n => n.type === 'function_declaration' || n.type === 'secondary_constructor' || n.type === 'anonymous_initializer',
  params(m) { const ps = kids(m).find(c => c.type === 'function_value_parameters'); return kids(ps).filter(p => p.type === 'parameter').map(p => ({ n: kids(p)[0].text, t: (kids(p).find(c => /type$/.test(c.type)) || { text: '?' }).text })); },
  body(m) { const b = kids(m).find(c => c.type === 'function_body' || c.type === 'block' || c.type === 'statements'); if (!b) return null; const blk = kids(b).find(c => c.type === 'block'); return blk || b; },
  stmts(n, V) { if (!n) return []; if (n.type === 'block' || n.type === 'statements' || n.type === 'function_body' || n.type === 'control_structure_body') return kids(n).flatMap(c => kotlin.stmt(c, V)); return kotlin.stmt(n, V); },
  stmt(n, V) { return withEnd(n, kotlin.stmt0(n, V)); },
  stmt0(n, V) {
    const L = line(n);
    switch (n.type) {
      case 'line_comment': case 'multiline_comment': case 'label': return [];
      case 'block': case 'statements': case 'control_structure_body': return kotlin.stmts(n, V);
      case 'function_body': { const k = kids(n); return k.length === 1 && k[0].type !== 'block' ? [{ k: 'return', text: 'return ' + bodyless(k[0]), line: L }] : kotlin.stmts(n, V); }
      case 'property_declaration': {
        const vd = kids(n).find(c => c.type === 'variable_declaration'), multi = kids(n).find(c => c.type === 'multi_variable_declaration');
        const init = kids(n).filter(c => !(vd && c.id === vd.id) && !(multi && c.id === multi.id) && !/modifiers|type_constraints|getter|setter|property_delegate/.test(c.type)).at(-1);
        if (vd) { const ty = kids(vd).find(c => /type$/.test(c.type)); V.push({ n: kids(vd)[0].text, t: ty ? ty.text : init ? inferKt(init) || 'val' : '?', line: L }); }
        if (multi) for (const d of kids(multi)) V.push({ n: kids(d)[0].text, t: (kids(d).find(c => /type$/.test(c.type)) || { text: 'val' }).text, line: L });
        // val x = if (...) a else b / when: keep it one statement (the value is the point)
        return [{ k: 'stmt', text: bodyless(n), line: L, assign: vd ? kids(vd)[0].text : multi ? kids(multi).map(d => kids(d)[0].text).join(', ') : null }]; }
      case 'assignment': return [{ k: 'stmt', text: bodyless(n), line: L, assign: (field(n, 'left') || kids(n)[0]).text }];
      case 'if_expression': { const c = field(n, 'condition'), rest = kids(n).filter(x => !c || x.id !== c.id);
        return [{ k: 'if', cond: clip(c ? c.text : ''), then: kotlin.stmts(rest[0], V), else: rest[1] ? kotlin.stmts(rest[1], V) : null, line: L }]; }
      case 'for_statement': { const ks = kids(n), body = ks.at(-1);
        for (const c of ks) { if (c.type === 'variable_declaration') V.push({ n: kids(c)[0].text, t: (kids(c).find(x => /type$/.test(x.type)) || { text: 'element' }).text, line: L });
          if (c.type === 'multi_variable_declaration') for (const d of kids(c)) V.push({ n: kids(d)[0].text, t: 'element', line: L }); }
        const lv = ks.find(c => c.type === 'variable_declaration');
        return [{ k: 'loop', kind: 'foreach', head: headOf(n, body), var: lv ? kids(lv)[0].text : null, body: kotlin.stmts(body, V), line: L }]; }
      case 'while_statement': { const ks = kids(n), body = ks.length > 1 ? ks.at(-1) : null;
        return [{ k: 'loop', kind: 'while', head: 'while (' + clip(ks[0].text) + ')', body: body ? kotlin.stmts(body, V) : [], line: L }]; }
      case 'do_while_statement': { const ks = kids(n), body = ks.find(c => c.type === 'block' || c.type === 'control_structure_body'), cond = ks.filter(c => !body || c.id !== body.id).at(-1);
        return [{ k: 'loop', kind: 'do', head: 'do ... while (' + clip(cond ? cond.text : '') + ')', body: kotlin.stmts(body, V), line: L }]; }
      case 'try_expression': { const ks = kids(n);
        const catches = ks.filter(c => c.type === 'catch_block').map(c => { const id = kids(c).find(x => x.type === 'identifier' || x.type === 'simple_identifier'), ty = kids(c).find(x => /type$/.test(x.type));
          if (id) V.push({ n: id.text, t: ty ? ty.text : 'Throwable', line: line(c) });
          return { head: headOf(c, kids(c).find(x => x.type === 'block')), body: kotlin.stmts(kids(c).find(x => x.type === 'block'), V) }; });
        const fin = ks.find(c => c.type === 'finally_block');
        return [{ k: 'try', head: 'try', body: kotlin.stmts(ks.find(c => c.type === 'block'), V), catches, fin: fin ? kotlin.stmts(kids(fin).find(x => x.type === 'block'), V) : null, line: L }]; }
      case 'when_expression': { const subj = kids(n).find(c => c.type === 'when_subject');
        const cases = kids(n).filter(c => c.type === 'when_entry').map(e => { const ks = kids(e), body = ks.at(-1), isElse = /^else\b/.test(e.text);
          return { label: isElse ? 'else' : clip(ks.slice(0, -1).map(x => x.text).join(', ')), body: kotlin.stmts(body, V) }; });
        return [{ k: 'switch', subject: subj ? clip(unparen(subj.text)) : '', cases, line: L, when: true }]; }
      case 'return_expression': return [{ k: 'return', text: bodyless(n), line: L }];
      case 'throw_expression': return [{ k: 'throw', text: bodyless(n), line: L }];
      case 'jump_expression': return [{ k: /^throw/.test(n.text) ? 'throw' : /^return/.test(n.text) ? 'return' : /^break/.test(n.text) ? 'break' : 'continue', text: bodyless(n), line: L }];
      case 'identifier': case 'simple_identifier': if (/^(break|continue)(@\w+)?$/.test(n.text)) return [{ k: n.text.startsWith('break') ? 'break' : 'continue', text: n.text, line: L }]; break;
      case 'call_expression': {
        // xs.forEach { x -> ... } reads as a loop
        const callee = kids(n)[0], name = callee && callee.type === 'navigation_expression' ? kids(callee).at(-1).text : callee ? callee.text : '';
        const lam = kids(n).find(c => c.type === 'annotated_lambda'), lit = lam && kids(lam).find(c => c.type === 'lambda_literal');
        // x?.let { ... } runs only when x is not null
        if (lit && name === 'let' && callee.type === 'navigation_expression' && /\?\.\s*let$/.test(callee.text)) {
          const recv = clip(callee.text.replace(/\?\.\s*let$/, '')), ps = kids(lit).find(c => c.type === 'lambda_parameters'), it = ps ? ps.text : 'it';
          V.push({ n: it, t: 'value of ' + recv, line: L });
          return [{ k: 'if', cond: recv + ' != null', then: kids(lit).filter(c => c.type !== 'lambda_parameters').flatMap(c => kotlin.stmts(c, V)), else: null, line: L }]; }
        if (lit && /^(forEach|forEachIndexed|repeat)$/.test(name)) {
          const ps = kids(lit).find(c => c.type === 'lambda_parameters'), it = ps ? ps.text : 'it';
          if (name !== 'repeat') V.push({ n: it, t: 'element', line: L });
          return [{ k: 'loop', kind: 'foreach', head: clip(n.text.slice(0, lam.startIndex - n.startIndex)) + ` { ${it} -> }`, body: kids(lit).filter(c => c.type !== 'lambda_parameters').flatMap(c => kotlin.stmts(c, V)), line: L }]; }
        break; }
    }
    return [{ k: 'stmt', text: bodyless(n), line: L }];
  },
};
function inferKt(v) {
  if (v.type === 'call_expression') { const c = kids(v)[0]; const name = c ? c.text : ''; const ta = kids(v).find(x => x.type === 'type_arguments');
    if (KT_COLL.test(name)) return name.replace(/^(mutable|arrayList|hashSet|linkedMap|hash|empty)/i, m => '').replace(/Of$/, '').replace(/^(list|set|map|array)$/i, w => w[0].toUpperCase() + w.slice(1)) + (ta ? ta.text : '');
    if (/^[A-Z]/.test(name)) return name + (ta ? ta.text : ''); }
  if (v.type === 'string_literal') return 'String';
  if (v.type === 'number_literal' || v.type === 'integer_literal') return 'Int';
  if (v.type === 'boolean_literal') return 'Boolean';
  return null;
}

// ---------------- Python ----------------
const pyHead = (n, body) => clip(n.text.slice(0, body ? body.startIndex - n.startIndex : undefined).replace(/:\s*$/, ''));
const isDoc = c => c.type === 'expression_statement' && kids(c)[0] && kids(c)[0].type === 'string';
const python = {
  method: n => n.type === 'function_definition',
  params(m) { const out = [];
    for (const p of kids(field(m, 'parameters'))) {
      const id = p.type === 'identifier' ? p : field(p, 'name') || kids(p).find(c => c.type === 'identifier' || /splat_pattern/.test(c.type));
      if (!id) continue; const nm = /splat_pattern/.test(id.type) ? (kids(id)[0] || id).text : id.text;
      if (/^(self|cls)$/.test(nm) && !out.length) continue;
      const ty = field(p, 'type'); out.push({ n: nm, t: ty ? ty.text : p.type === 'default_parameter' || p.type === 'typed_default_parameter' ? (ty ? ty.text : 'value') : '?' }); }
    return out; },
  body: m => field(m, 'body'),
  stmts(n, V) { if (!n) return []; if (n.type === 'block') return kids(n).flatMap(c => python.stmt(c, V)); return python.stmt(n, V); },
  stmt(n, V) { return withEnd(n, python.stmt0(n, V)); },
  stmt0(n, V) {
    const L = line(n);
    const seen = nm => V.some(v => v.n === nm);
    switch (n.type) {
      case 'comment': case 'pass_statement': case 'global_statement': case 'nonlocal_statement': return [];
      case 'block': return python.stmts(n, V);
      case 'expression_statement': {
        if (isDoc(n)) return [];
        const e = kids(n)[0];
        if (e && (e.type === 'assignment' || e.type === 'augmented_assignment')) {
          const left = field(e, 'left'), ty = field(e, 'type'), right = field(e, 'right');
          const names = left ? (left.type === 'identifier' ? [left.text] : /pattern_list|tuple|list_pattern/.test(left.type) ? kids(left).filter(c => c.type === 'identifier').map(c => c.text) : []) : [];
          for (const nm of names) if (!seen(nm)) V.push({ n: nm, t: ty ? ty.text : right ? inferPy(right) || 'value' : 'value', line: L });
          return [{ k: 'stmt', text: bodyless(n), line: L, assign: left ? left.text : null }]; }
        return [{ k: 'stmt', text: bodyless(n), line: L }]; }
      case 'if_statement': {
        // elif chains become nested ifs in the else branch
        const alts = kids(n).filter(c => c.type === 'elif_clause' || c.type === 'else_clause');
        const build = (cond, cons, rest) => ({ k: 'if', cond: clip(cond.text), then: python.stmts(cons, V), line: line(cond), else: rest.length ? rest[0].type === 'else_clause' ? python.stmts(field(rest[0], 'body') || kids(rest[0]).at(-1), V) : [build(field(rest[0], 'condition'), field(rest[0], 'consequence'), rest.slice(1))] : null });
        const r = build(field(n, 'condition'), field(n, 'consequence'), alts); r.line = L; return [r]; }
      case 'for_statement': { const left = field(n, 'left'), right = field(n, 'right');
        for (const nm of left.type === 'identifier' ? [left.text] : kids(left).filter(c => c.type === 'identifier').map(c => c.text)) if (!seen(nm)) V.push({ n: nm, t: 'element', line: L });
        return [{ k: 'loop', kind: 'foreach', head: clip(`for ${left.text} in ${right.text}`), var: left.text, body: python.stmts(field(n, 'body'), V), line: L }]; }
      case 'while_statement': return [{ k: 'loop', kind: 'while', head: 'while ' + clip(field(n, 'condition').text), body: python.stmts(field(n, 'body'), V), line: L }];
      case 'try_statement': {
        const ks = kids(n), body = field(n, 'body') || ks.find(c => c.type === 'block');
        const catches = ks.filter(c => c.type === 'except_clause' || c.type === 'except_group_clause').map(c => {
          const v = kids(c).find(x => x.type !== 'block'), blk = kids(c).find(x => x.type === 'block');
          if (v && v.type === 'as_pattern') { const tgt = kids(v).find(x => x.type === 'as_pattern_target'); if (tgt && !seen(tgt.text)) V.push({ n: tgt.text, t: kids(v)[0].text, line: line(c) }); }
          return { head: 'except' + (v ? ' ' + clip(v.text) : ''), body: python.stmts(blk, V) }; });
        const els = ks.find(c => c.type === 'else_clause'), fin = ks.find(c => c.type === 'finally_clause');
        // try ... else: the else part runs when nothing failed, so it continues the try body
        const tb = python.stmts(body, V).concat(els ? python.stmts(field(els, 'body') || kids(els).at(-1), V) : []);
        return [{ k: 'try', head: 'try', body: tb, catches, fin: fin ? python.stmts(kids(fin).find(x => x.type === 'block'), V) : null, line: L }]; }
      case 'with_statement': {
        for (const it of kids(kids(n).find(c => c.type === 'with_clause'))) { const v = field(it, 'value'); if (v && v.type === 'as_pattern') { const tgt = kids(v).find(x => x.type === 'as_pattern_target'); if (tgt && !seen(tgt.text)) V.push({ n: tgt.text, t: inferPy(kids(v)[0]) || 'value', line: L }); } }
        return [{ k: 'block', head: pyHead(n, field(n, 'body')), body: python.stmts(field(n, 'body'), V), line: L }]; }
      case 'match_statement': {
        const cases = kids(field(n, 'body')).filter(c => c.type === 'case_clause').map(c => { const pats = kids(c).filter(x => x.type !== 'block'), blk = field(c, 'consequence') || kids(c).find(x => x.type === 'block');
          const lab = pats.map(x => x.text).join(', '); return { label: lab === '_' ? 'else' : clip(lab), body: python.stmts(blk, V) }; });
        return [{ k: 'switch', subject: clip(field(n, 'subject').text), cases, line: L }]; }
      case 'return_statement': return [{ k: 'return', text: bodyless(n), line: L }];
      case 'raise_statement': return [{ k: 'throw', text: bodyless(n), line: L }];
      case 'break_statement': return [{ k: 'break', text: 'break', line: L }];
      case 'continue_statement': return [{ k: 'continue', text: 'continue', line: L }];
      case 'function_definition': case 'class_definition': case 'decorated_definition': { const d = n.type === 'decorated_definition' ? field(n, 'definition') : n;
        return [{ k: 'stmt', text: clip(pyHead(d, field(d, 'body'))), line: L }]; }
    }
    return [{ k: 'stmt', text: bodyless(n), line: L }];
  },
};
function inferPy(v) {
  if (!v) return null;
  if (v.type === 'await') return inferPy(kids(v)[0]);
  if (v.type === 'call') { const f = field(v, 'function'), nm = f ? f.text.split('.').pop() : '';
    if (/^(list|dict|set|tuple)$/.test(nm)) return nm; if (/^[A-Z]/.test(nm)) return nm; return null; }
  if (v.type === 'string') return 'str'; if (v.type === 'integer') return 'int'; if (v.type === 'float') return 'float';
  if (v.type === 'true' || v.type === 'false') return 'bool';
  if (v.type === 'list' || v.type === 'list_comprehension') return 'list';
  if (v.type === 'dictionary' || v.type === 'dictionary_comprehension') return 'dict';
  if (v.type === 'set' || v.type === 'set_comprehension') return 'set';
  return null;
}

// ---------------- C++ ----------------
// the name inside a declarator: *x, &o, x[3], x = 1, f(int)
const cppName = d => { for (let i = 0; d && i < 20; i++) { if (/identifier|destructor_name|operator_name/.test(d.type)) return d.text; d = field(d, 'declarator') || kids(d).find(c => /declarator|identifier/.test(c.type)); } return d ? d.text : '?'; };
const cppDecls = n => { const out = []; for (let i = 0; i < n.childCount; i++) if (n.fieldNameForChild(i) === 'declarator') out.push(n.child(i)); return out; };
const cppType = (ty, d) => { const t = ty ? ty.text.replace(/\s+/g, ' ').replace(/\b(const|volatile|constexpr|static|mutable|inline)\b\s*/g, '').trim() : 'auto';
  const star = d ? (/^[\s\S]*?(?=[A-Za-z_])/.exec(d.text) || [''])[0].replace(/\s/g, '') : ''; return (t + (star && !/[=(]/.test(star) ? star : '')).replace(/\s*([*&]+)$/, '$1'); };
const cppBody = n => { if (!n) return []; return n.type === 'compound_statement' ? kids(n).flatMap(c => cpp.stmt(c, cpp._V)) : cpp.stmt(n, cpp._V); };
const cpp = {
  method: n => n.type === 'function_definition',
  params(m) { let d = field(m, 'declarator'); for (let i = 0; d && d.type !== 'function_declarator' && i < 10; i++) d = field(d, 'declarator') || kids(d)[0];
    return kids(d ? field(d, 'parameters') : null).filter(p => /parameter_declaration/.test(p.type)).map(p => ({ n: field(p, 'declarator') ? cppName(field(p, 'declarator')) : '_', t: cppType(field(p, 'type'), field(p, 'declarator')) })); },
  body: m => field(m, 'body'),
  stmts(n, V) { cpp._V = V; return cppBody(n); },
  stmt(n, V) { cpp._V = V; return withEnd(n, cpp.stmt0(n, V)); },
  stmt0(n, V) {
    const L = line(n), semi = s => s.replace(/;\s*$/, '');
    const cond = c => clip(unparen((c && c.type === 'condition_clause' ? c.text : c ? c.text : '').trim()));
    switch (n.type) {
      case 'comment': case 'empty_statement': case 'static_assert_declaration': case 'using_declaration': case 'alias_declaration': case 'type_definition': return [];
      case 'compound_statement': return cpp.stmts(n, V);
      case 'labeled_statement': return cpp.stmt(kids(n).at(-1), V);
      case 'declaration': {
        const ty = field(n, 'type'), names = [];
        for (const d of cppDecls(n)) { const nm = cppName(d); names.push(nm); const v = d.type === 'init_declarator' ? field(d, 'value') : null;
          V.push({ n: nm, t: ty && ty.type !== 'placeholder_type_specifier' ? cppType(ty, d) : v ? inferCpp(v) || 'auto' : 'auto', line: L }); }
        return [{ k: 'stmt', text: semi(bodyless(n)), line: L, assign: names.join(', ') }]; }
      case 'expression_statement': { const e = kids(n)[0];
        if (e && e.type === 'throw_expression') return [{ k: 'throw', text: semi(bodyless(n)), line: L }];
        const a = e && e.type === 'assignment_expression' ? field(e, 'left').text : e && e.type === 'update_expression' ? (field(e, 'argument') || kids(e)[0]).text : null;
        return [{ k: 'stmt', text: semi(bodyless(n)), line: L, assign: a }]; }
      case 'if_statement': { const alt = field(n, 'alternative'), init = kids(field(n, 'condition')).find(c => c.type === 'init_statement' || c.type === 'declaration');
        const c = field(n, 'condition'), head = /^\s*constexpr\b/.test(n.text.slice(2)) ? 'constexpr ' : '';
        return [{ k: 'if', cond: head + cond(c), then: cpp.stmts(field(n, 'consequence'), V), else: alt ? cpp.stmts(alt.type === 'else_clause' ? kids(alt).at(-1) : alt, V) : null, line: L, init: init ? init.text : undefined }]; }
      case 'for_range_loop': { const d = field(n, 'declarator'), nm = d ? (d.type === 'structured_binding_declarator' ? '[' + kids(d).map(x => x.text).join(', ') + ']' : cppName(d)) : '?';
        const ty = cppType(field(n, 'type'), null).replace(/[&*]+$/, '') || 'auto', right = field(n, 'right');
        V.push({ n: nm, t: ty === 'auto' ? 'element' : ty, line: L });
        return [{ k: 'loop', kind: 'foreach', head: clip(`for (${ty} ${nm} : ${right ? right.text : ''})`), var: nm, body: cpp.stmts(field(n, 'body'), V), line: L }]; }
      case 'for_statement': { const init = field(n, 'initializer');
        if (init && init.type === 'declaration') for (const d of cppDecls(init)) V.push({ n: cppName(d), t: cppType(field(init, 'type'), d), line: L });
        return [{ k: 'loop', kind: 'for', head: headOf(n, field(n, 'body')), body: cpp.stmts(field(n, 'body'), V), line: L }]; }
      case 'while_statement': return [{ k: 'loop', kind: 'while', head: 'while ' + cond(field(n, 'condition')), body: cpp.stmts(field(n, 'body'), V), line: L }];
      case 'do_statement': return [{ k: 'loop', kind: 'do', head: 'do ... while ' + cond(field(n, 'condition')), body: cpp.stmts(field(n, 'body'), V), line: L }];
      case 'try_statement': {
        const catches = kids(n).filter(c => c.type === 'catch_clause').map(c => { const ps = field(c, 'parameters'), p = kids(ps).find(x => /parameter_declaration/.test(x.type));
          if (p && field(p, 'declarator')) V.push({ n: cppName(field(p, 'declarator')), t: cppType(field(p, 'type'), null), line: line(c) });
          return { head: 'catch ' + clip(ps ? ps.text : '(...)'), body: cpp.stmts(field(c, 'body'), V) }; });
        return [{ k: 'try', head: 'try', body: cpp.stmts(field(n, 'body'), V), catches, fin: null, line: L }]; }
      case 'switch_statement': {
        const cases = [];
        for (const c of kids(field(n, 'body'))) {
          if (c.type !== 'case_statement') continue;
          const v = field(c, 'value'), body = kids(c).filter(x => x !== v && x.id !== (v && v.id));
          const label = v ? 'case ' + clip(v.text) : 'default';
          // case 1: case 2: { ... } -> one branch with both labels
          const prev = cases[cases.length - 1];
          if (prev && !prev.body.length && !prev.closed) { prev.label += ', ' + label; prev.body = body.flatMap(x => cpp.stmt(x, V)); continue; }
          cases.push({ label: label === 'default' ? 'else' : label, body: body.flatMap(x => cpp.stmt(x, V)) });
        }
        // the break that ends a case only closes the case
        for (const c of cases) if (c.body.length && c.body[c.body.length - 1].k === 'break') c.body.pop();
        return [{ k: 'switch', subject: cond(field(n, 'condition')), cases, line: L }]; }
      case 'return_statement': case 'co_return_statement': return [{ k: 'return', text: semi(bodyless(n)), line: L }];
      case 'throw_statement': return [{ k: 'throw', text: semi(bodyless(n)), line: L }];
      case 'break_statement': return [{ k: 'break', text: 'break', line: L }];
      case 'continue_statement': return [{ k: 'continue', text: 'continue', line: L }];
      case 'goto_statement': return [{ k: 'stmt', text: semi(n.text), line: L }];
      case 'function_definition': case 'class_specifier': case 'struct_specifier': return [{ k: 'stmt', text: clip(headOf(n, field(n, 'body'))), line: L }];
    }
    if (/^preproc_/.test(n.type)) return kids(n).filter(c => !/^preproc_(arg|directive)$|identifier/.test(c.type) && c.type !== 'comment').flatMap(c => /statement|declaration/.test(c.type) ? cpp.stmt(c, V) : []);
    return [{ k: 'stmt', text: semi(bodyless(n)), line: L }];
  },
};
function inferCpp(v) {
  if (!v) return null;
  if (v.type === 'new_expression') return (field(v, 'type') || v).text + '*';
  if (v.type === 'call_expression') { const f = field(v, 'function'); const t = f ? f.text : '';
    let m = /(?:^|::)(make_unique|make_shared)\s*<\s*([\w:]+)/.exec(t); if (m) return (m[1] === 'make_unique' ? 'unique_ptr<' : 'shared_ptr<') + m[2] + '>';
    m = /(?:^|::)(?:static|dynamic|reinterpret|const)_cast\s*<\s*(.+)>$/.exec(t); if (m) return m[1];
    if (/^[A-Z]\w*$/.test(t)) return t; return null; }
  if (v.type === 'compound_literal_expression') return (field(v, 'type') || v).text;
  if (v.type === 'string_literal' || v.type === 'raw_string_literal') return 'const char*';
  if (v.type === 'number_literal') return /[.eE]/.test(v.text) && !/^0x/i.test(v.text) ? 'double' : 'int';
  if (v.type === 'true' || v.type === 'false') return 'bool';
  if (v.type === 'lambda_expression') return 'lambda';
  return null;
}


// ---------------- JavaScript / TypeScript ----------------
// a statement's text with function bodies shrunk to { ... } and JSX to its outer tag (<OrderCard …/>)
const tsShort = n => { let s = n.text;
  for (const c of descendants(n, x => (/^(arrow_function|function_expression|function)$/.test(x.type) && field(x, 'body') && field(x, 'body').type === 'statement_block') || /^jsx_(element|self_closing_element|fragment)$/.test(x.type))) {
    if (/^jsx_/.test(c.type)) { const o = c.type === 'jsx_element' ? field(c, 'open_tag') : c, nm = o && field(o, 'name'); s = s.replace(c.text, nm ? `<${nm.text} …/>` : '<>…</>'); }
    else s = s.replace(field(c, 'body').text, '{ ... }'); }
  return clip(s); };
const tsVar = (d, V, L) => { const nm = field(d, 'name'), ty = field(d, 'type'), v = field(d, 'value');
  const t = ty ? ty.text.replace(/^:\s*/, '') : v ? inferTs(v) || 'let' : 'let';
  if (nm && nm.type === 'identifier') V.push({ n: nm.text, t, line: L });
  else if (nm) for (const id of descendants(nm, x => x.type === 'identifier' || x.type === 'shorthand_property_identifier_pattern')) V.push({ n: id.text, t: nm.type === 'array_pattern' && /^use(State|Reducer)\b/.test(v ? (field(v, 'function') || v).text : '') ? 'state' : '?', line: L });
  return nm ? nm.text : '?'; };
function inferTs(v) {
  if (v.type === 'new_expression') return (field(v, 'constructor') || v).text;
  if (v.type === 'string' || v.type === 'template_string') return 'string';
  if (v.type === 'number') return 'number';
  if (v.type === 'true' || v.type === 'false') return 'boolean';
  if (v.type === 'array') return 'array';
  if (v.type === 'object') return 'object';
  if (/^(arrow_function|function_expression)$/.test(v.type)) return 'function';
  if (v.type === 'as_expression' && kids(v)[1]) return kids(v)[1].text;
  if (v.type === 'await_expression') return inferTs(kids(v)[0] || v) === 'Promise' ? null : null;
  if (v.type === 'call_expression') { const f = field(v, 'function'), t = f ? f.text : ''; if (/^use(State|Ref|Memo|Callback|Reducer|Context)$/.test(t.split('.').pop())) return t.split('.').pop().replace(/^use/, '').toLowerCase(); }
  return null;
}
const ts = {
  method: n => /^(function_declaration|generator_function_declaration|method_definition|arrow_function|function_expression|function)$/.test(n.type),
  params(m) { const ps = field(m, 'parameters'); if (!ps && field(m, 'parameter')) return [{ n: field(m, 'parameter').text, t: '?' }];
    return kids(ps).filter(p => /parameter|pattern|identifier/.test(p.type)).map(p => { const pat = field(p, 'pattern') || p, ty = field(p, 'type');
      return { n: pat.type === 'object_pattern' ? '{ ' + kids(pat).map(x => (field(x, 'key') || field(x, 'left') || x).text).join(', ') + ' }' : pat.text, t: ty ? ty.text.replace(/^\??:\s*/, '') : field(p, 'value') ? 'value' : '?' }; }); },
  body: m => field(m, 'body'),
  stmts(n, V) { if (!n) return []; if (n.type === 'statement_block' || n.type === 'switch_body') return kids(n).flatMap(c => ts.stmt(c, V));
    // an arrow function with an expression body returns it
    if (!/statement|declaration/.test(n.type)) return [{ k: 'return', text: 'return ' + tsShort(n), line: line(n), endLine: n.endPosition.row + 1 }];
    return ts.stmt(n, V); },
  stmt(n, V) { return withEnd(n, ts.stmt0(n, V)); },
  stmt0(n, V) {
    const L = line(n), cond = c => clip(unparen(c ? c.text : ''));
    switch (n.type) {
      case 'statement_block': return ts.stmts(n, V);
      case 'comment': case 'empty_statement': case 'import_statement': case 'type_alias_declaration': case 'interface_declaration': return [];
      case 'labeled_statement': return ts.stmt(field(n, 'body') || kids(n).at(-1), V);
      case 'lexical_declaration': case 'variable_declaration': {
        const names = kids(n).filter(c => c.type === 'variable_declarator').map(d => tsVar(d, V, L));
        return [{ k: 'stmt', text: tsShort(n).replace(/;$/, ''), line: L, assign: names.join(', ') }]; }
      case 'function_declaration': return [{ k: 'stmt', text: tsShort(n), line: L, assign: field(n, 'name') ? field(n, 'name').text : null }];
      case 'expression_statement': { const e = kids(n)[0]; const a = e && /assignment_expression/.test(e.type) ? field(e, 'left').text : e && e.type === 'update_expression' ? (field(e, 'argument') || kids(e)[0]).text : null;
        return [{ k: 'stmt', text: tsShort(n).replace(/;$/, ''), line: L, assign: a }]; }
      case 'if_statement': { const alt = field(n, 'alternative');
        return [{ k: 'if', cond: cond(field(n, 'condition')), then: ts.stmts(field(n, 'consequence'), V), else: alt ? ts.stmts(kids(alt)[0], V) : null, line: L }]; }
      case 'for_in_statement': { const left = field(n, 'left'), right = field(n, 'right'), of = /\bof\b/.test(n.text.slice(0, right ? right.startIndex - n.startIndex : 40));
        for (const id of left ? (left.type === 'identifier' ? [left] : descendants(left, x => x.type === 'identifier' || x.type === 'shorthand_property_identifier_pattern')) : []) V.push({ n: id.text, t: of ? 'element' : 'key', line: L });
        return [{ k: 'loop', kind: 'foreach', head: headOf(n, field(n, 'body')), var: left ? left.text : '?', body: ts.stmts(field(n, 'body'), V), line: L }]; }
      case 'for_statement': { const init = field(n, 'initializer'); if (init && /declaration/.test(init.type)) for (const d of kids(init).filter(c => c.type === 'variable_declarator')) tsVar(d, V, L);
        return [{ k: 'loop', kind: 'for', head: headOf(n, field(n, 'body')), body: ts.stmts(field(n, 'body'), V), line: L }]; }
      case 'while_statement': return [{ k: 'loop', kind: 'while', head: 'while ' + cond(field(n, 'condition')), body: ts.stmts(field(n, 'body'), V), line: L }];
      case 'do_statement': return [{ k: 'loop', kind: 'do', head: 'do ... while ' + cond(field(n, 'condition')), body: ts.stmts(field(n, 'body'), V), line: L }];
      case 'try_statement': { const h = field(n, 'handler'), fin = field(n, 'finalizer');
        const catches = h ? [(() => { const p = field(h, 'parameter'); if (p) V.push({ n: p.text, t: field(h, 'type') ? field(h, 'type').text.replace(/^:\s*/, '') : 'error', line: line(h) });
          return { head: 'catch' + (p ? ' (' + clip(p.text) + ')' : ''), body: ts.stmts(field(h, 'body'), V) }; })()] : [];
        return [{ k: 'try', head: 'try', body: ts.stmts(field(n, 'body'), V), catches, fin: fin ? ts.stmts(field(fin, 'body'), V) : null, line: L }]; }
      case 'switch_statement': {
        const cases = []; let pend = [];
        for (const c of kids(field(n, 'body'))) {
          if (c.type !== 'switch_case' && c.type !== 'switch_default') continue;
          const label = c.type === 'switch_default' ? 'else' : clip(field(c, 'value') ? field(c, 'value').text : '?');
          const body = []; for (let i = 0; i < c.childCount; i++) if (c.fieldNameForChild(i) === 'body') body.push(c.child(i));
          if (!body.length) { pend.push(label); continue; }   // case 1: case 2: share a body
          cases.push({ label: [...pend, label].join(', '), body: body.flatMap(x => ts.stmt(x, V)) }); pend = [];
        }
        if (pend.length) cases.push({ label: pend.join(', '), body: [] });
        return [{ k: 'switch', subject: cond(field(n, 'value')), cases, line: L }]; }
      case 'return_statement': return [{ k: 'return', text: tsShort(n).replace(/;$/, ''), line: L }];
      case 'throw_statement': return [{ k: 'throw', text: tsShort(n).replace(/;$/, ''), line: L }];
      case 'break_statement': return [{ k: 'break', text: n.text.replace(/;$/, ''), line: L }];
      case 'continue_statement': return [{ k: 'continue', text: n.text.replace(/;$/, ''), line: L }];
      default: return [{ k: 'stmt', text: tsShort(n).replace(/;$/, ''), line: L }];
    }
  },
};

const FRONT = { java, kotlin, python, cpp, ts, tsx: ts };

// tree: a parsed file; fn: the method's model (line, endLine); lang: 'java' | 'kotlin'
export function flowOf(tree, lang, fn) {
  const F = FRONT[lang]; let found = null;
  (function find(n) { if (found) return; if (F.method(n) && n.startPosition.row + 1 <= fn.line && n.endPosition.row + 1 >= (fn.endLine || fn.line) && n.endPosition.row + 1 <= (fn.endLine || fn.line) + 1) { found = n; return; } for (const c of kids(n)) find(c); })(tree.rootNode);
  if (!found) return null;
  const V = [], params = F.params(found), body = F.body(found);
  const stmts = body ? (lang === 'kotlin' && body.type === 'function_body' ? kotlin.stmt(body, V) : F.stmts(body, V)) : [];
  return { params, locals: V, body: stmts };
}

// ---- marks from the call graph and a diff ----
// calls: project methods called on a statement's own lines (the header of an if / loop counts for the decision)
export function annotateFlow(flow, graph, m, changes) {
  const edges = graph.edges.get(m.id) || [], lines = changes && m.file ? changes.lines.get(m.file) : null;
  const own = s => s.k === 'if' || s.k === 'loop' || s.k === 'switch' || s.k === 'try' || s.k === 'block' ? [s.line, s.line] : [s.line, (s.endLine || s.line)];
  (function visit(list) { for (const s of list) {
    const [a, b] = own(s);
    const cs = edges.filter(e => e.line >= a && e.line <= b && e.targets.length).map(e => { const t = graph.methods.get(e.targets[0].id); return t && !t.external ? { id: t.id, label: t.ctor ? 'new ' + t.owner.name + '()' : t.display + '()', alts: e.targets.length } : null; }).filter(Boolean);
    if (cs.length) s.calls = cs.filter((c, i) => cs.findIndex(x => x.id === c.id) === i);
    if (lines && (lines.added.has(s.line))) s.diff = 'changed';
    for (const k of ['then', 'else', 'body', 'fin']) if (Array.isArray(s[k])) visit(s[k]);
    for (const c of s.catches || []) visit(c.body);
    for (const c of s.cases || []) visit(c.body);
  } })(flow.body);
  return flow;
}

// ---- text forms ----
const pq = s => String(s).replace(/;/g, ',').replace(/[|]/g, '¦');
export function flowPlantUML(f) {
  const L = ['@startuml', 'title ' + f.title, 'start'];
  if (f.params.length) L.push(`:${pq(f.params.map(p => p.n + ': ' + p.t).join('\\n'))}]`);
  let ind = 0; const push = s => L.push('  '.repeat(ind) + s);
  const color = s => s.diff ? '#FBE8C2' : '';
  const block = list => { for (const s of list) one(s); };
  function one(s) {
    switch (s.k) {
      case 'stmt': push(`${color(s)}:${pq(s.text)};`); break;
      case 'return': case 'throw': push(`${color(s)}:${pq(s.text)};`); push(s.k === 'throw' ? 'end' : 'stop'); break;
      case 'break': push('break'); break;
      case 'continue': push(`:continue;`); break;
      case 'if': push(`if (${pq(s.cond)}) then (yes)`); ind++; block(s.then); ind--;
        if (s.else) { push('else (no)'); ind++; block(s.else); ind--; } push('endif'); break;
      case 'loop': if (s.kind === 'do') { push('repeat'); ind++; block(s.body); ind--; push(`repeat while (${pq(unparen(s.head.replace(/^do \.\.\. while /, '')))})`); }
        else { push(`while (${pq(s.head.replace(/^(for|while)\s*\((.*)\)$/s, '$2'))})`); ind++; block(s.body); ind--; push('endwhile'); } break;
      case 'try': push(`group ${pq(s.head)}`); ind++; block(s.body); ind--; push('end group');
        for (const c of s.catches) { push(`group ${pq(c.head)}`); ind++; block(c.body); ind--; push('end group'); }
        if (s.fin) { push('group finally'); ind++; block(s.fin); ind--; push('end group'); } break;
      case 'switch': push(`switch (${pq(s.subject || 'when')})`); for (const c of s.cases) { push(`case (${pq(c.label)})`); ind++; block(c.body); ind--; } push('endswitch'); break;
      case 'block': push(`group ${pq(s.head)}`); ind++; block(s.body); ind--; push('end group'); break;
    }
  }
  ind = 0; block(f.body); const last = f.body.at(-1);
  if (!last || (last.k !== 'return' && last.k !== 'throw')) L.push('stop'); L.push('@enduml');
  return L.join('\n') + '\n';
}
export function flowMermaid(f) {
  const L = ['flowchart TD'], q = s => '"' + String(s).replace(/"/g, '#quot;') + '"';
  let n = 0; const id = () => 'n' + (++n);
  const S = id(); L.push(`  ${S}([${q('start ' + f.method)}])`);
  const edge = (from, to, label) => { for (const x of from) L.push(`  ${x.id} -->${x.label || label ? '|' + q(x.label || label) + '|' : ''} ${to}`); };
  // returns the open ends of a list of statements
  function seq(list, ins, ctx) { let open = ins; for (const s of list) open = one(s, open, ctx); return open; }
  function one(s, ins, ctx) {
    const node = (shape, text) => { const k = id(); L.push(`  ${k}${shape[0]}${q(text)}${shape[1]}`); if (s.diff) L.push(`  style ${k} fill:#FBE8C2`); edge(ins, k); return k; };
    switch (s.k) {
      case 'stmt': return [{ id: node(['[', ']'], s.text) }];
      case 'return': case 'throw': node(['([', '])'], s.text); return [];
      case 'break': ctx.brk.push(...ins); return [];
      case 'continue': edge(ins, ctx.head); return [];
      case 'if': { const k = node(['{', '}'], s.cond); const a = seq(s.then, [{ id: k, label: 'yes' }], ctx);
        const b = s.else ? seq(s.else, [{ id: k, label: 'no' }], ctx) : [{ id: k, label: 'no' }]; return [...a, ...b]; }
      case 'loop': { const k = node(['{', '}'], s.head), inner = { head: k, brk: [] };
        const out = seq(s.body, [{ id: k, label: s.kind === 'foreach' ? 'next' : 'true' }], inner); edge(out, k);
        return [{ id: k, label: s.kind === 'foreach' ? 'done' : 'false' }, ...inner.brk]; }
      case 'switch': { const k = node(['{', '}'], s.subject || 'when'); return s.cases.flatMap(c => seq(c.body, [{ id: k, label: c.label }], ctx)); }
      case 'try': case 'block': { const k = node(['[/', '/]'], s.head || 'try'); let out = seq(s.body, [{ id: k }], ctx);
        for (const c of s.catches || []) { const h = id(); L.push(`  ${h}[/${q(c.head)}/]`); L.push(`  ${k} -.->|${q('on error')}| ${h}`); out = [...out, ...seq(c.body, [{ id: h }], ctx)]; }
        if (s.fin) { const h = id(); L.push(`  ${h}[/${q('finally')}/]`); edge(out, h); out = seq(s.fin, [{ id: h }], ctx); }
        return out; }
    }
    return ins;
  }
  const out = seq(f.body, [{ id: S }], { head: S, brk: [] });
  if (out.length) { const E = id(); L.push(`  ${E}([${q('end')}])`); edge(out, E); }
  return L.join('\n') + '\n';
}

// ---- pseudocode: the same statements in plain words, indented ----
const PSEUDO_ASSIGN = /^(?:(?:final|val|var|const)\s+)?(?:[\w.<>?,\[\]\s]+?\s+)?([A-Za-z_$][\w$]*)\s*(?::\s*[\w.<>?,\[\]\s]+?)?\s*=(?!=)\s*(.+)$/s;
export function pseudoStmt(t) {
  t = String(t).trim();
  let m = /^([\w$.\[\]]+)\s*(\+|-|\*|\/|%)=\s*(.+)$/s.exec(t); if (m) return `${m[1]} ← ${m[1]} ${m[2]} ${m[3]}`;
  m = /^(?:\+\+|--)?([\w$.\[\]]+)(\+\+|--)?$/.exec(t); if (m && (m[2] || /^(\+\+|--)/.test(t))) return `${m[1]} ← ${m[1]} ${/\+\+/.test(t) ? '+' : '-'} 1`;
  m = PSEUDO_ASSIGN.exec(t); if (m && !/^(return|throw)\b/.test(t) && !/[(]/.test(t.slice(0, t.indexOf('=')))) return `${m[1]} ← ${m[2]}`;
  if (/^(?:[\w<>?,\[\]]+\s+)+[A-Za-z_$][\w$]*$/.test(t) && !/\(/.test(t)) return `declare ${t.split(/\s+/).pop()}`;   // int x;
  return t;
}
export function flowPseudo(f) {
  const L = [`procedure ${f.method}`];
  const cond = c => unparen(String(c).trim()).replace(/&&/g, 'and').replace(/\|\|/g, 'or').replace(/!(?!=)/g, 'not ').replace(/==/g, '=').replace(/!=/g, '≠');
  const loopHead = s => { const h = s.head;
    let m = /^for\s*\(\s*(?:final\s+)?[\w.<>?,\[\]\s]+?\s+(\w+)\s*:\s*(.+)\)$/s.exec(h); if (m) return `for each ${m[1]} in ${m[2]} do`;
    m = /^for\s*\(\s*\(?([\w, ]+?)\)?\s+in\s+(.+)\)$/s.exec(h); if (m) return `for each ${m[1]} in ${m[2]} do`;
    m = /^(.+?)\.forEach(?:Indexed)?\s*\{\s*(.+?)\s*->\s*\}$/s.exec(h); if (m) return `for each ${m[2]} in ${m[1]} do`;
    m = /^repeat\s*\((.+)\)/.exec(h); if (m) return `repeat ${m[1]} times`;
    m = /^for\s+(.+?)\s+in\s+(.+)$/s.exec(h); if (m) return `for each ${m[1]} in ${m[2]} do`;
    m = /^for\s*\((.*?);(.*?);(.*)\)$/s.exec(h); if (m) return `${m[1].trim() ? pseudoStmt(m[1]) + '; ' : ''}while ${cond(m[2] || 'true')} do   (then ${pseudoStmt(m[3]) || 'nothing'})`;
    m = /^while\s*(.+)$/s.exec(h); if (m) return `while ${cond(m[1])} do`;
    return h + ' do'; };
  const w = (d, s) => L.push('    '.repeat(d) + s);
  f.pseudoAt = {};   // statement id -> pseudocode line (for stepping)
  function block(list, d) { if (!list.length) w(d, '(nothing)'); for (const s of list) one(s, d); }
  function one(s, d) {
    if (s.sid != null) f.pseudoAt[s.sid] = L.length;
    switch (s.k) {
      case 'stmt': w(d, pseudoStmt(s.text)); break;
      case 'return': w(d, s.text.replace(/^return\b\s*/, 'return ').trim()); break;
      case 'throw': w(d, /^raise$/.test(s.text.trim()) ? 'fail again with the same error' : 'fail with ' + s.text.replace(/^(throw|raise)\s+(new\s+)?/, '')); break;
      case 'break': w(d, 'exit the loop'); break;
      case 'continue': w(d, 'go to the next iteration'); break;
      case 'if': { w(d, `if ${cond(s.cond)} then`); block(s.then, d + 1);
        let e = s.else; while (e && e.length === 1 && e[0].k === 'if') { if (e[0].sid != null) f.pseudoAt[e[0].sid] = L.length; w(d, `else if ${cond(e[0].cond)} then`); block(e[0].then, d + 1); e = e[0].else; }
        if (e) { w(d, 'else'); block(e, d + 1); } w(d, 'end if'); break; }
      case 'loop': if (s.kind === 'do') { w(d, 'repeat'); block(s.body, d + 1); w(d, `until not (${cond(s.head.replace(/^do \.\.\. while\s*/, ''))})`); }
        else { w(d, loopHead(s)); block(s.body, d + 1); w(d, 'end loop'); } break;
      case 'try': w(d, s.head === 'try' ? 'try' : s.head); block(s.body, d + 1);
        for (const c of s.catches) { w(d, 'on error ' + c.head.replace(/^catch\s*/, '')); block(c.body, d + 1); }
        if (s.fin) { w(d, 'always'); block(s.fin, d + 1); } w(d, 'end try'); break;
      case 'switch': w(d, `depending on ${s.subject || 'the first true condition'}:`);
        for (const c of s.cases) { w(d + 1, (c.label.replace(/^case\s+/, '').replace(/^default$/, 'else') || 'else') + ':'); block(c.body, d + 2); } w(d, 'end'); break;
      case 'block': w(d, s.head); block(s.body, d + 1); w(d, 'end'); break;
    }
  }
  block(f.body, 1); L.push('end procedure');
  return L.join('\n') + '\n';
}

// ---- a walkthrough: the statements in the order they are read, each with what happens there ----
// (static: a loop body is shown once, both branches of an if are shown; no values are computed)
export function flowSteps(f) {
  const out = [], P = t => pseudoStmt(t);
  const add = (s, note, extra = {}) => out.push({ sid: s.sid, line: s.line, note, assign: s.assign ? String(s.assign).split(/\s*,\s*/) : [], ...extra });
  const cond = c => unparen(String(c));
  function walk(list, pre) {
    for (const s of list) {
      const L = `Line ${s.line}: ${pre}`;
      switch (s.k) {
        case 'stmt': add(s, L + P(s.text) + (s.calls ? `   (calls ${s.calls.map(c => c.label).join(', ')})` : '')); break;
        case 'return': add(s, L + s.text.replace(/^return\b/, 'return') + ': the method ends here'); break;
        case 'throw': add(s, L + 'fails with ' + s.text.replace(/^(throw|raise)\s+(new\s+)?/, '') + ': the method stops here'); break;
        case 'break': add(s, L + 'leaves the loop'); break;
        case 'continue': add(s, L + 'skips to the next round of the loop'); break;
        case 'if': add(s, L + `checks ${cond(s.cond)}`);
          walk(s.then, `${pre}if ${cond(s.cond)} holds: `);
          if (s.else) walk(s.else, `${pre}otherwise: `); break;
        case 'loop': add(s, L + `loop ${s.head}` + (s.kind === 'do' ? ' (the body runs first, then the check)' : ' (the body runs once per round; shown once here)'), { assign: s.var ? [s.var] : [] });
          walk(s.body, `${pre}in the loop: `);
          add(s, `Line ${s.line}: ${pre}back to the loop: another round, or carry on below when it is done`); break;
        case 'try': add(s, L + 'try: if anything below fails, the matching catch runs');
          walk(s.body, `${pre}in try: `);
          for (const c of s.catches) walk(c.body, `${pre}${c.head.replace(/^catch\s*/, 'on error ')}: `);
          if (s.fin) walk(s.fin, `${pre}always (finally): `); break;
        case 'switch': add(s, L + `picks a branch by ${s.subject || 'the first condition that holds'}`);
          for (const c of s.cases) walk(c.body, `${pre}${c.label.replace(/^case\s+/, '')}: `); break;
        case 'block': add(s, L + s.head); walk(s.body, pre); break;
      }
    }
  }
  walk(f.body, '');
  return out;
}
