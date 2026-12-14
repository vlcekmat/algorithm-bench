// Find usages: every place a class, method or field is used, line by line.
// Text finds every occurrence of the name; what the analyzer knows (resolved calls, type names as each file sees them,
// imports, declarations) says which occurrences really are this symbol, which might be, and which are something else
// with the same name. Calls whose line does not spell the name (interface dispatch, Kotlin properties) come from the call graph.
import { langOf } from './parsers.js';

const ID = /[\w$]/;
// what each character of a file is: 0 code, 1 comment, 2 string (template literal ${...} and Python f-string braces count as code)
// can a regex literal start at i? (the last code character before it is an operator or opening bracket, or a keyword like return)
function regexStart(text, i, mask) {
  let j = i - 1; while (j >= 0 && (text[j] === ' ' || text[j] === '\t' || mask[j] === 1)) j--;
  if (j < 0 || text[j] === '\n') return true;
  const c = text[j]; if ('(,=:[!&|?{};+-*%<>~^'.includes(c)) return true;
  if (/[\w$]/.test(c)) { let k = j; while (k >= 0 && /[\w$]/.test(text[k])) k--; return /^(return|typeof|case|do|else|in|of|instanceof|new|delete|void|throw|yield|await)$/.test(text.slice(k + 1, j + 1)); }
  return false;
}
export function lexMask(text, lang) {
  const n = text.length, out = new Uint8Array(n), py = lang === 'python', js = lang === 'ts' || lang === 'tsx', kt = lang === 'kotlin';
  const fill = (a, b, v) => { out.fill(v, a, Math.min(b, n)); };
  const stack = [];   // template literals: brace depth of each open ${ ... }
  let i = 0;
  // a template literal from i (just after ` or a closing } of ${...}); returns where code resumes
  const tmpl = from => { let j = from; while (j < n) { const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') { fill(from, j + 1, 2); return j + 1; }
      if (c === '$' && text[j + 1] === '{') { fill(from, j + 2, 2); stack.push(0); return j + 2; }
      j++; }
    fill(from, n, 2); return n; };
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (py ? c === '#' : c === '/' && d === '/') { let j = text.indexOf('\n', i); if (j < 0) j = n; fill(i, j, 1); i = j; continue; }
    if (!py && c === '/' && d === '*') { let j = text.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; fill(i, j, 1); i = j; continue; }
    if (js && c === '`') { fill(i, i + 1, 2); i = tmpl(i + 1); continue; }
    // a regex literal (/['"`]/g): a / where a value can start, up to the closing / outside a [class]; masked like a string
    if (js && c === '/' && d !== '/' && d !== '*' && regexStart(text, i, out)) { let j = i + 1, cls = false;
      for (; j < n && text[j] !== '\n'; j++) { const x = text[j]; if (x === '\\') { j++; continue; } if (cls) { if (x === ']') cls = false; continue; } if (x === '[') cls = true; else if (x === '/') break; }
      if (j < n && text[j] === '/') { j++; while (j < n && /[a-z]/i.test(text[j])) j++; fill(i, j, 2); i = j; continue; } }
    if (js && stack.length) { if (c === '{') stack[stack.length - 1]++; else if (c === '}') { if (stack[stack.length - 1] === 0) { stack.pop(); fill(i, i + 1, 2); i = tmpl(i + 1); continue; } stack[stack.length - 1]--; } }
    if (c === '"' || c === "'") {
      // Python and Kotlin / Java triple quotes
      if ((py || c === '"') && text.startsWith(c + c + c, i)) { let j = text.indexOf(c + c + c, i + 3); j = j < 0 ? n : j + 3; fill(i, j, 2); i = j; continue; }
      // Python prefixes (f'', r'') are just letters before the quote; Kotlin "$x" / "${x}" templates: braces are code
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') {
        if (text[j] === '\\') { j += 2; continue; }
        if ((kt && text[j] === '$' && text[j + 1] === '{') || (py && text[j] === '{' && /[fF]/.test(text[i - 1] || '') && text[j + 1] !== '{')) {
          const open = kt ? j + 2 : j + 1; fill(i, open, 2); let depth = 0, k = open;
          for (; k < n && text[k] !== '\n'; k++) { if (text[k] === '{') depth++; else if (text[k] === '}') { if (!depth) break; depth--; } }
          i = k; j = k + 1; continue;
        }
        j++;
      }
      fill(i, j + 1, 2); i = j + 1; continue;
    }
    i++;
  }
  return out;
}

// per graph: calls by file and line, unresolved calls, declarations, the file models
function index(graph) {
  if (graph._ux) return graph._ux;
  const callsAt = new Map(), unresAt = new Map(), mAt = new Map(), tAt = new Map(), files = new Map(), byTarget = new Map();
  const push = (M, k, v) => { if (!M.has(k)) M.set(k, []); M.get(k).push(v); };
  for (const [from, es] of graph.edges) { const m = graph.methods.get(from); if (!m || m.external) continue;
    for (const e of es) { push(callsAt, m.file + ':' + e.line, e); for (const t of e.targets || []) push(byTarget, t.id, e); if (e.declared) push(byTarget, e.declared, e); } }
  for (const u of graph.stats.unresolvedCalls || []) { const m = graph.methods.get(u.from); if (m) push(unresAt, m.file + ':' + u.line, u); }
  // and per file: its methods and types (for around()), its lexer mask and line starts (made on first use)
  const mIn = new Map(), tIn = new Map(), facadeIn = new Map(), lex = new Map();
  for (const m of graph.methods.values()) if (!m.external && m.fn) { push(mAt, m.file + ':' + m.fn.line, m); push(mIn, m.file, m); }
  for (const t of graph.types.values()) if (t.file) { if (!t.facade) { push(tAt, t.file.path + ':' + t.line, t); push(tIn, t.file.path, t); } else if (!facadeIn.has(t.file.path)) facadeIn.set(t.file.path, t); if (!files.has(t.file.path)) files.set(t.file.path, t.file); }
  graph._ux = { callsAt, unresAt, mAt, tAt, files, byTarget, mIn, tIn, facadeIn, lex };
  return graph._ux;
}
// methods / types declared at a line, or a few lines above it (annotations, decorators, a modifier on its own line)
const declsNear = (M, path, line, ok) => { const out = []; for (let l = line; l >= Math.max(1, line - 8); l--) for (const x of M.get(path + ':' + l) || []) if (ok(x)) out.push(x); return out; };
const DECLISH = /^[\s\w$<>[\],.?@:*&'"()=]*$/;
// the innermost method and type around a line
// (only the file's own declarations: walking the whole project for every match froze big projects)
function around(graph, path, line) {
  const X = index(graph); let m = null, t = null;
  for (const x of X.mIn.get(path) || []) { const a = x.fn.line, b = x.fn.endLine || a;
    if (a <= line && line <= b && (!m || b - a < (m.fn.endLine || m.fn.line) - m.fn.line)) m = x; }
  if (m) return { m, t: m.owner };
  for (const x of X.tIn.get(path) || []) { const a = x.line, b = (x.decl && x.decl.endLine) || a;
    if (a <= line && line <= b && (!t || b - a < ((t.decl && t.decl.endLine) || t.line) - t.line)) t = x; }
  return { m: null, t: t || X.facadeIn.get(path) || null };
}
const lineStarts = text => { const a = [0]; for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) a.push(i + 1); return a; };
const lineOf = (starts, pos) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo; };
const IMPORT_LINE = /^\s*(import\b|from\s+[\w.]+\s+import\b|export\s+(\*|\{[^}]*\})\s*from\b|using\b|#\s*include\b|const\s+\{?[^=]*\}?\s*=\s*require\()/;
const isAncestor = (graph, sub, sup) => graph.ancestors(sub).includes(sup);
// a method that overrides / implements the target, or the other way round
const related = (graph, a, b) => a.name === b.name && a.params.length === b.params.length && (isAncestor(graph, a.owner.fqn, b.owner.fqn) || isAncestor(graph, b.owner.fqn, a.owner.fqn));

// what to look for -> { k, id, name, display, words }
export function usageTarget(graph, key) {
  const [k, ...rest] = String(key).split(':'), id = rest.join(':');
  if (k === 't') { const t = graph.types.get(id); return t ? { k, id, name: t.simple, display: t.name, t } : null; }
  if (k === 'm') { const m = graph.methods.get(id); if (!m || m.external) return null; return { k, id, name: m.ctor ? m.owner.simple : m.name, display: m.ctor ? m.owner.name + ' constructor' : m.display, m }; }
  if (k === 'fd') { const i = id.lastIndexOf('#'), t = graph.types.get(id.slice(0, i)), n = id.slice(i + 1); return t && t.fields.has(n) ? { k, id, name: n, display: t.name + '.' + n, t, f: t.fields.get(n) } : null; }
  return null;
}

// -> { target, hits: [{ path, line, col, len, text, kind, sure: 'yes' | 'maybe' | 'mention', where: { m, t }, note }], other, decl }
// kinds: call, new, type, extends, implements (an override), import, render (JSX), static, check (instanceof / cast), reference,
//        read, write, comment, string
export function usages(graph, key) {
  const T = usageTarget(graph, key); if (!T) return null;
  const X = index(graph), hits = [], seen = new Set(); let other = 0, decl = null;
  const name = T.name, re = new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`, 'g');
  const add = h => { const k = h.path + ':' + h.line + ':' + h.col; if (seen.has(k)) return; seen.add(k); hits.push(h); };
  // the target's own methods and the methods that call into it, for 'calls into' and for the facade case
  const tMethods = T.k === 't' ? T.t.methods.filter(m => !m.external) : [];
  const facade = T.k === 't' && T.t.facade;
  for (const [path, text] of graph.sources) {
    if (facade) break;   // a module / file: its imports and calls, below
    if (!name || text.indexOf(name) < 0) continue;   // an empty name would match everywhere, forever
    let L = X.lex.get(path); if (!L || L.text !== text) X.lex.set(path, L = { text, mask: lexMask(text, langOf(path)), starts: lineStarts(text) });
    const lang = langOf(path), mask = L.mask, starts = L.starts, fm = X.files.get(path);
    re.lastIndex = 0; let mt; const hidden = [];
    // a declaration of a parameter / local with the field's name: [from, to] where the name means that one instead
    const shadow = (text, mask, pos, before) => {
      if (!/[\w$>\]]\s+$/.test(before) || /=>\s*$/.test(before) || /\b(return|throw|new|else|case|this|self|await|yield|in|of|is|as|instanceof)\s+$/.test(before) || /\.\s*$/.test(before)) return null;
      // inside a parameter list: the body after it; else the rest of the enclosing block
      let open = 0; for (let j = pos - 1; j >= 0; j--) { if (mask[j]) continue; const c = text[j]; if (c === ';' || c === '{' || c === '}') break; if (c === ')') open--; else if (c === '(') open++; }
      let depth = 0, j = pos, entered = false;
      for (; j < text.length; j++) { if (mask[j]) continue; const c = text[j];
        if (c === '{') { depth++; entered = true; } else if (c === '}') { if (depth === 0) break; depth--; if (open > 0 && entered && depth === 0) break; } }
      hidden.push([pos, j]); return true; };
    while ((mt = re.exec(text))) {
      if (!mt[0].length) { re.lastIndex++; continue; }
      const pos = mt.index, ln = lineOf(starts, pos), line = ln + 1, ls = starts[ln], le = (starts[ln + 1] || text.length + 1) - 1;
      const lt = text.slice(ls, le).replace(/\r$/, ''), col = pos - ls, before = lt.slice(0, col), after = lt.slice(col + name.length);
      const h = { path, line, col, len: name.length, text: lt };
      if (mask[pos] === 1 || mask[pos] === 2) { add({ ...h, kind: mask[pos] === 1 ? 'comment' : 'string', sure: 'mention' }); continue; }
      if (T.k === 'fd' && !/\b(this|self)\s*\.\s*$/.test(before) && hidden.some(([a, b]) => pos > a && pos < b)) { other++; continue; }
      const A = around(graph, path, line); h.where = A.m ? { k: 'm', id: A.m.id, name: A.m.display } : A.t ? { k: 't', id: A.t.fqn, name: A.t.name } : null;
      const r = T.k === 't' ? classifyType(graph, X, T, h, before, after, fm, A, lang)
        : T.k === 'm' ? classifyMethod(graph, X, T, h, before, after, fm, A, lang)
        : classifyField(graph, X, T, h, before, after, A, T.f.line === line && T.t.file && T.t.file.path === path ? null : shadow(text, mask, pos, before));
      if (!r) continue;
      if (r === 'other') { other++; continue; }
      if (r.kind === 'declaration') { decl = decl || { ...h, ...r }; continue; }
      add({ ...h, ...r });
    }
  }
  // calls the text did not catch (or a module's whole API): from the call graph
  const viaGraph = (mid, note) => { for (const e of X.byTarget.get(mid) || []) { const from = graph.methods.get(e.from); if (!from) continue;
      const text = (graph.sources.get(from.file) || '').split(/\r?\n/)[e.line - 1] || '';
      const k = from.file + ':' + e.line;
      const same = hits.filter(x => x.path + ':' + x.line === k && x.sure !== 'mention');
      if (same.some(x => x.kind === 'call' || x.kind === 'render' || x.kind === 'new' || x.kind === 'reference')) continue;
      if (same.length) { const x = same[0], n = note || (e.dispatch && (e.targets || []).length > 1 ? `one of ${e.targets.length} implementations` : null); if (n && !(x.note || '').includes(n)) x.note = x.note ? x.note + '; ' + n : n; continue; }
      const col = Math.max(0, text.indexOf(e.name));
      add({ path: from.file, line: e.line, col, len: col >= 0 && text.includes(e.name) ? e.name.length : 0, text, kind: e.ctx === 'jsx' || /^\s*<|<\s*$/.test(text.slice(0, col)) && /^[A-Z]/.test(e.name) ? 'render' : 'call', sure: 'yes',
        where: { k: 'm', id: from.id, name: from.display }, note: note || (e.dispatch && (e.targets || []).length > 1 ? `one of ${e.targets.length} implementations` : null) }); } };
  if (T.k === 'm') viaGraph(T.id);
  if (T.k === 't') for (const m of tMethods) if (!m.ctor || !facade) viaGraph(m.id, facade ? null : `calls ${m.ctor ? 'the constructor' : m.name + '()'}`);
  if (facade) moduleImports(graph, X, T, add);
  // calls from inside the type itself are not uses of it
  const own = h => T.k === 't' && h.where && ((h.where.k === 'm' && graph.methods.get(h.where.id)?.owner === T.t) || (h.where.k === 't' && h.where.id === T.id)) && h.kind !== 'comment' && h.kind !== 'string';
  const out = hits.filter(h => !own(h) || h.kind === 'extends' || h.kind === 'new');
  const ORDER = { yes: 0, maybe: 1, mention: 2 };
  out.sort((a, b) => ORDER[a.sure] - ORDER[b.sure] || a.path.localeCompare(b.path) || a.line - b.line || a.col - b.col);
  return { target: { k: T.k, id: T.id, key, name: T.name, display: T.display }, hits: out, other, inside: hits.length - out.length, decl };
}

function classifyType(graph, X, T, h, before, after, fm, A, lang) {
  // a declaration: of this type, or of another one with the same name
  const tDecl = declsNear(X.tAt, h.path, h.line, t => t.simple === T.name && ((t.decl && t.decl.endLine) || t.line) >= h.line);
  if (tDecl.length && /\b(class|interface|enum|record|struct|object|trait|type|def)\s+[\w$]*$/.test(before)) return tDecl.includes(T.t) ? { kind: 'declaration', sure: 'yes' } : 'other';
  // constructors are declared with the type's name: not a use
  const mDecl = (X.mAt.get(h.path + ':' + h.line) || []).filter(m => m.ctor && m.owner.simple === T.name && /^\s*\(/.test(after));
  if (mDecl.length) return mDecl.some(m => m.owner === T.t) ? null : 'other';
  // which type the name means here: qualified (pkg.Order, Outer.Inner, ns.Order) or as the file sees it
  let q = before.match(/([\w$]+(?:\s*(?:\.|::)\s*[\w$]+)*)\s*(?:\.|::)\s*$/);
  let id = null;
  if (q) { const dotted = q[1].replace(/\s*::\s*|\s*\.\s*/g, '.') + '.' + T.name; id = graph.types.has(dotted) ? dotted : fm ? graph.typeNameAt(dotted, fm, A.t) : null;
    if (!(id && graph.types.has(id))) {
      // a member access (order.Order is not a type) unless the prefix is a namespace import of this module
      const head = q[1].split(/\s*(?:\.|::)\s*/)[0], ns = fm && fm.imports.find(im => im.alias === head);
      if (ns && (ns.path + '.' + T.name === T.id || ns.module === T.t.file?.pkg)) id = T.id; else return 'other'; } }
  else id = fm ? graph.typeNameAt(T.name, fm, A.t) : null;
  let sure = 'yes';
  if (id !== T.id) {
    if (id && graph.types.has(id)) return 'other';
    // not visible as this type: another library type of the same name if the file imports one, else we cannot tell
    if (fm && fm.imports.some(im => im.alias === T.name && !im.star)) return 'other';
    if (fm && T.t.file && fm.lang !== T.t.file.lang) return 'other';
    sure = 'maybe';
  }
  let kind = 'type';
  if (IMPORT_LINE.test(h.text)) kind = 'import';
  else if (/\bnew\s+$/.test(before) || (/^\s*\(/.test(after) && /^(kotlin|python|cpp)$/.test(lang) && (q || !/[\w$]\s*$/.test(before)))) kind = 'new';
  else if (/\b(extends|implements)\b[^{;]*$/.test(before) || (/^\s*(class|interface|object|data\s+class|abstract\s+class|open\s+class|struct)\b[^({]*[:(][^{]*$/.test(before) && /^[\s,)>{]/.test(after) && lang !== 'ts' && lang !== 'tsx' && lang !== 'java')) kind = 'extends';
  else if (/<\s*$/.test(before) && /^[\s/>]/.test(after) && (lang === 'tsx' || lang === 'ts') && !/[\w$)\]]\s*<\s*$/.test(before)) kind = 'render';
  else if (/\b(instanceof|is|as)\s+$/.test(before) || (/\(\s*$/.test(before) && /^\s*\)\s*[\w$(]/.test(after))) kind = 'check';
  else if (/^\s*::/.test(after)) kind = 'reference';
  else if (/^\s*\.\s*[\w$]/.test(after)) kind = 'static';
  return { kind, sure };
}

function classifyMethod(graph, X, T, h, before, after, fm, A, lang) {
  const M = T.m, key = h.path + ':' + h.line;
  if (M.ctor) {   // a constructor: uses of the type's name that build one
    const r = classifyType(graph, X, { ...T, k: 't', id: M.owner.fqn, t: M.owner, name: M.owner.simple }, h, before, after, fm, A, lang);
    if (r === 'other' || !r) return r; if (r.kind === 'declaration') return null;
    return r.kind === 'new' ? r : null;
  }
  // a declaration: this one, one that overrides / implements it, or another method of the same name
  const decl = declsNear(X.mAt, h.path, h.line, m => m.name === M.name && (m.fn.endLine || m.fn.line) >= h.line);
  if (decl.length && !/(\.|::)\s*$/.test(before) && /^\s*(\(|=|:|<)/.test(after) && !/\b(return|new|await|yield)\b|[=(,]\s*$/.test(before.replace(/\b(const|let|var|val)\s+$/, ''))) {
    if (decl.includes(M)) return { kind: 'declaration', sure: 'yes' };
    if (decl.some(d => related(graph, d, M))) return { kind: 'implements', sure: 'yes', note: isAncestor(graph, decl[0].owner.fqn, M.owner.fqn) ? 'overrides it' : 'it overrides this one' };
    return 'other';
  }
  if (IMPORT_LINE.test(h.text)) {
    if (!fm) return { kind: 'import', sure: 'maybe' };
    const im = fm.imports.find(x => x.alias === M.name || (x.path || '').endsWith('.' + M.name));
    if (im && (im.path === M.owner.fqn + '.' + M.name || im.path === M.id)) return { kind: 'import', sure: 'yes' };
    return im ? 'other' : { kind: 'import', sure: 'maybe' };
  }
  const calls = (X.callsAt.get(key) || []).filter(e => e.name === M.name);
  const callNext = /^\s*(\(|<[^>]*>\s*\(|`)/.test(after) || (/<\s*$/.test(before) && /^[\s/>]/.test(after));
  if (calls.length) {
    if (calls.some(e => (e.targets || []).some(t => t.id === M.id) || e.declared === M.id)) {
      const e = calls.find(e => (e.targets || []).some(t => t.id === M.id) || e.declared === M.id);
      return { kind: /<\s*$/.test(before) ? 'render' : /::\s*$/.test(before) ? 'reference' : 'call', sure: 'yes', note: e.dispatch && e.targets.length > 1 ? `one of ${e.targets.length} implementations` : e.declared !== M.id && (e.targets || []).some(t => t.id === M.id) ? 'through an interface' : null };
    }
    if (calls.every(e => e.untyped) && callNext) return { kind: 'call', sure: 'maybe', note: 'the receiver\'s type is not known' };
    if (callNext) return 'other';
  }
  const unres = (X.unresAt.get(key) || []).some(u => u.name === M.name);
  if (unres && callNext) return { kind: 'call', sure: 'maybe', note: 'the call could not be resolved' };
  // <Name /> outside any function (a route table, a top-level element): a render of the imported component
  if (/<\s*$/.test(before) && /^[\s/>]/.test(after) && !calls.length && fm && (fm.imports.some(im => im.alias === M.name && (im.path === M.owner.fqn + '.' + M.name || im.path === M.id)) || (M.owner.facade && M.owner.file === fm)))
    return { kind: 'render', sure: 'yes', note: A.m ? null : 'outside a component' };
  if (callNext) return 'other';   // a call the analyzer resolved to something else, or a local function of the same name
  // a reference without a call: obj::name, this.name passed on, onClick={name}, .then(name), { name } shorthand
  const owner = M.owner, inOwn = A.t && (A.t === owner || isAncestor(graph, A.t.fqn, owner.fqn));
  if (/::\s*$/.test(before)) { const q = before.match(/([\w$.]+)\s*::\s*$/); const id = q && fm ? graph.typeNameAt(q[1], fm, A.t) : null;
    return id === owner.fqn || (q && /^(this|super)$/.test(q[1]) && inOwn) ? { kind: 'reference', sure: 'yes' } : id && graph.types.has(id) ? 'other' : { kind: 'reference', sure: 'maybe' }; }
  if (/\b(this|self)\s*\.\s*$/.test(before)) return inOwn ? { kind: 'reference', sure: 'yes', note: 'passed on, not called here' } : 'other';
  if (/\.\s*$/.test(before)) return { kind: 'reference', sure: 'maybe', note: 'a property of an object whose type is not known' };
  // a bare name: the function itself in its own module / class, or imported under this name
  const imported = fm && fm.imports.some(im => im.alias === M.name && (im.path === owner.fqn + '.' + M.name || im.path === M.id));
  if (imported || (owner.facade && fm && owner.file === fm) || (inOwn && !owner.facade)) return { kind: 'reference', sure: 'yes', note: 'passed on, not called here' };
  if (fm && fm.imports.some(im => im.alias === M.name)) return 'other';
  return /^\s*[:=]/.test(after) || /\b(const|let|var|val|def|function)\s+$/.test(before) ? 'other' : { kind: 'reference', sure: 'maybe' };
}

function classifyField(graph, X, T, h, before, after, A, isDecl) {
  if (isDecl && !(T.f.line === h.line && T.t.file && T.t.file.path === h.path)) return 'other';
  const owner = T.t, inOwn = A.t && (A.t === owner || isAncestor(graph, A.t.fqn, owner.fqn));
  if (T.f.line === h.line && owner.file && owner.file.path === h.path) return { kind: 'declaration', sure: 'yes' };
  const rw = /^\s*(=(?!=)|\+=|-=|\*=|\/=|\?\?=|\|\|=|&&=|\+\+|--)/.test(after) || /(\+\+|--)\s*(this\s*\.\s*)?$/.test(before) ? 'write' : 'read';
  // a module's constant / variable (export const LIMIT = 10, MAX_SIZE = 5 in Python): bare in its own file, imported by name elsewhere
  if (owner.facade) {
    const same = owner.file && owner.file.path === h.path, fm = X.files.get(h.path), ims = (fm && fm.imports) || [];
    const fromOwner = im => im.module === owner.fqn || (im.path && (im.path === owner.fqn || im.path.startsWith(owner.fqn + '.')));
    if (/^\s*(import|export)\b.*\bfrom\b|^\s*from\s+\S+\s+import\b|^\s*import\s/.test(h.text) && !same) return ims.some(fromOwner) || /\bexport\b/.test(h.text) ? { kind: 'import', sure: 'yes' } : 'other';
    if (/^\s*:(?!:)/.test(after) && /[{,]\s*$/.test(before)) return 'other';   // a key of an object literal with the same name
    const dot = /([\w$]+)\s*\.\s*$/.exec(before);
    if (dot) return ims.some(im => fromOwner(im) && im.alias === dot[1] && (im.star || im.path === owner.fqn || im.dflt)) ? { kind: rw, sure: 'yes' } : 'other';   // ns.LIMIT through import * as ns
    if (/^\s*\(/.test(after) && !(T.f.t && T.f.t.k === 'fn')) return 'other';
    if (same) return { kind: rw, sure: 'yes' };
    return ims.some(im => fromOwner(im) && (im.path === owner.fqn + '.' + T.name) && (im.alias || T.name) === T.name) ? { kind: rw, sure: 'yes' } : 'other';
  }
  if (/\b(this|self)\s*\.\s*$/.test(before)) return inOwn ? { kind: rw, sure: 'yes' } : 'other';
  // Limits.MAX_ITEMS: through the class's own name (a static field / constant)
  { const q = /([A-Za-z_$][\w$]*)\s*\.\s*$/.exec(before);
    if (q && /^[A-Z]/.test(q[1])) { const r = q[1] === owner.simple && !graph.refAt ? { k: 't', id: owner.fqn } : graph.refAt ? graph.refAt(q[1], h.path) : null;
      if (r && r.k === 't' && (r.id === owner.fqn || isAncestor(graph, r.id, owner.fqn))) return { kind: rw, sure: 'yes' }; } }
  if (/\.\s*$/.test(before)) return { kind: rw, sure: inOwn ? 'yes' : 'maybe', note: inOwn ? null : 'on an object whose type is not checked' };
  if (/^\s*\(/.test(after)) return 'other';   // a call of something else with the same name
  // bare: inside the owner (Java / Kotlin / C++ implicit this) it is the field unless a local or parameter shadows it
  if (inOwn && !(owner.file && /^(python|ts|tsx)$/.test(owner.file.lang))) {
    const m = A.m && A.m.fn; if (m && ((m.params || []).some(p => p.n === T.name) || (m.locals && m.locals[T.name]))) return 'other';
    return { kind: rw, sure: 'yes' };
  }
  return 'other';
}

// a JavaScript / TypeScript / Python module (or a C++ / Kotlin file of functions): who imports it
function moduleImports(graph, X, T, add) {
  const fqn = T.id, path = T.t.file.path, base = path.split('/').pop().replace(/\.[^.]+$/, ''), word = base === 'index' || base === '__init__' ? path.split('/').slice(-2, -1)[0] : base;
  for (const [p, fm] of X.files) {
    if (p === path) continue;
    const ims = fm.imports.filter(im => im.module === fqn || (im.path && (im.path === fqn || im.path.startsWith(fqn + '.'))));
    if (!ims.length) continue;
    const lines = (graph.sources.get(p) || '').split(/\r?\n/);
    let found = false;
    lines.forEach((lt, i) => { if (!word || !IMPORT_LINE.test(lt) && !/\bfrom\s+['"]/.test(lt) && !/require\(/.test(lt)) return; const col = lt.indexOf(word); if (col < 0) return;
      found = true; add({ path: p, line: i + 1, col, len: word.length, text: lt, kind: 'import', sure: 'yes', where: null, note: ims.map(im => im.alias).filter(Boolean).slice(0, 6).join(', ') || null }); });
    if (!found) add({ path: p, line: 1, col: 0, len: 0, text: lines[0] || '', kind: 'import', sure: 'yes', where: null, note: 'imported through an index file: ' + ims.map(im => im.alias).filter(Boolean).slice(0, 6).join(', ') });
  }
  // loaded lazily: import('./routes/app/discussions/discussion'), require('../x'), React.lazy(() => import(...))
  const noExt = path.replace(/\.[^.]+$/, ''), noIndex = noExt.replace(/\/(index|__init__)$/, '');
  const norm = parts => { const out = []; for (const x of parts) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); } return out.join('/'); };
  for (const [p, text] of graph.sources) {
    if (p === path || !/\b(import|require)\s*\(/.test(text)) continue;
    const lines = text.split(/\r?\n/);
    lines.forEach((lt, i) => { for (const m of lt.matchAll(/\b(?:import|require)\s*\(\s*['"`]([^'"`]+)['"`]/g)) {
      const spec = m[1].replace(/\.[cm]?[jt]sx?$/, ''); let hit = false;
      if (spec.startsWith('.')) { const full = norm([...p.split('/').slice(0, -1), ...spec.split('/')]); hit = full === noExt || full === noIndex; }
      else { const tail = spec.replace(/^([@~#$]|src)\//, ''); hit = tail.length > 2 && (noExt.endsWith('/' + tail) || noIndex.endsWith('/' + tail) || noExt === tail); }
      if (hit) add({ path: p, line: i + 1, col: m.index + m[0].indexOf(m[1]), len: m[1].length, text: lt, kind: 'import', sure: 'yes', where: null, note: 'loaded lazily' }); } });
  }
}

// the methods and types that use it, with how (for the Used by list of a class page)
export function usedBySummary(res) {
  const by = new Map();
  for (const h of res.hits) { if (h.sure !== 'yes' || !h.where) continue; const k = h.where.k + ':' + h.where.id;
    if (!by.has(k)) by.set(k, { ...h.where, kinds: new Set(), n: 0, path: h.path, line: h.line }); const x = by.get(k); x.kinds.add(h.kind); x.n++; }
  return [...by.values()].map(x => ({ ...x, kinds: [...x.kinds] })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
