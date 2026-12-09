// XML, XPath and XQuery in plain JavaScript (works offline and in node).
// parseXML(text) builds a tree; evaluate(query, doc) runs an XPath 2.0 / XQuery expression with
// FLWOR (for, let, where, group by, order by, return), if / then / else, some / every, element constructors
// and the common functions. Path expressions record the nodes after every step, so they can be stepped through.

export class XqError extends Error {}
const fail = m => { throw new XqError(m); };

/* ---------------- XML ---------------- */
let ORDER = 0;
const mk = (type, props) => ({ type, name: null, attrs: [], children: [], parent: null, value: '', order: ORDER++, ...props });
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unent = s => s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m);
export function parseXML(src) {
  const doc = mk('doc'); let i = 0; const n = src.length; const stack = [doc];
  const lineOf = p => src.slice(0, p).split('\n').length;
  const add = node => { const p = stack[stack.length - 1]; node.parent = p; p.children.push(node); };
  while (i < n) {
    if (src[i] === '<') {
      if (src.startsWith('<?', i)) { const e = src.indexOf('?>', i); if (e < 0) fail('Unclosed <?'); const body = src.slice(i + 2, e); if (!/^xml\b/.test(body)) { const [t, ...r] = body.split(/\s+/); add(mk('pi', { name: t, value: r.join(' ') })); } i = e + 2; continue; }
      if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i); if (e < 0) fail(`Line ${lineOf(i)}: unclosed comment`); add(mk('comment', { value: src.slice(i + 4, e) })); i = e + 3; continue; }
      if (src.startsWith('<![CDATA[', i)) { const e = src.indexOf(']]>', i); if (e < 0) fail('Unclosed CDATA'); add(mk('text', { value: src.slice(i + 9, e) })); i = e + 3; continue; }
      if (src.startsWith('<!', i)) { let d = 0, j = i; for (; j < n; j++) { if (src[j] === '[') d++; else if (src[j] === ']') d--; else if (src[j] === '>' && d <= 0) break; } i = j + 1; continue; }
      if (src[i + 1] === '/') { const e = src.indexOf('>', i); const name = src.slice(i + 2, e).trim(); const top = stack.pop();
        if (!top || top.type !== 'elem' || top.name !== name) fail(`Line ${lineOf(i)}: </${name}> does not close ${top && top.name ? '<' + top.name + '>' : 'anything'}`); i = e + 1; continue; }
      const m = /^<([A-Za-z_][\w.:-]*)/.exec(src.slice(i, i + 200)); if (!m) fail(`Line ${lineOf(i)}: "<" must start a tag (write &lt; for a less-than sign)`);
      const el = mk('elem', { name: m[1] }); i += m[0].length;
      for (;;) {
        while (/\s/.test(src[i])) i++;
        if (src.startsWith('/>', i)) { add(el); i += 2; break; }
        if (src[i] === '>') { add(el); stack.push(el); i++; break; }
        const a = /^([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/.exec(src.slice(i)); if (!a) fail(`Line ${lineOf(i)}: bad attribute in <${el.name}>`);
        if (el.attrs.some(x => x.name === a[1])) fail(`Line ${lineOf(i)}: <${el.name}> has the attribute ${a[1]} twice`);
        el.attrs.push(mk('attr', { name: a[1], value: unent(a[3] ?? a[4]), parent: el })); i += a[0].length;
      }
      continue;
    }
    const e = src.indexOf('<', i); const raw = src.slice(i, e < 0 ? n : e); i = e < 0 ? n : e;
    if (raw.trim()) { if (stack.length === 1) fail(`Line ${lineOf(i)}: text outside the root element`); add(mk('text', { value: unent(raw) })); }
  }
  if (stack.length > 1) fail(`<${stack[stack.length - 1].name}> is never closed`);
  if (doc.children.filter(c => c.type === 'elem').length !== 1) fail('An XML document needs exactly one root element');
  renumber(doc); return doc;
}
function renumber(root) { let k = 0; (function walk(x) { x.order = k++; x.attrs.forEach(a => a.order = k++); x.children.forEach(walk); })(root); ORDER = Math.max(ORDER, k + 1); }
export const strVal = x => x.type === 'attr' || x.type === 'text' || x.type === 'comment' || x.type === 'pi' ? x.value : x.children.map(c => c.type === 'elem' || c.type === 'text' ? strVal(c) : '').join('');
const isNode = v => v && typeof v === 'object' && v.type;
const esc = (s, attr) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(attr ? /"/g : /$^/, '&quot;');
export function serialize(x, ind = '') {
  if (!isNode(x)) return String(fmtAtom(x));
  switch (x.type) {
    case 'doc': return x.children.map(c => serialize(c, ind)).join('\n');
    case 'text': return esc(x.value);
    case 'attr': return `${x.name}="${esc(x.value, true)}"`;
    case 'comment': return `<!--${x.value}-->`;
    case 'pi': return `<?${x.name} ${x.value}?>`;
  }
  const at = x.attrs.map(a => ` ${a.name}="${esc(a.value, true)}"`).join('');
  if (!x.children.length) return `${ind}<${x.name}${at}/>`;
  if (x.children.every(c => c.type === 'text')) return `${ind}<${x.name}${at}>${x.children.map(c => esc(c.value)).join('')}</${x.name}>`;
  return `${ind}<${x.name}${at}>\n${x.children.map(c => c.type === 'text' ? ind + '  ' + esc(c.value.trim()) : serialize(c, ind + '  ')).join('\n')}\n${ind}</${x.name}>`;
}
const fmtAtom = v => typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(Math.round(v * 1e10) / 1e10)) : typeof v === 'boolean' ? String(v) : v;

/* ---------------- lexer (on demand, so element constructors can read raw text) ---------------- */
const NAME = /^[A-Za-z_][\w.\-]*(?::[A-Za-z_*][\w.\-]*)?/;
class P {
  constructor(src) { this.src = src; this.pos = 0; this.cache = null; }
  ws() { for (;;) { while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) this.pos++; if (this.src.startsWith('(:', this.pos)) { let d = 0; for (; this.pos < this.src.length; this.pos++) { if (this.src.startsWith('(:', this.pos)) { d++; this.pos++; } else if (this.src.startsWith(':)', this.pos)) { d--; this.pos++; if (!d) { this.pos++; break; } } } continue; } break; } }
  peek() {
    if (this.cache && this.cache.at === this.pos) return this.cache.tok;
    const save = this.pos; this.ws(); const s = this.src, i = this.pos; let tok;
    if (i >= s.length) tok = { t: 'eof', pos: i, end: i };
    else {
      const c = s[i];
      if (c === '"' || c === "'") { let j = i + 1, v = ''; for (;;) { if (j >= s.length) fail('A string is missing its closing quote'); if (s[j] === c) { if (s[j + 1] === c) { v += c; j += 2; continue; } break; } v += s[j++]; } tok = { t: 'str', v: unent(v), pos: i, end: j + 1 }; }
      else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[i + 1]))) { const m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s.slice(i)); tok = { t: 'num', v: Number(m[0]), pos: i, end: i + m[0].length }; }
      else if (c === '$') { const m = NAME.exec(s.slice(i + 1)); if (!m) fail('$ must be followed by a variable name'); tok = { t: 'var', v: m[0], pos: i, end: i + 1 + m[0].length }; }
      else { const m = NAME.exec(s.slice(i)); if (m && !(s[i + m[0].length] === ':' && s[i + m[0].length + 1] === ':' && m[0].includes(':')))
          { let name = m[0]; if (s.startsWith('::', i + name.length - (name.endsWith(':') ? 1 : 0))) name = name.replace(/:$/, ''); tok = { t: 'name', v: name, pos: i, end: i + name.length }; }
        else { const ops = ['//', '::', '..', ':=', '!=', '<=', '>=', '<<', '>>', '||', '/', '.', '@', '[', ']', '(', ')', ',', '|', '=', '<', '>', '+', '-', '*', '{', '}', '?', '!', ';'];
          const o = ops.find(x => s.startsWith(x, i)); if (!o) fail(`Unexpected character "${c}"`); tok = { t: 'op', v: o, pos: i, end: i + o.length }; } }
    }
    this.pos = save; this.cache = { at: save, tok }; return tok;
  }
  next() { const t = this.peek(); this.pos = t.end; this.cache = null; return t; }
  isOp(o) { const t = this.peek(); return t.t === 'op' && t.v === o; }
  eatOp(o) { if (this.isOp(o)) { this.next(); return true; } return false; }
  op(o) { if (!this.eatOp(o)) this.err(`expected "${o}"`); }
  isName(...w) { const t = this.peek(); return t.t === 'name' && w.includes(t.v); }
  eatName(...w) { if (this.isName(...w)) return this.next().v; return null; }
  name(w) { if (!this.eatName(w)) this.err(`expected "${w}"`); }
  // look past the current token: is the next one this op / a variable?
  after(t1) { const save = this.pos; this.next(); const t = this.peek(); this.pos = save; this.cache = null; return t1 ? t1(t) : t; }
  err(m) { const t = this.peek(); const line = this.src.slice(0, t.pos).split('\n').length; fail(`Line ${line}: ${m}, near ${t.t === 'eof' ? 'the end' : '"' + this.src.slice(t.pos, t.pos + 18).split('\n')[0] + '"'}`); }

  module() { const decls = []; while (this.isName('declare')) { this.next(); if (this.eatName('variable')) { const v = this.next(); if (v.t !== 'var') this.err('expected $name'); this.op(':='); decls.push({ v: v.v, e: this.single() }); this.op(';'); continue; } if (this.eatName('function')) { const name = this.next().v; this.op('('); const params = []; if (!this.isOp(')')) do { const v = this.next(); if (v.t !== 'var') this.err('expected $param'); if (this.eatName('as')) this.seqType(); params.push(v.v); } while (this.eatOp(',')); this.op(')'); if (this.eatName('as')) this.seqType(); this.op('{'); const body = this.expr(); this.op('}'); this.op(';'); decls.push({ fn: name.replace(/^local:/, ''), params, body }); continue; } this.err('expected declare variable or declare function'); }
    const e = this.expr(); if (this.peek().t !== 'eof') this.err('unexpected text after the expression'); return { decls, e }; }
  seqType() { this.next(); if (this.eatOp('(')) { while (!this.eatOp(')')) this.next(); } if (this.isOp('?') || this.isOp('*') || this.isOp('+')) this.next(); }
  expr() { const start = this.peek().pos; const a = [this.single()]; while (this.eatOp(',')) a.push(this.single()); return a.length === 1 ? a[0] : { k: 'seq', items: a, src: this.src.slice(start, this.pos) }; }
  single() {
    const isV = t => t.t === 'var';
    if (this.isName('for', 'let') && this.after(isV)) return this.flwor();
    if (this.isName('some', 'every') && this.after(isV)) { const q = this.next().v; const binds = []; do { const v = this.next().v; this.name('in'); binds.push({ v, e: this.single() }); } while (this.eatOp(',')); this.name('satisfies'); return { k: 'quant', q, binds, cond: this.single() }; }
    if (this.isName('if') && this.after(t => t.t === 'op' && t.v === '(')) { this.next(); this.op('('); const c = this.expr(); this.op(')'); this.name('then'); const t = this.single(); this.name('else'); return { k: 'if', c, t, e: this.single() }; }
    return this.or();
  }
  flwor() {
    const clauses = []; const start = this.peek().pos;
    for (;;) {
      const cs = this.peek().pos;
      if (this.eatName('for')) { do { const v = this.next().v; let at = null; if (this.eatName('at')) at = this.next().v; this.name('in'); clauses.push({ k: 'for', v, at, e: this.single(), src: this.src.slice(cs, this.pos).trim() }); } while (this.eatOp(',')); continue; }
      if (this.isName('let') && this.after(t => t.t === 'var')) { this.next(); do { const v = this.next().v; this.op(':='); clauses.push({ k: 'let', v, e: this.single(), src: this.src.slice(cs, this.pos).trim() }); } while (this.eatOp(',')); continue; }
      if (this.eatName('where')) { clauses.push({ k: 'where', e: this.single(), src: this.src.slice(cs, this.pos).trim() }); continue; }
      if (this.isName('group') && this.after(t => t.t === 'name' && t.v === 'by')) { this.next(); this.next(); const keys = []; do { const v = this.next().v; const e = this.eatOp(':=') ? this.single() : null; keys.push({ v, e }); } while (this.eatOp(',')); clauses.push({ k: 'group', keys, src: this.src.slice(cs, this.pos).trim() }); continue; }
      if ((this.isName('order') && this.after(t => t.t === 'name' && t.v === 'by')) || (this.isName('stable'))) { this.eatName('stable'); this.next(); this.next(); const keys = []; do { const e = this.single(); const d = this.eatName('ascending', 'descending'); let empty = null; if (this.eatName('empty')) empty = this.next().v; keys.push({ e, desc: d === 'descending', empty }); } while (this.eatOp(',')); clauses.push({ k: 'order', keys, src: this.src.slice(cs, this.pos).trim() }); continue; }
      if (this.isName('count') && this.after(t => t.t === 'var')) { this.next(); clauses.push({ k: 'count', v: this.next().v, src: this.src.slice(cs, this.pos).trim() }); continue; }
      break;
    }
    if (!this.eatName('return')) this.err('a FLWOR expression must end with return');
    const ret = this.single(); return { k: 'flwor', clauses, ret, src: this.src.slice(start, this.pos) };
  }
  or() { let l = this.and(); while (this.eatName('or')) l = { k: 'or', l, r: this.and() }; return l; }
  and() { let l = this.cmp(); while (this.eatName('and')) l = { k: 'and', l, r: this.cmp() }; return l; }
  cmp() {
    const l = this.concat(); const t = this.peek();
    if (t.t === 'op' && ['=', '!=', '<', '<=', '>', '>=', '<<', '>>'].includes(t.v)) { this.next(); return { k: 'cmp', op: t.v, gen: !['<<', '>>'].includes(t.v), l, r: this.concat() }; }
    if (t.t === 'name' && ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'is'].includes(t.v)) { this.next(); return { k: 'cmp', op: t.v, gen: false, l, r: this.concat() }; }
    return l;
  }
  concat() { let l = this.range(); while (this.eatOp('||')) l = { k: 'concat', l, r: this.range() }; return l; }
  range() { const l = this.add(); if (this.eatName('to')) return { k: 'range', l, r: this.add() }; return l; }
  add() { let l = this.mul(); for (;;) { if (this.eatOp('+')) l = { k: 'arith', op: '+', l, r: this.mul() }; else if (this.eatOp('-')) l = { k: 'arith', op: '-', l, r: this.mul() }; else return l; } }
  mul() { let l = this.union(); for (;;) { if (this.eatOp('*')) l = { k: 'arith', op: '*', l, r: this.union() }; else { const w = this.eatName('div', 'idiv', 'mod'); if (!w) return l; l = { k: 'arith', op: w, l, r: this.union() }; } } }
  union() { let l = this.inter(); while (this.eatOp('|') || this.eatName('union')) l = { k: 'set', op: 'union', l, r: this.inter() }; return l; }
  inter() { let l = this.unary(); for (;;) { const w = this.eatName('intersect', 'except'); if (!w) return l; l = { k: 'set', op: w, l, r: this.unary() }; } }
  unary() { if (this.eatOp('-')) return { k: 'neg', e: this.unary() }; if (this.eatOp('+')) return this.unary(); const e = this.path();
    if (this.isName('instance') ) { this.next(); this.name('of'); const t = this.next().v; if (this.eatOp('(')) this.op(')'); const occ = this.isOp('*') || this.isOp('?') || this.isOp('+') ? this.next().v : ''; return { k: 'instof', e, t, occ }; }
    if (this.isName('cast', 'castable') && this.after(t => t.t === 'name' && t.v === 'as')) { const w = this.next().v; this.next(); const t = this.next().v; this.eatOp('?'); return { k: 'cast', e, t, test: w === 'castable' }; }
    return e; }
  path() {
    const start = this.peek().pos; const steps = []; let abs = null;
    if (this.isOp('/')) { this.next(); abs = '/'; const t = this.peek(); if (t.t === 'eof' || (t.t === 'op' && ![ '@', '*', '.', '..'].includes(t.v)) || (t.t === 'name' && ['and', 'or', 'div', 'mod', 'return', 'eq', 'ne'].includes(t.v) && false)) return { k: 'path', abs, steps, src: '/' }; }
    else if (this.isOp('//')) { this.next(); abs = '//'; }
    let sep = abs === '//' ? '//' : '/';
    for (;;) {
      const s0 = this.peek().pos; const st = this.step(); st.sep = steps.length || abs ? sep : null; st.src = this.src.slice(s0, this.pos).trim(); steps.push(st);
      if (this.isOp('/')) { this.next(); sep = '/'; continue; } if (this.isOp('//')) { this.next(); sep = '//'; continue; }
      break;
    }
    if (!abs && steps.length === 1 && steps[0].k === 'filter' && !steps[0].preds.length) return steps[0].e;
    return { k: 'path', abs, steps, src: this.src.slice(start, this.pos).trim() };
  }
  step() {
    if (this.eatOp('..')) return { k: 'axis', axis: 'parent', test: { kind: 'node' }, preds: this.preds() };
    if (this.isOp('@')) { this.next(); return { k: 'axis', axis: 'attribute', test: this.nodeTest(), preds: this.preds() }; }
    const t = this.peek();
    if (t.t === 'name' && this.after(x => x.t === 'op' && x.v === '::')) { const axis = this.next().v; this.next(); if (!AXES.includes(axis)) this.err(`unknown axis ${axis}`); return { k: 'axis', axis, test: this.nodeTest(), preds: this.preds() }; }
    if (this.isOp('*') || (t.t === 'name' && !(this.after(x => x.t === 'op' && x.v === '(') && !KIND.includes(t.v)) && !(t.t === 'name' && t.v === 'element' && this.after(x => x.t === 'op' && x.v === '{')))) {
      if (t.t === 'name' && ['for', 'let', 'some', 'every', 'if'].includes(t.v) && this.after(x => x.t === 'var' || (x.t === 'op' && x.v === '('))) this.err('a FLWOR / if expression must be inside ( ) here');
      return { k: 'axis', axis: 'child', test: this.nodeTest(), preds: this.preds() };
    }
    if (t.t === 'name' && KIND.includes(t.v)) return { k: 'axis', axis: t.v === 'attribute' ? 'attribute' : 'child', test: this.nodeTest(), preds: this.preds() };
    const e = this.primary(); return { k: 'filter', e, preds: this.preds() };
  }
  nodeTest() {
    if (this.eatOp('*')) return { kind: 'name', name: '*' };
    const t = this.next(); if (t.t !== 'name') this.err('expected a name or *');
    if (KIND.includes(t.v) && this.isOp('(')) { this.next(); let name = null; if (!this.isOp(')')) { name = this.isOp('*') ? (this.next(), '*') : this.next().v; } this.op(')'); return { kind: t.v === 'processing-instruction' ? 'pi' : t.v === 'document-node' ? 'doc' : t.v, name }; }
    return { kind: 'name', name: t.v };
  }
  preds() { const a = []; while (this.eatOp('[')) { a.push(this.expr()); this.op(']'); } return a; }
  primary() {
    const t = this.peek();
    if (t.t === 'str') { this.next(); return { k: 'lit', v: t.v }; }
    if (t.t === 'num') { this.next(); return { k: 'lit', v: t.v }; }
    if (t.t === 'var') { this.next(); return { k: 'var', v: t.v }; }
    if (this.eatOp('.')) return { k: 'ctx' };
    if (this.eatOp('(')) { if (this.eatOp(')')) return { k: 'seq', items: [] }; const e = this.expr(); this.op(')'); return e; }
    if (t.t === 'op' && t.v === '<') return this.constructor_();
    if (t.t === 'name' && ['element', 'attribute'].includes(t.v) && this.after(x => x.t === 'name' || (x.t === 'op' && x.v === '{'))) { const kind = this.next().v; let name; if (this.eatOp('{')) { name = this.expr(); this.op('}'); } else name = { k: 'lit', v: this.next().v }; this.op('{'); const body = this.isOp('}') ? { k: 'seq', items: [] } : this.expr(); this.op('}'); return { k: 'comp', kind, name, body }; }
    if (t.t === 'name' && t.v === 'text' && this.after(x => x.t === 'op' && x.v === '{')) { this.next(); this.op('{'); const body = this.expr(); this.op('}'); return { k: 'comp', kind: 'text', body }; }
    if (t.t === 'name' && this.after(x => x.t === 'op' && x.v === '(')) { const name = this.next().v.replace(/^fn:/, '').replace(/^local:/, ''); this.op('('); const args = []; if (!this.isOp(')')) do args.push(this.single()); while (this.eatOp(',')); this.op(')'); return { k: 'call', name, args }; }
    this.err('expected a value, a path or a function');
  }
  // <tag a="x {expr}">text {expr} <child/></tag>, read straight from the source
  constructor_() {
    this.ws(); this.cache = null; const s = this.src; let i = this.pos;
    if (s[i] !== '<') this.err('expected <');
    const m = /^<([A-Za-z_][\w.:-]*)/.exec(s.slice(i)); if (!m) this.err('expected an element name after <'); i += m[0].length;
    const el = { k: 'elem', name: m[1], attrs: [], content: [] };
    for (;;) {
      while (/\s/.test(s[i])) i++;
      if (s.startsWith('/>', i)) { this.pos = i + 2; return el; }
      if (s[i] === '>') { i++; break; }
      const a = /^([A-Za-z_][\w.:-]*)\s*=\s*(["'])/.exec(s.slice(i)); if (!a) { this.pos = i; this.err('bad attribute in an element constructor'); }
      i += a[0].length; const q = a[2]; const parts = []; let txt = '';
      while (s[i] !== q) { if (i >= s.length) fail('unclosed attribute value'); if (s[i] === '{' && s[i + 1] === '{') { txt += '{'; i += 2; continue; } if (s[i] === '}' && s[i + 1] === '}') { txt += '}'; i += 2; continue; }
        if (s[i] === '{') { if (txt) parts.push({ k: 'lit', v: unent(txt) }); txt = ''; this.pos = i + 1; this.cache = null; parts.push(this.expr()); this.op('}'); i = this.pos; continue; } txt += s[i++]; }
      if (txt) parts.push({ k: 'lit', v: unent(txt) }); i++; el.attrs.push({ name: a[1], parts });
    }
    let txt = '';
    const flush = () => { if (txt.trim()) el.content.push({ k: 'lit', v: unent(txt), text: true }); txt = ''; };
    for (;;) {
      if (i >= s.length) fail(`<${el.name}> is never closed`);
      if (s.startsWith('</', i)) { flush(); const e = s.indexOf('>', i); const nm = s.slice(i + 2, e).trim(); if (nm !== el.name) { this.pos = i; this.err(`</${nm}> does not close <${el.name}>`); } this.pos = e + 1; this.cache = null; return el; }
      if (s.startsWith('<!--', i)) { flush(); const e = s.indexOf('-->', i); i = e + 3; continue; }
      if (s[i] === '<') { flush(); this.pos = i; this.cache = null; el.content.push(this.constructor_()); i = this.pos; continue; }
      if (s[i] === '{' && s[i + 1] === '{') { txt += '{'; i += 2; continue; } if (s[i] === '}' && s[i + 1] === '}') { txt += '}'; i += 2; continue; }
      if (s[i] === '{') { flush(); this.pos = i + 1; this.cache = null; el.content.push(this.expr()); this.op('}'); i = this.pos; continue; }
      txt += s[i++];
    }
  }
}
const AXES = ['child', 'descendant', 'descendant-or-self', 'self', 'parent', 'ancestor', 'ancestor-or-self', 'following-sibling', 'preceding-sibling', 'following', 'preceding', 'attribute'];
const KIND = ['text', 'node', 'comment', 'element', 'attribute', 'processing-instruction', 'document-node'];
export const parseXQuery = src => new P(src).module();

/* ---------------- evaluation ---------------- */
const docOrder = a => { const nodes = a.filter(isNode); if (nodes.length !== a.length) return a; const seen = new Set(); return nodes.filter(x => seen.has(x) ? false : (seen.add(x), true)).sort((x, y) => x.order - y.order); };
function axisNodes(n, axis) {
  const kids = x => x.children; const out = [];
  const desc = x => { for (const c of kids(x)) { out.push(c); desc(c); } };
  switch (axis) {
    case 'child': return n.children.slice();
    case 'attribute': return n.attrs.slice();
    case 'self': return [n];
    case 'parent': return n.parent ? [n.parent] : [];
    case 'descendant': desc(n); return out;
    case 'descendant-or-self': out.push(n); desc(n); return out;
    case 'ancestor': for (let p = n.parent; p; p = p.parent) out.push(p); return out;
    case 'ancestor-or-self': for (let p = n; p; p = p.parent) out.push(p); return out;
    case 'following-sibling': { if (!n.parent || n.type === 'attr') return []; const s = n.parent.children; return s.slice(s.indexOf(n) + 1); }
    case 'preceding-sibling': { if (!n.parent || n.type === 'attr') return []; const s = n.parent.children; return s.slice(0, s.indexOf(n)).reverse(); }
    case 'following': { const res = []; let x = n.type === 'attr' ? n.parent : n; for (; x && x.parent; x = x.parent) { const s = x.parent.children; for (const f of s.slice(s.indexOf(x) + 1)) { res.push(f); const d = []; (function w(y) { for (const c of y.children) { d.push(c); w(c); } })(f); res.push(...d); } } return res; }
    case 'preceding': { const anc = new Set(); for (let p = n.parent; p; p = p.parent) anc.add(p); const root = rootOf(n); const all = []; (function w(y) { for (const c of y.children) { all.push(c); w(c); } })(root);
      return all.filter(x => x.order < n.order && !anc.has(x)).reverse(); }
  }
  return [];
}
const rootOf = n => { while (n.parent) n = n.parent; return n; };
function testOk(x, t, axis) {
  if (t.kind === 'node') return true;
  if (t.kind === 'text') return x.type === 'text'; if (t.kind === 'comment') return x.type === 'comment'; if (t.kind === 'pi') return x.type === 'pi'; if (t.kind === 'doc') return x.type === 'doc';
  if (t.kind === 'element') return x.type === 'elem' && (!t.name || t.name === '*' || x.name === t.name);
  if (t.kind === 'attribute') return x.type === 'attr' && (!t.name || t.name === '*' || x.name === t.name);
  const principal = axis === 'attribute' ? 'attr' : 'elem';
  return x.type === principal && (t.name === '*' || x.name === t.name || (t.name.endsWith(':*') && x.name.startsWith(t.name.slice(0, -1))) || (t.name.startsWith('*:') && x.name.split(':').pop() === t.name.slice(2)));
}
const atomize = seq => seq.map(v => isNode(v) ? { u: strVal(v) } : v);   // {u}: untyped text from a node
const raw = v => v && typeof v === 'object' && 'u' in v ? v.u : v;
const toNum = v => { v = raw(v); if (typeof v === 'number') return v; if (typeof v === 'boolean') return v ? 1 : 0; const s = String(v).trim(); return s === '' ? NaN : Number(s); };
const toStr = v => { if (isNode(v)) return strVal(v); v = raw(v); return typeof v === 'number' ? fmtAtom(v) : String(v); };
function ebv(seq) {
  if (!seq.length) return false; if (isNode(seq[0])) return true;
  if (seq.length > 1) fail('A condition got a sequence of several values; use exists(), some ... satisfies, or [1]');
  const v = raw(seq[0]); if (typeof v === 'boolean') return v; if (typeof v === 'number') return v !== 0 && !isNaN(v); return String(v).length > 0;
}
function compareAtoms(a, b, op) {
  const au = a && typeof a === 'object', bu = b && typeof b === 'object';
  let x = raw(a), y = raw(b);
  if (typeof x === 'number' || typeof y === 'number') { x = toNum(x); y = toNum(y); }
  else if (typeof x === 'boolean' || typeof y === 'boolean') { x = typeof x === 'boolean' ? x : String(x) === 'true'; y = typeof y === 'boolean' ? y : String(y) === 'true'; }
  else { x = String(x); y = String(y); }
  switch (op) { case '=': case 'eq': return x === y; case '!=': case 'ne': return x !== y; case '<': case 'lt': return x < y; case '<=': case 'le': return x <= y; case '>': case 'gt': return x > y; case '>=': case 'ge': return x >= y; }
}

export class XQuery {
  constructor(doc) { this.doc = doc; this.fns = {}; }
  run(src) {
    const t0 = Date.now(); const trace = [];
    const m = parseXQuery(src); const vars = {};
    for (const d of m.decls) { if (d.fn) this.fns[d.fn + '#' + d.params.length] = d; else vars[d.v] = this.ev(d.e, { item: this.doc, pos: 1, size: 1, vars, trace: null }); }
    const result = this.ev(m.e, { item: this.doc, pos: 1, size: 1, vars, trace, top: true });
    return { result, trace, ms: Date.now() - t0 };
  }
  ev(e, c) {
    switch (e.k) {
      case 'lit': return [e.v];
      case 'seq': return e.items.flatMap(x => this.ev(x, c));
      case 'var': if (!(e.v in c.vars)) fail(`Variable $${e.v} is not defined`); return c.vars[e.v];
      case 'ctx': if (c.item === undefined) fail('There is no context item here (.)'); return [c.item];
      case 'path': return this.path(e, c);
      case 'or': return [ebv(this.ev(e.l, c)) || ebv(this.ev(e.r, c))];
      case 'and': return [ebv(this.ev(e.l, c)) && ebv(this.ev(e.r, c))];
      case 'neg': { const v = this.ev(e.e, c); return v.length ? [-toNum(atomize(v)[0])] : []; }
      case 'concat': return [toStr1(this.ev(e.l, c)) + toStr1(this.ev(e.r, c))];
      case 'range': { const a = this.ev(e.l, c), b = this.ev(e.r, c); if (!a.length || !b.length) return []; const out = []; for (let i = toNum(atomize(a)[0]); i <= toNum(atomize(b)[0]); i++) out.push(i); return out; }
      case 'cmp': {
        const L = this.ev(e.l, c), R = this.ev(e.r, c);
        if (e.op === 'is' || e.op === '<<' || e.op === '>>') { if (!L.length || !R.length) return []; const a = L[0], b = R[0]; return [e.op === 'is' ? a === b : e.op === '<<' ? a.order < b.order : a.order > b.order]; }
        const A = atomize(L), B = atomize(R);
        if (e.gen) { for (const a of A) for (const b of B) if (compareAtoms(a, b, e.op)) return [true]; return [false]; }
        if (!A.length || !B.length) return []; if (A.length > 1 || B.length > 1) fail(`${e.op} compares single values; use = (or another general comparison) for sequences`);
        return [compareAtoms(A[0], B[0], e.op)];
      }
      case 'arith': {
        const A = atomize(this.ev(e.l, c)), B = atomize(this.ev(e.r, c)); if (!A.length || !B.length) return [];
        if (A.length > 1 || B.length > 1) fail(`Arithmetic (${e.op}) needs single values, got a sequence of ${Math.max(A.length, B.length)}; use sum() or [1]`);
        const x = toNum(A[0]), y = toNum(B[0]);
        switch (e.op) { case '+': return [x + y]; case '-': return [x - y]; case '*': return [x * y]; case 'div': return [x / y]; case 'idiv': if (y === 0) fail('idiv by zero'); return [Math.trunc(x / y)]; case 'mod': return [x % y]; }
      }
      case 'set': { const A = this.ev(e.l, c), B = this.ev(e.r, c); if (![...A, ...B].every(isNode)) fail(`${e.op} works on nodes only`);
        if (e.op === 'union') return docOrder([...A, ...B]); const bs = new Set(B); return docOrder(A.filter(x => e.op === 'intersect' ? bs.has(x) : !bs.has(x))); }
      case 'if': return ebv(this.ev(e.c, { ...c, top: false })) ? this.ev(e.t, c) : this.ev(e.e, c);
      case 'quant': { const go = (i, vars) => { if (i === e.binds.length) return ebv(this.ev(e.cond, { ...c, vars, top: false })); const seq = this.ev(e.binds[i].e, { ...c, vars, top: false });
          return e.q === 'some' ? seq.some(x => go(i + 1, { ...vars, [e.binds[i].v]: [x] })) : seq.every(x => go(i + 1, { ...vars, [e.binds[i].v]: [x] })); };
        return [go(0, c.vars)]; }
      case 'instof': { const v = this.ev(e.e, c); const ok = (e.occ === '' ? v.length === 1 : e.occ === '?' ? v.length <= 1 : e.occ === '+' ? v.length >= 1 : true) && v.every(x => typeOk(x, e.t)); return [ok]; }
      case 'cast': { const v = atomize(this.ev(e.e, c)); if (!v.length) return e.test ? [true] : []; try { const r = castTo(v[0], e.t); return e.test ? [true] : [r]; } catch (er) { if (e.test) return [false]; throw er; } }
      case 'flwor': return this.flwor(e, c);
      case 'call': return this.call(e, c);
      case 'elem': return [this.construct(e, c)];
      case 'comp': {
        if (e.kind === 'text') return [mk('text', { value: atomize(this.ev(e.body, c)).map(toStr).join(' ') })];
        const name = toStr1(this.ev(e.name, c));
        if (e.kind === 'attribute') return [mk('attr', { name, value: atomize(this.ev(e.body, c)).map(toStr).join(' ') })];
        return [this.construct({ name, attrs: [], content: [e.body] }, c)];
      }
    }
    fail('Cannot evaluate ' + e.k);
  }
  path(e, c) {
    let cur;
    if (e.abs) { if (!isNode(c.item)) fail('A path starting with / needs a document'); cur = [rootOf(c.item)]; }
    else cur = c.item === undefined ? [] : [c.item];
    const tr = c.top && c.trace ? [] : null;
    if (e.abs && tr) tr.push({ src: '/', nodes: cur.slice(), note: 'the document root' });
    for (let si = 0; si < e.steps.length; si++) {
      const st = e.steps[si];
      if (st.sep === '//') { cur = docOrder(cur.flatMap(n => isNode(n) ? axisNodes(n, 'descendant-or-self') : fail('// needs nodes on its left'))); }
      const next = [];
      if (st.k === 'axis') {
        for (const n of cur) { if (!isNode(n)) fail(`The step ${st.src} needs nodes, but got the value ${toStr(n)}`);
          let got = axisNodes(n, st.axis).filter(x => testOk(x, st.test, st.axis));
          for (const p of st.preds) got = this.pred(got, p, c);
          next.push(...got); }
        cur = docOrder(next);
      } else {
        const res = [];
        if (si === 0 && !e.abs) { let got = this.ev(st.e, c); for (const p of st.preds) got = this.pred(got, p, c); res.push(...got); }
        else cur.forEach((n, i) => { let got = this.ev(st.e, { ...c, item: n, pos: i + 1, size: cur.length, top: false }); for (const p of st.preds) got = this.pred(got, p, c); res.push(...got); });
        cur = res.every(isNode) ? docOrder(res) : res;
      }
      if (tr) tr.push({ src: (st.sep === '//' && (si || e.abs) ? '//' : si || e.abs ? '/' : '') + st.src, nodes: cur.slice() });
    }
    if (tr && tr.length > 1) c.trace.push({ kind: 'path', src: e.src, steps: tr });
    return cur;
  }
  pred(seq, p, c) {
    return seq.filter((x, i) => { const r = this.ev(p, { ...c, item: x, pos: i + 1, size: seq.length, top: false });
      if (r.length === 1 && typeof raw(r[0]) === 'number' && !(r[0] && r[0].u !== undefined)) return raw(r[0]) === i + 1; return ebv(r); });
  }
  flwor(e, c) {
    let tuples = [c.vars]; const tr = c.top && c.trace ? [] : null;
    for (const cl of e.clauses) {
      switch (cl.k) {
        case 'for': tuples = tuples.flatMap(v => this.ev(cl.e, { ...c, vars: v, top: false }).map((x, i) => ({ ...v, [cl.v]: [x], ...(cl.at ? { [cl.at]: [i + 1] } : {}) }))); break;
        case 'let': tuples = tuples.map(v => ({ ...v, [cl.v]: this.ev(cl.e, { ...c, vars: v, top: false }) })); break;
        case 'where': tuples = tuples.filter(v => ebv(this.ev(cl.e, { ...c, vars: v, top: false }))); break;
        case 'count': tuples = tuples.map((v, i) => ({ ...v, [cl.v]: [i + 1] })); break;
        case 'order': { const keyed = tuples.map((v, i) => ({ v, i, k: cl.keys.map(k => { const a = atomize(this.ev(k.e, { ...c, vars: v, top: false })); if (a.length > 1) fail('order by needs one value per tuple'); return a[0]; }) }));
          keyed.sort((x, y) => { for (let j = 0; j < cl.keys.length; j++) { const a = x.k[j], b = y.k[j]; const ea = a === undefined, eb = b === undefined; let d;
            if (ea || eb) d = ea && eb ? 0 : (ea ? -1 : 1) * (cl.keys[j].empty === 'greatest' ? -1 : 1);
            else { const na = toNum(a), nb = toNum(b); d = !isNaN(na) && !isNaN(nb) && (typeof raw(a) === 'number' || typeof raw(b) === 'number' || (raw(a) !== '' && raw(b) !== '')) ? na - nb : String(raw(a)).localeCompare(String(raw(b))); }
            if (d) return cl.keys[j].desc ? -d : d; } return x.i - y.i; });
          tuples = keyed.map(x => x.v); break; }
        case 'group': { const groups = new Map(); const keyVars = cl.keys.map(k => k.v);
          for (const v of tuples) { const vv = { ...v }; for (const k of cl.keys) if (k.e) vv[k.v] = this.ev(k.e, { ...c, vars: v, top: false });
            const key = JSON.stringify(cl.keys.map(k => atomize(vv[k.v]).map(toStr))); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(vv); }
          tuples = [...groups.values()].map(g => { const o = { ...c.vars }; const all = new Set(g.flatMap(t => Object.keys(t)));
            for (const k of all) o[k] = keyVars.includes(k) ? atomize(g[0][k]).map(raw) : g.flatMap(t => t[k] || []); return o; });
          break; }
      }
      if (tr) tr.push({ src: cl.src, tuples: tuples.length, sample: tuples.slice(0, 8).map(v => Object.fromEntries(Object.entries(v).filter(([k]) => !(k in c.vars) || ['for', 'let'].includes(cl.k)).map(([k, x]) => [k, x.slice(0, 4).map(y => isNode(y) ? '<' + (y.name || y.type) + '>' + (y.type === 'attr' || y.type === 'text' ? '=' + y.value : '') : toStr(y)).join(', ') + (x.length > 4 ? ` … (${x.length})` : '')]))) });
    }
    const out = tuples.flatMap(v => this.ev(e.ret, { ...c, vars: v, top: false }));
    if (tr) { tr.push({ src: 'return …', tuples: out.length, note: `${out.length} item${out.length === 1 ? '' : 's'} returned` }); c.trace.push({ kind: 'flwor', src: e.src, steps: tr }); }
    return out;
  }
  construct(e, c) {
    const el = mk('elem', { name: e.name });
    for (const a of e.attrs || []) { const v = a.parts.map(p => p.k === 'lit' ? p.v : atomize(this.ev(p, { ...c, top: false })).map(toStr).join(' ')).join(''); el.attrs.push(mk('attr', { name: a.name, value: v, parent: el })); }
    let pendingAtoms = [];
    const flushAtoms = () => { if (pendingAtoms.length) { el.children.push(mk('text', { value: pendingAtoms.join(' '), parent: el })); pendingAtoms = []; } };
    for (const part of e.content) {
      if (part.k === 'lit' && part.text) { flushAtoms(); el.children.push(mk('text', { value: part.v, parent: el })); continue; }
      const vals = this.ev(part, { ...c, top: false });
      for (const v of vals) {
        if (isNode(v)) { flushAtoms();
          if (v.type === 'attr') { if (el.children.length) fail(`An attribute (${v.name}) must come before the content of <${el.name}>`); el.attrs = el.attrs.filter(a => a.name !== v.name); el.attrs.push(mk('attr', { name: v.name, value: v.value, parent: el })); }
          else if (v.type === 'doc') v.children.forEach(ch => el.children.push(copy(ch, el)));
          else el.children.push(copy(v, el)); }
        else pendingAtoms.push(toStr(v));
      }
      flushAtoms();
    }
    // merge neighbouring text nodes
    el.children = el.children.reduce((a, x) => { const p = a[a.length - 1]; if (p && p.type === 'text' && x.type === 'text') p.value += x.value; else a.push(x); return a; }, []);
    renumber(el); return el;
  }
  call(e, c) {
    const user = this.fns[e.name + '#' + e.args.length];
    if (user) { const vars = { ...c.vars }; user.params.forEach((p, i) => vars[p] = this.ev(e.args[i], c)); return this.ev(user.body, { ...c, vars, top: false }); }
    const A = i => this.ev(e.args[i], { ...c, top: false }); const n = e.args.length;
    const S = i => { const v = A(i); return v.length ? toStr(v[0]) : ''; };
    const N = i => { const v = atomize(A(i)); return v.length ? toNum(v[0]) : NaN; };
    const ctxOr = () => n ? A(0) : [c.item];
    switch (e.name) {
      case 'doc': case 'collection': return [rootOf(this.doc)];
      case 'root': { const v = ctxOr(); return v.length ? [rootOf(v[0])] : []; }
      case 'position': return [c.pos]; case 'last': return [c.size];
      case 'count': return [A(0).length];
      case 'sum': { const v = atomize(A(0)); return [v.reduce((s, x) => s + toNum(x), 0)]; }
      case 'avg': { const v = atomize(A(0)); return v.length ? [v.reduce((s, x) => s + toNum(x), 0) / v.length] : []; }
      case 'min': case 'max': { const v = atomize(A(0)); if (!v.length) return []; const nums = v.every(x => !isNaN(toNum(x))); const vals = v.map(x => nums ? toNum(x) : toStr(x)); return [vals.reduce((m, x) => (e.name === 'min' ? x < m : x > m) ? x : m)]; }
      case 'distinct-values': { const out = [], seen = new Set(); for (const x of atomize(A(0))) { const r = raw(x); const k = typeof r === 'number' ? 'n' + r : 's' + String(r); if (!seen.has(k)) { seen.add(k); out.push(r); } } return out; }
      case 'string': { const v = ctxOr(); return [v.length ? toStr(v[0]) : '']; }
      case 'data': return atomize(ctxOr()).map(raw);
      case 'number': { const v = atomize(ctxOr()); return [v.length ? toNum(v[0]) : NaN]; }
      case 'boolean': return [ebv(A(0))]; case 'not': return [!ebv(A(0))]; case 'true': return [true]; case 'false': return [false];
      case 'exists': return [A(0).length > 0]; case 'empty': return [A(0).length === 0];
      case 'name': case 'local-name': case 'node-name': { const v = ctxOr(); if (!v.length) return ['']; const nm = v[0].name || ''; return [e.name === 'local-name' ? nm.split(':').pop() : nm]; }
      case 'concat': return [e.args.map((_, i) => S(i)).join('')];
      case 'string-join': return [atomize(A(0)).map(toStr).join(n > 1 ? S(1) : '')];
      case 'contains': return [S(0).includes(S(1))]; case 'starts-with': return [S(0).startsWith(S(1))]; case 'ends-with': return [S(0).endsWith(S(1))];
      case 'substring': { const s = S(0), st = Math.round(N(1)); const len = n > 2 ? Math.round(N(2)) : Infinity; return [[...s].filter((_, i) => i + 1 >= st && i + 1 < st + len).join('')]; }
      case 'substring-before': { const s = S(0), t = S(1); const i = s.indexOf(t); return [i < 0 ? '' : s.slice(0, i)]; }
      case 'substring-after': { const s = S(0), t = S(1); const i = s.indexOf(t); return [i < 0 ? '' : s.slice(i + t.length)]; }
      case 'string-length': return [(n ? S(0) : toStr(c.item)).length];
      case 'normalize-space': return [(n ? S(0) : toStr(c.item)).trim().replace(/\s+/g, ' ')];
      case 'upper-case': return [S(0).toUpperCase()]; case 'lower-case': return [S(0).toLowerCase()];
      case 'translate': { const s = S(0), f = S(1), t = S(2); return [[...s].map(ch => { const i = f.indexOf(ch); return i < 0 ? ch : t[i] ?? ''; }).join('')]; }
      case 'tokenize': return S(0).split(new RegExp(n > 1 ? S(1) : '\\s+')).filter((x, i, a) => !(x === '' && (i === 0 || i === a.length - 1)));
      case 'matches': return [new RegExp(S(1), n > 2 ? S(2) : '').test(S(0))];
      case 'replace': return [S(0).replace(new RegExp(S(1), 'g' + (n > 3 ? S(3) : '')), S(2).replace(/\$(\d)/g, '$$$1'))];
      case 'round': { const v = N(0); return isNaN(v) ? [] : [Math.round(v)]; } case 'floor': return [Math.floor(N(0))]; case 'ceiling': return [Math.ceil(N(0))]; case 'abs': return [Math.abs(N(0))];
      case 'reverse': return A(0).slice().reverse();
      case 'subsequence': { const s = A(0), st = Math.round(N(1)); const len = n > 2 ? Math.round(N(2)) : Infinity; return s.filter((_, i) => i + 1 >= st && i + 1 < st + len); }
      case 'index-of': { const s = atomize(A(0)), t = atomize(A(1))[0]; return s.map((x, i) => compareAtoms(x, t, '=') ? i + 1 : 0).filter(Boolean); }
      case 'head': return A(0).slice(0, 1); case 'tail': return A(0).slice(1);
      case 'insert-before': { const s = A(0), p = N(1), t = A(2); return [...s.slice(0, p - 1), ...t, ...s.slice(p - 1)]; }
      case 'remove': { const s = A(0), p = N(1); return s.filter((_, i) => i + 1 !== p); }
      case 'deep-equal': return [serialize({ type: 'doc', children: A(0) }) === serialize({ type: 'doc', children: A(1) })];
      case 'zero-or-one': case 'exactly-one': case 'one-or-more': return A(0);
      case 'current-date': return [new Date().toISOString().slice(0, 10)];
      case 'error': fail(n ? S(n > 1 ? 1 : 0) : 'error() was called');
      case 'trace': return A(0);
      case 'xs:integer': case 'xs:int': case 'xs:decimal': case 'xs:double': case 'xs:float': case 'xs:string': case 'xs:boolean': case 'xs:date': { const v = atomize(A(0)); return v.length ? [castTo(v[0], e.name)] : []; }
    }
    fail(`Unknown function ${e.name}#${n}`);
  }
}
const toStr1 = seq => seq.length ? toStr(seq[0]) : '';
function castTo(v, t) { t = t.replace(/^xs:/, ''); const r = raw(v);
  if (['integer', 'int', 'long'].includes(t)) { const x = toNum(r); if (isNaN(x)) fail(`Cannot cast "${r}" to xs:integer`); return Math.trunc(x); }
  if (['decimal', 'double', 'float'].includes(t)) { const x = toNum(r); if (isNaN(x) && t === 'decimal') fail(`Cannot cast "${r}" to xs:decimal`); return x; }
  if (t === 'boolean') { const s = String(r); if (s === 'true' || s === '1') return true; if (s === 'false' || s === '0') return false; fail(`Cannot cast "${r}" to xs:boolean`); }
  return toStr(r); }
function typeOk(x, t) { t = t.replace(/^xs:/, ''); if (t === 'item') return true; if (t === 'node') return isNode(x); if (t === 'element') return isNode(x) && x.type === 'elem'; if (t === 'attribute') return isNode(x) && x.type === 'attr'; if (t === 'text') return isNode(x) && x.type === 'text';
  const r = raw(x); if (['integer', 'int'].includes(t)) return typeof r === 'number' && Number.isInteger(r); if (['decimal', 'double', 'numeric', 'float'].includes(t)) return typeof r === 'number'; if (t === 'string') return typeof r === 'string' && !(x && x.u !== undefined); if (t === 'boolean') return typeof r === 'boolean'; if (t === 'anyAtomicType') return !isNode(x); return false; }
function copy(n, parent) { const c = mk(n.type, { name: n.name, value: n.value, parent }); c.attrs = n.attrs.map(a => mk('attr', { name: a.name, value: a.value, parent: c })); c.children = n.children.map(ch => copy(ch, c)); return c; }
export const itemText = v => isNode(v) ? serialize(v) : toStr(v);
export { isNode };
