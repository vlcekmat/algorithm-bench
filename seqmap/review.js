// Code review of a merge request / diff in Explore: the changed files one by one, what each change reaches,
// things worth a second look (found in the added lines and the call graph), and the reviewer's notes as Markdown.
// No drawing and no DOM here; the bench renders it, a CLI could print it.
import { langOf } from './parsers.js';
import { parseDiff, typeChange } from './diff.js';
import { roleOf } from './core.js';
import { exploreIndex, fileDeps } from './explore.js';

export const hash = s => { let h = 5381; s = String(s); for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
const isTest = p => /(^|\/)src\/(test|androidTest|testFixtures|integrationTest)\//.test(p) || /(^|\/)(tests?|__tests__|spec|specs)\//.test(p)
  || /(Test|Tests|IT|Spec)\.(java|kt|kts|scala|groovy)$/.test(p) || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(p) || /(_test|_unittest|Test)\.(cc|cpp|cxx|h|hpp)$/.test(p) || /\.(test|spec)\.[jt]sx?$/.test(p);

// -> [{ path, old, status, add, del, hunks, src (path of the analyzed file, or null), code, test, hash, methods: [{ id, k }], types: [{ id, k }], threads }]
//    order 'deps' (default): a changed file comes after the changed files it uses, so what it builds on is read first; 'layer': API first, data model last
//    each file also gets: group, groupLabel (the sidebar's headings), uses / usedBy (the other changed files it uses / that use it), together (files that use each other)
export function reviewFiles(graph, changes, diffText, { threads = null, order = 'deps' } = {}) {
  const files = parseDiff(diffText), paths = graph && graph.sources ? [...graph.sources.keys()] : [];
  const match = p => { let best = null; for (const q of paths) if (q === p || p.endsWith('/' + q) || q.endsWith('/' + p)) if (!best || q.length > best.length) best = q; return best; };
  const out = files.map(f => {
    let add = 0, del = 0; for (const h of f.hunks) for (const l of h.lines) { if (l.t === '+') add++; else if (l.t === '-') del++; }
    const src = f.status === 'deleted' ? null : match(f.newPath);
    const methods = [], types = [];
    if (src && changes) {
      for (const [id, k] of changes.methods) { const m = graph.methods.get(id); if (m && m.file === src) methods.push({ id, k, line: m.fn ? m.fn.line : m.line || 0 }); }
      for (const [id, k] of changes.types) { const t = graph.types.get(id); if (t && t.file && t.file.path === src) types.push({ id, k, line: t.line || 0 }); }
      methods.sort((a, b) => a.line - b.line); types.sort((a, b) => a.line - b.line);
    }
    const th = (threads || []).filter(t => t.path && (t.path === f.newPath || t.path === f.oldPath));
    return { path: f.newPath, old: f.oldPath, status: f.status, add, del, hunks: f.hunks, src, code: !!langOf(f.newPath), test: isTest(f.newPath),
      hash: hash(f.hunks.map(h => h.lines.map(l => l.t + l.s).join('\n')).join('\n@@\n')), methods, types, threads: th };
  });
  // the order a reviewer reads in: top-down through the layers (API first, data model last), then tests, then everything else
  for (const f of out) { f.layer = fileLayer(graph, f); f.uses = []; f.usedBy = []; f.together = []; }
  linkFiles(graph, out);
  if (order !== 'deps') { for (const f of out) { f.group = f.layer; f.groupLabel = LAYER_NAMES[f.layer]; } return out.sort((a, b) => LAYERS.indexOf(a.layer) - LAYERS.indexOf(b.layer) || a.path.localeCompare(b.path)); }
  return depOrder(out);
}
export const LAYER_NAMES = { controller: 'API / controllers', ui: 'UI components', service: 'Services', other: 'Other classes', integration: 'Messaging / HTTP clients', repository: 'Repositories', data: 'Data model', test: 'Tests', config: 'Config and other files' };

// which changed files use which (calls, types named in the code, imports, includes), among the changed ones only
function linkFiles(graph, files) {
  const bySrc = new Map(files.filter(f => f.src).map(f => [f.src, f]));
  if (!graph || bySrc.size < 2) return;
  for (const [k] of fileDeps(graph)) { const i = k.indexOf('\n'), a = bySrc.get(k.slice(0, i)), b = bySrc.get(k.slice(i + 1));
    if (a && b && a !== b) { a.uses.push(b.path); b.usedBy.push(a.path); } }
  // C++: a .cpp and its own header are one piece: the header first
  for (const f of files) if (f.src && /\.(c|cc|cpp|cxx)$/.test(f.src)) { const h = [...bySrc.values()].find(x => x !== f && /\.(h|hh|hpp|hxx)$/.test(x.src) && x.src.replace(/\.[^.]*$/, '') === f.src.replace(/\.[^.]*$/, ''));
    if (h && !f.uses.includes(h.path)) { f.uses.push(h.path); h.usedBy.push(f.path); } }
}

// dependencies first: files that use each other (a cycle) are one step, read together; between files that are equally ready,
// the lower layer first (the data model before what changes it), then the one more of the change builds on
function depOrder(files) {
  const code = files.filter(f => f.code && f.src && !f.test), tests = files.filter(f => f.test), rest = files.filter(f => !code.includes(f) && !f.test);
  const at = new Map(code.map((f, i) => [f.path, i]));
  // strongly connected groups (Tarjan)
  let idx = 0; const st = [], on = new Set(), I = new Map(), low = new Map(), comp = new Map(), comps = [];
  const visit = v => { I.set(v, idx); low.set(v, idx); idx++; st.push(v); on.add(v);
    for (const w of code[v].uses.map(p => at.get(p)).filter(x => x != null)) { if (!I.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), I.get(w))); }
    if (low.get(v) === I.get(v)) { const c = []; let w; do { w = st.pop(); on.delete(w); comp.set(w, comps.length); c.push(w); } while (w !== v); comps.push(c); } };
  for (let v = 0; v < code.length; v++) if (!I.has(v)) visit(v);
  // step of each group: 1 + the highest step of what it uses
  const need = comps.map(() => new Set()), step = new Array(comps.length).fill(0);
  comps.forEach((c, ci) => { for (const v of c) for (const p of code[v].uses) { const w = at.get(p); if (w != null && comp.get(w) !== ci) need[ci].add(comp.get(w)); } });
  const stepOf = ci => { if (step[ci]) return step[ci]; step[ci] = -1; let s = 1; for (const d of need[ci]) s = Math.max(s, (step[d] > 0 ? step[d] : stepOf(d)) + 1); return step[ci] = s; };
  comps.forEach((_, ci) => stepOf(ci));
  const rank = f => { const L = ['data', 'repository', 'integration', 'other', 'service', 'ui', 'controller']; const i = L.indexOf(f.layer); return i < 0 ? 3 : i; };
  const key = ci => { const fs = comps[ci].map(v => code[v]); return [step[ci], Math.min(...fs.map(rank)), -Math.max(...fs.map(f => f.usedBy.length)), fs.map(f => f.path).sort()[0]]; };
  const cmp = (a, b) => { const A = key(a), B = key(b); for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) return A[i] < B[i] ? -1 : 1; return 0; };
  const ordered = [];
  for (const ci of comps.map((_, i) => i).sort(cmp)) {
    // inside a group of files that use each other: next the one that uses the fewest of the group's unread files
    const left = comps[ci].map(v => code[v]), fs = [], inG = new Set(left.map(f => f.path));
    while (left.length) { const read = new Set(fs.map(f => f.path)), open = f => f.uses.filter(p => inG.has(p) && !read.has(p) && p !== f.path).length;
      left.sort((a, b) => open(a) - open(b) || rank(a) - rank(b) || b.usedBy.length - a.usedBy.length || a.path.localeCompare(b.path)); fs.push(left.shift()); }
    for (const f of fs) { f.step = step[ci]; f.together = fs.length > 1 ? fs.filter(x => x !== f).map(x => x.path) : []; ordered.push(f); }
  }
  const anyDeps = ordered.some(f => f.uses.length);
  for (const f of ordered) { f.group = 'step' + f.step;
    f.groupLabel = !anyDeps ? 'Changed code (none of it uses another changed file)' : f.step === 1 ? 'Step 1 · builds on no other change' : `Step ${f.step} · builds on step${f.step > 2 ? 's 1–' + (f.step - 1) : ' 1'}`;
    if (f.together.length) f.groupLabel += ` · ${f.together.length + 1} files use each other`; }
  // tests: after the code, in the order of the first changed file each one tests
  const pos = new Map(ordered.map((f, i) => [f.path, i]));
  const tpos = f => Math.min(Infinity, ...f.uses.map(p => pos.get(p)).filter(x => x != null));
  tests.sort((a, b) => tpos(a) - tpos(b) || a.path.localeCompare(b.path));
  for (const f of tests) { f.group = 'test'; f.groupLabel = 'Tests'; }
  rest.sort((a, b) => a.path.localeCompare(b.path)); for (const f of rest) { f.group = 'config'; f.groupLabel = LAYER_NAMES.config; }
  return [...ordered, ...tests, ...rest];
}
export const LAYERS = ['controller', 'ui', 'service', 'other', 'integration', 'repository', 'data', 'test', 'config'];
// the layer of a changed file: the role of its changed type (or its first type); tests and non-code files have their own
function fileLayer(graph, f) {
  if (f.test) return 'test';
  if (!f.code || !f.src || !graph) return 'config';
  const ts = [...graph.types.values()].filter(t => t.file && t.file.path === f.src);
  const t = (f.types.length && graph.types.get(f.types[0].id)) || (f.methods.length && graph.methods.get(f.methods[0].id).owner) || ts.find(x => !x.facade) || ts[0];
  const r = t ? roleOf(graph, t.fqn) : 'other';
  return LAYERS.includes(r) ? r : 'other';
}

// where the change sits in the app: the types it touches in their layers, the calls between them, and (faded) the types that call into it
// -> { cols: [{ role, nodes: [{ id, name, role, diff, ctx, file }] }], edges: [{ a, b, n }] }
export function changeMap(graph, changes, files, { ctx = 3 } = {}) {
  const touched = new Map(), fileOf = new Map();
  for (const f of files) { for (const t of f.types) { touched.set(t.id, t.k); fileOf.set(t.id, f.path); }
    for (const x of f.methods) { const m = graph.methods.get(x.id); if (m && !m.external) { if (!touched.has(m.owner.fqn)) touched.set(m.owner.fqn, typeChange(changes, graph, m.owner.fqn) || 'changed'); fileOf.set(m.owner.fqn, f.path); } } }
  const ownerOf = id => { const m = graph.methods.get(id); return m && !m.external ? m.owner.fqn : null; };
  // context: who calls into the changed methods from outside the change
  const callers = new Map();
  for (const [from, es] of graph.edges) { const a = ownerOf(from); if (!a || touched.has(a)) continue;
    for (const e of es) if (!e.external && e.targets.some(t => changes.methods.has(t.id))) callers.set(a, (callers.get(a) || 0) + 1); }
  const by = {};
  const node = (id, c) => { const t = graph.types.get(id), r = roleOf(graph, id); return { id, name: t ? t.name : id.split('.').pop(), role: LAYERS.includes(r) ? r : 'other', diff: c ? null : touched.get(id) || 'changed', ctx: c, file: fileOf.get(id) || null }; };
  for (const id of touched.keys()) { if (!graph.types.has(id)) continue; const n = node(id, false); (by[n.role] = by[n.role] || []).push(n); }
  const extra = {};
  for (const [id, k] of [...callers].sort((a, b) => b[1] - a[1])) { const n = node(id, true); const l = extra[n.role] = extra[n.role] || []; if (l.length < ctx) { l.push(n); (by[n.role] = by[n.role] || []).push(n); } }
  const cols = LAYERS.filter(r => by[r] && by[r].length).map(role => ({ role, nodes: by[role].sort((a, b) => a.ctx - b.ctx || a.name.localeCompare(b.name)) }));
  const shown = new Set(cols.flatMap(c => c.nodes.map(n => n.id))), pair = new Map();
  for (const [from, es] of graph.edges) { const a = ownerOf(from); if (!a || !shown.has(a)) continue;
    for (const e of es) { if (e.external) continue; for (const t of e.targets) { const b = t.obj && shown.has(t.obj) ? t.obj : ownerOf(t.id); if (!b || b === a || !shown.has(b)) continue; const k = a + '\n' + b; pair.set(k, (pair.get(k) || 0) + 1); } } }
  return { cols, edges: [...pair].map(([k, n]) => { const [a, b] = k.split('\n'); return { a, b, n }; }) };
}

// the methods of the analyzed file a line falls in, innermost first
export function methodAt(graph, src, line) {
  let best = null;
  for (const m of graph.methods.values()) { if (m.external || !m.fn || m.file !== src) continue; const a = m.fn.line, b = m.fn.endLine || a;
    if (line >= a && line <= b && (!best || b - a < (best.fn.endLine || best.fn.line) - best.fn.line)) best = m; }
  return best;
}

// how far a change reaches: direct callers (and which of them this change leaves alone), and the entry points above it
export function impact(graph, id, changes) {
  const ex = exploreIndex(graph), callers = ex.callers.get(id) || [];
  const direct = [...new Set(callers.map(c => c.from))];
  const untouched = direct.filter(c => !(changes && changes.methods.has(c)));
  const roots = new Set(), seen = new Set([id]), q = [id];
  while (q.length && seen.size < 4000) { const x = q.shift(), cs = ex.callers.get(x) || [];
    if (!cs.length && x !== id) roots.add(x);
    for (const c of cs) if (!seen.has(c.from)) { seen.add(c.from); q.push(c.from); } }
  return { callers: direct, untouched, entries: [...roots], reach: seen.size - 1 };
}

// the declaration of a method (up to its body) touched by the diff: its signature may have changed
function signatureChanged(graph, m, changes) {
  const ch = changes.lines.get(m.file); if (!ch || !m.fn) return false;
  const text = graph.sources.get(m.file); if (!text) return false;
  const L = text.split(/\r?\n/);
  for (let n = m.fn.line, k = 0; n <= (m.fn.endLine || m.fn.line) && k < 8; n++, k++) {
    if (ch.kinds.get(n) === 'changed' || (ch.removedBefore.has(n) && ch.kinds.get(n))) return true;
    const s = L[n - 1] || ''; if (/[{]\s*$|[{]\s*\S|:\s*(#.*)?$|\)\s*=\s*\S|;\s*$/.test(s) && !/^\s*@/.test(s)) break;
  }
  return false;
}

// patterns in added lines worth a second look; lang: null = every language
const LINE_CHECKS = [
  { id: 'conflict', sev: 'high', title: 'Merge conflict markers left in', why: 'The file will not compile or behaves oddly.', re: /^(<<<<<<<( |$)|>>>>>>>( |$)|=======$)/ },
  { id: 'secret', sev: 'high', title: 'Possible secrets in the code', why: 'Passwords, keys and tokens belong in configuration or a vault, not in the repository.',
    re: /\b(pass(word|wd)?|secret|api[_-]?key|access[_-]?key|auth[_-]?token|private[_-]?key|client[_-]?secret)\b["']?\s*[:=]\s*["'][^"'\s]{6,}["']|-----BEGIN [A-Z ]*PRIVATE KEY-----/i },
  { id: 'debug', sev: 'med', title: 'Debug output', why: 'Prints and stack traces to the console usually should be logging, or removed.',
    re: /System\.(out|err)\.print|\.printStackTrace\(\s*\)|console\.(log|debug|trace)\(|^\s*debugger;?\s*$|std::(cout|cerr)\s*<<|pdb\.set_trace\(|^\s*breakpoint\(\)/ },
  { id: 'debug', lang: 'python', re: /^\s*print\(/ }, { id: 'debug', lang: 'kotlin', re: /^\s*println\(/ },
  { id: 'todo', sev: 'low', title: 'New TODO / FIXME', why: 'Work left for later: is there a ticket for it?', re: /\b(TODO|FIXME|XXX|HACK)\b/ },
  { id: 'skip', sev: 'med', title: 'Tests switched off', why: 'A disabled test hides a failure.', re: /@Disabled\b|@Ignore\b|pytest\.mark\.skip|@unittest\.skip|\bxit\(|\bx?describe\.skip\(|\bit\.skip\(|GTEST_SKIP|\bDISABLED_\w+/ },
  { id: 'silence', sev: 'low', title: 'Warnings silenced', why: 'Check the warning really is a false alarm.', re: /@SuppressWarnings|@Suppress\(|#\s*noqa|#\s*type:\s*ignore|NOLINT|eslint-disable|@ts-ignore|@ts-nocheck/ },
  { id: 'localhost', sev: 'low', title: 'Local addresses', why: 'localhost URLs rarely work outside a developer machine.', re: /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)\b/ },
];
// top-level arguments in an argument list: f(a, g(b, c)) -> 2
const argCount = t => { t = String(t || '').trim(); if (!t || /…|\.\.\./.test(t)) return t ? null : 0; let d = 0, n = 1; for (const ch of t) { if ('([{<'.includes(ch)) d++; else if (')]}>'.includes(ch)) d--; else if (ch === ',' && d === 0) n++; } return n; };
const META = Object.fromEntries(LINE_CHECKS.filter(c => c.title).map(c => [c.id, c]));

// -> [{ id, sev: 'high'|'med'|'low'|'ok', title, why, items: [{ path, line, text } | { m: id, text } | { t: fqn, text }] }]
export function reviewChecks(graph, changes, files, { threads = null, skipped = [] } = {}) {
  const found = new Map(), add = (id, item, meta = META[id]) => { if (!found.has(id)) found.set(id, { id, sev: meta.sev, title: meta.title, why: meta.why, items: [] }); const l = found.get(id).items; if (l.length < 60) l.push(item); };
  const lg = p => langOf(p) || (/\.[jt]sx?$/.test(p) ? 'js' : null);
  for (const f of files) {
    const lang = lg(f.path);
    for (const h of f.hunks) {
      const L = h.lines;
      L.forEach((l, i) => {
        if (l.t !== '+') return;
        const s = l.s;
        for (const c of LINE_CHECKS) if ((!c.lang || c.lang === lang) && !(f.test && (c.id === 'localhost' || c.id === 'debug')) && c.re.test(s)) { add(c.id, { path: f.path, line: l.n, text: s.trim() }); break; }
        // an error caught and dropped: catch (...) {} / except: pass
        const next = (L[i + 1] && L[i + 1].t === '+') ? L[i + 1].s : '';
        if (/\bcatch\b\s*(\([^)]*\))?\s*\{\s*\}/.test(s) || (/\bcatch\b\s*(\([^)]*\))?\s*\{\s*$/.test(s) && /^\s*\}/.test(next))
          || /^\s*except\b[^:]*:\s*(pass|\.\.\.)\s*$/.test(s) || (/^\s*except\b[^:]*:\s*$/.test(s) && /^\s*(pass|\.\.\.)\s*$/.test(next)))
          add('swallow', { path: f.path, line: l.n, text: s.trim() }, { sev: 'high', title: 'Errors caught and ignored', why: 'An empty catch hides failures; log, rethrow or comment why it is safe.' });
      });
    }
  }
  if (changes && graph) {
    const ex = exploreIndex(graph);
    for (const [id, k] of changes.methods) {
      const m = graph.methods.get(id); if (!m || m.external || !m.fn) continue;
      const role = roleOf(graph, m.owner.fqn), len = (m.fn.endLine || m.fn.line) - m.fn.line + 1;
      if (k === 'added') {
        const called = (ex.callers.get(id) || []).length > 0, overrides = graph.ancestors(m.owner.fqn).some(a => a !== m.owner.fqn && graph.types.get(a) && graph.types.get(a).methods.some(x => x.name === m.name));
        if (!called && !overrides && !m.ctor && role !== 'controller' && !(m.fn.annotations || []).length && !/^(main|__\w+__|setUp|tearDown|run|call|invoke|apply|get|set)$/.test(m.name) && !/^test/.test(m.name))
          add('unused', { m: id, text: m.display }, { sev: 'low', title: 'New and not called from the project', why: 'Dead code, or something a framework calls (then it is fine).' });
        if (len > 60) add('long', { m: id, text: `${m.display}: ${len} lines` }, { sev: 'low', title: 'Long new methods', why: 'Long methods are harder to test and to read; could it be split?' });
      } else if (signatureChanged(graph, m, changes)) {
        const im = impact(graph, id, changes);
        if (im.untouched.length) add('sig', { m: id, text: `${m.display}: ${im.untouched.length} caller${im.untouched.length === 1 ? '' : 's'} not in this change` },
          { sev: 'med', title: 'Signature changed, callers not updated', why: 'The declaration changed; check that the callers this change does not touch still pass the right things.' });
      }
      if ((role === 'controller' || role === 'ui') && !m.isPrivate && m.src && /^tsx?$/.test(m.src.lang)) add('ui', { m: id, text: `${m.display}${k === 'added' ? ' (new)' : ''}` }, { sev: 'low', title: 'UI components added or changed', why: 'Try it in the browser: loading, empty and error states, keyboard and screen reader use.' });
      else if (role === 'controller' && !m.isPrivate) add('api', { m: id, text: `${m.display}${k === 'added' ? ' (new)' : ''}` }, { sev: 'med', title: 'API endpoints added or changed', why: 'Clients see this: compatibility, validation, authorization, documentation.' });
    }
    for (const t of graph.types.values()) {
      if (roleOf(graph, t.fqn) !== 'data') continue;
      const fl = changes.fields.get(t.fqn), rm = changes.removedFields.get(t.fqn) || [];
      if (!fl && !rm.length) continue;
      const parts = [...(fl ? [...fl].map(([n, k]) => (k === 'added' ? '+' : '~') + n) : []), ...rm.map(x => '−' + x.n)];
      add('model', { t: t.fqn, text: `${t.name}: ${parts.join(', ')}` }, { sev: 'med', title: 'Data model changed', why: 'Stored or sent data changed shape: migrations, serialized formats, API clients, defaults for old rows.' });
    }
    // calls in the project that match no method any more, to a name the diff changed or removed: callers left behind
    const names = new Set([...[...changes.methods.keys()].map(id => graph.methods.get(id)).filter(Boolean).map(m => m.name), ...(changes.removedMethods || []).map(r => r.replace(/\(\)$/, '').split('.').pop())]);
    const strays = [...((graph.stats && graph.stats.unresolvedCalls) || [])];
    // a call on one of the project's own types that fits none of its methods ends up as a library call on that type
    for (const [from, es] of graph.edges) for (const e of es) if (e.external && e.targets.length && e.targets.every(t => graph.types.has(t.obj) && graph.types.get(t.obj).file))
      strays.push({ from, line: e.line, name: e.name, argc: argCount(e.args) });
    for (const u of strays) { if (!names.has(u.name)) continue; const m = graph.methods.get(u.from); if (!m) continue;
      add('broken', { m: u.from, line: u.line, text: `${m.display} calls ${u.name}(${u.argc == null ? '…' : u.argc + ' argument' + (u.argc === 1 ? '' : 's')}), which matches no method` },
        { sev: 'high', title: 'Calls that may no longer match', why: 'A method with this name was changed or removed, and these calls fit none of the methods now: a caller the change forgot?' }); }
    for (const r of changes.removedMethods || []) add('removed', { text: r }, { sev: 'low', title: 'Methods removed', why: 'Make sure nothing outside the project used them (other services, reflection, configuration).' });
    if (changes.mismatched) add('mismatch', { text: `${changes.mismatched} of ${changes.hunks} changed blocks do not match the loaded code` }, { sev: 'high', title: 'Diff and code disagree', why: 'The code is not the merge request\'s latest version, so marks land on the wrong lines. Load the merge request again (or pick the folder on its source branch).' });
  }
  const code = files.filter(f => f.code && !f.test && f.status !== 'deleted'), tests = files.filter(f => f.test);
  if (code.length && !tests.length) add('notests', { text: `${code.length} code file${code.length === 1 ? '' : 's'} changed, no test file` }, { sev: 'med', title: 'No tests changed', why: 'New or changed behaviour usually comes with a test. Is it covered elsewhere?' });
  else if (tests.length) for (const f of tests) add('tests', { path: f.path, line: 0, text: `${f.path}  +${f.add} −${f.del}` }, { sev: 'ok', title: 'Tests changed', why: 'Read the tests first: they say what the change is meant to do.' });
  for (const p of skipped || []) add('big', { path: p, line: 0, text: p }, { sev: 'med', title: 'Files without a diff (too large)', why: 'The server did not send these; open them in the merge request.' });
  const open = (threads || []).filter(t => t.resolved === false);
  for (const t of open) add('threads', { path: t.path, line: t.line || t.oldLine || 0, text: `${t.notes[0].author}: ${t.notes[0].body.replace(/\s+/g, ' ').slice(0, 120)}` }, { sev: 'med', title: 'Unresolved discussions', why: 'Earlier comments still waiting for an answer.' });
  const ORDER = { high: 0, med: 1, low: 2, ok: 3 };
  return [...found.values()].sort((a, b) => ORDER[a.sev] - ORDER[b.sev]);
}

// a link to a line at the merge request's head commit (GitLab or GitHub), for the notes in the Markdown
export function permalink(review, path, line) {
  if (!review || !review.sha || !review.kind) return '';
  const p = path.split('/').map(encodeURIComponent).join('/');
  if (review.kind === 'github') return `https://github.com/${review.project}/blob/${review.sha}/${p}${line ? '#L' + line : ''}`;
  return `${review.origin}/${review.project}/-/blob/${review.sha}/${p}${line ? '#L' + line : ''}`;
}

export const NOTE_KINDS = { issue: 'Issue', suggestion: 'Suggestion', question: 'Question', nit: 'Nit', praise: 'Praise' };
const VERDICT = { approve: 'Approve', changes: 'Request changes', comment: 'Comment' };
// state: { verdict, summary, notes: [{ path, line, side, kind, text, code }] }; info: the merge request (title, ref, url) or null
export function reviewMarkdown(state, { info = null, link = null } = {}) {
  const out = [], notes = [...(state.notes || [])];
  out.push(`## Review${info ? ` of ${info.ref || ''} ${info.title || ''}`.trimEnd() : ''}`);
  if (state.verdict) out.push('', `**Verdict:** ${VERDICT[state.verdict] || state.verdict}`);
  const count = k => notes.filter(n => n.kind === k).length;
  const tally = Object.keys(NOTE_KINDS).filter(count).map(k => `${count(k)} ${NOTE_KINDS[k].toLowerCase()}${count(k) === 1 || k === 'praise' ? '' : 's'}`);
  if (tally.length) out.push('', tally.join(' · '));
  if (state.summary && state.summary.trim()) out.push('', state.summary.trim());
  const by = new Map(); for (const n of notes) { if (!by.has(n.path)) by.set(n.path, []); by.get(n.path).push(n); }
  for (const [path, list] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push('', `### \`${path}\``);
    for (const n of list.sort((a, b) => (a.line || 0) - (b.line || 0))) {
      const where = n.line ? (n.side === 'old' ? `removed line ${n.line}` : `line ${n.line}`) : 'file';
      const url = n.line && n.side !== 'old' && link ? link(path, n.line) : '';
      out.push(`- **${NOTE_KINDS[n.kind] || 'Note'}** · ${url ? `[${where}](${url})` : where}${n.code ? ` · \`${n.code.trim().replace(/`/g, "'").slice(0, 100)}\`` : ''}`);
      for (const l of String(n.text || '').trim().split('\n')) out.push('  ' + l);
    }
  }
  if (!notes.length && !(state.summary || '').trim()) out.push('', '_No notes._');
  return out.join('\n') + '\n';
}

// ---- reviewing code Claude wrote: parts marked with a comment holding "todo" and "claude" ----
// Each marker starts a region: up to an end marker (a marker comment starting with END, or ending with "end"),
// else the block that starts on the next code line (to its closing bracket; in Python, to the dedent), else the lines up to the
// next blank line, the next marker, or a line less indented than the first (the end of the enclosing block).
// A marker at the end of a code line marks that line (and the block it opens).
// -> { diff: a unified diff with the regions as added lines (so the review works on them), regions: [{ path, marker, from, to, inline }], lines: n }
// A marker is a comment whose line holds all the marker's words, in any order and case ("todo" and "claude" by default:
// // TODO: review claude's boilerplate, # todo(claude), /* Claude TODO */ ...). Comments with an ignored word, and
// ignored files or folders, are left out.
export const BP_MARKER = 'todo claude';
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const markerWords = (marker = BP_MARKER) => [...new Set(String(marker || BP_MARKER).toLowerCase().match(/[a-z0-9_]+/g) || [])].filter(w => w.length > 1);
const list = x => (Array.isArray(x) ? x : String(x || '').split(/[,\n]+/)).map(s => String(s).trim()).filter(Boolean);
// what must follow a comment start: every word somewhere later on the line, none of the ignored words
export const markerSource = (marker = BP_MARKER, ignore = []) => {
  const ws = markerWords(marker); const ig = list(ignore);
  return ws.map(w => `(?=[^\\n]*\\b${reEsc(w)})`).join('') + ig.map(w => `(?![^\\n]*${reEsc(w.toLowerCase())})`).join(''); };
// is this path ignored: a folder (src/legacy/ or src/legacy), a file, or a glob (*.test.ts, src/**/generated/*)
export const ignoredPath = (path, paths = []) => list(paths).some(p => { p = p.replace(/^\.\//, '');
  if (/[*?]/.test(p)) { const re = new RegExp('(^|/)' + p.split('**').map(x => x.split('*').map(y => reEsc(y).replace(/\\\?/g, '[^/]')).join('[^/]*')).join('.*') + '$'); return re.test(path); }
  return path === p || path.startsWith(p.replace(/\/?$/, '/')) || path.includes('/' + p.replace(/\/?$/, '/')) || path.endsWith('/' + p); });
const CSTART = '(?:\\/\\/+|#+|\\/\\*+|^\\s*\\*+|--|<!--|;+)';
// Claude's code to review: the marked parts, and with `git` (uncommitted() of gitread.js) every change since the last
// commit as well, the marked lines that were already committed shown as added among them
export function boilerplate(files, { marker = BP_MARKER, ignore = [], ignorePaths = [], context = 3, git = null } = {}) {
  const m = markerSource(marker, ignore);
  const START = new RegExp(CSTART + m, 'i');
  // an end marker: the comment starts or finishes with "end"
  const END = new RegExp(`${CSTART}\\s*end\\b|\\bend\\s*(\\*\\/|-->)?\\s*$`, 'i');
  const COMMENT_ONLY = /^\s*(\/\/+|#+|\/\*+|\*+|--|<!--|;+|%+|')/;
  const regions = [], parts = []; let lines = 0, ignored = 0;
  const first = markerWords(marker).sort((a, b) => b.length - a.length)[0] || 'claude';
  const gitFiles = new Set(); let changedLines = 0;
  for (const f of files) {
    const old = git && git.changed.has(f.path) && !ignoredPath(f.path, ignorePaths) ? git.changed.get(f.path) : undefined;
    if (old === undefined && (!f.text || !f.text.toLowerCase().includes(first) || !START.test(f.text.split(/\r?\n/).find(l => START.test(l)) || ''))) continue;
    if (ignoredPath(f.path, ignorePaths)) { ignored++; continue; }
    const L = f.text.split(/\r?\n/), add = new Set(), py = /\.py$/.test(f.path), ind = s => (s.match(/^[ \t]*/)[0].replace(/\t/g, '    ')).length;
    const blank = s => !s.trim();
    const isMarker = i => START.test(L[i]) && !END.test(L[i]);
    for (let i = 0; i < L.length; i++) {
      if (!isMarker(i)) continue;
      const inline = !COMMENT_ONLY.test(L[i]) && !blank(L[i].split(/\/\/|#|\/\*/)[0]);
      let s = inline ? i : i + 1; while (s < L.length && blank(L[s])) s++;
      if (s >= L.length) continue;
      let e = -1;
      // an explicit end marker before the next start marker
      for (let j = s; j < L.length; j++) { if (END.test(L[j]) && START.test(L[j]) && j > i) { e = j - 1; break; } if (j > s && isMarker(j)) break; }
      if (e < 0) {
        const base = ind(L[s]);
        if (py ? /:\s*(#.*)?$/.test(L[s]) : openCount(L[s]) > 0) e = blockEnd(L, s, py);
        else {   // statements up to a blank line, the next marker, or the end of the enclosing block
          e = s;
          for (let j = s + 1; j < L.length; j++) {
            if (blank(L[j]) || isMarker(j) || (END.test(L[j]) && START.test(L[j]))) break;
            if (ind(L[j]) < base) break;
            e = (py ? /:\s*(#.*)?$/.test(L[j]) : openCount(L[j]) > 0) ? blockEnd(L, j, py) : j; j = e;
          }
        }
      }
      e = Math.min(e, L.length - 1);
      while (e > s && blank(L[e])) e--;
      for (let j = s; j <= e; j++) if (!(isMarker(j) && COMMENT_ONLY.test(L[j])) && !(END.test(L[j]) && START.test(L[j]) && COMMENT_ONLY.test(L[j]))) add.add(j + 1);
      regions.push({ path: f.path, marker: i + 1, from: s + 1, to: e + 1, inline });
    }
    if (old !== undefined) {
      const D = mergedDiff(f.path, old === null ? [] : old.split(/\r?\n/), L, add, context, old === null);
      if (D.text) { parts.push(D.text); lines += D.lines; changedLines += D.changed; gitFiles.add(f.path); }
      continue; }
    if (!add.size) continue;
    lines += [...add].filter(n => !blank(L[n - 1])).length;
    parts.push(fileDiff(f.path, L, add, context));
  }
  for (const d of (git && git.deleted) || []) { if (ignoredPath(d.path, ignorePaths)) continue;
    const D = mergedDiff(d.path, d.text.split(/\r?\n/), [], new Set(), context, false, true); if (D.text) { parts.push(D.text); gitFiles.add(d.path); } }
  return { diff: parts.join(''), regions, lines, ignoredFiles: ignored, gitFiles: [...gitFiles], changedLines };
}
// line by line, a to b: [{ t: ' ' | '-' | '+', o, n }] (o, n: 1-based); the shared start and end are cut off first,
// a middle too big to compare (over 4M cells) counts as removed and added whole
export function lineOps(a, b) {
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0; while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const A = a.slice(p, a.length - q), B = b.slice(p, b.length - q), mid = [];
  if (A.length * B.length > 4e6) { A.forEach((_, i) => mid.push({ t: '-', o: p + i + 1 })); B.forEach((_, j) => mid.push({ t: '+', n: p + j + 1 })); }
  else { const W = B.length + 1, T = new Uint32Array((A.length + 1) * W);
    for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) T[i * W + j] = A[i] === B[j] ? T[(i + 1) * W + j + 1] + 1 : Math.max(T[(i + 1) * W + j], T[i * W + j + 1]);
    let i = 0, j = 0;
    while (i < A.length || j < B.length) {
      if (i < A.length && j < B.length && A[i] === B[j]) { mid.push({ t: ' ', o: p + i + 1, n: p + j + 1 }); i++; j++; }
      else if (j < B.length && (i >= A.length || T[i * W + j + 1] >= T[(i + 1) * W + j])) { mid.push({ t: '+', n: p + j + 1 }); j++; }
      else { mid.push({ t: '-', o: p + i + 1 }); i++; } }
    // removed lines before the added ones of each change
    for (let k = 0; k < mid.length; k++) { if (mid[k].t !== '+') continue; let e = k; while (e < mid.length && mid[e].t !== ' ') e++;
      const run = mid.slice(k, e); mid.splice(k, run.length, ...run.filter(x => x.t === '-'), ...run.filter(x => x.t === '+')); k = e - 1; } }
  const out = []; for (let i = 0; i < p; i++) out.push({ t: ' ', o: i + 1, n: i + 1 });
  out.push(...mid);
  for (let i = 0; i < q; i++) out.push({ t: ' ', o: a.length - q + i + 1, n: b.length - q + i + 1 });
  return out;
}
// a file's change since the last commit, with the marked lines (`add`, new line numbers) that did not change shown as added
function mergedDiff(path, oldL, newL, add, ctx, isNew, isGone) {
  if (oldL.length && oldL[oldL.length - 1] === '') oldL = oldL.slice(0, -1);
  if (newL.length && newL[newL.length - 1] === '') newL = newL.slice(0, -1);
  const ops = lineOps(oldL, newL);
  for (const x of ops) if (x.t === ' ' && add.has(x.n)) x.t = '+m';
  const hot = ops.map((x, i) => x.t !== ' ' ? i : -1).filter(i => i >= 0); if (!hot.length) return { text: '', lines: 0, changed: 0 };
  const groups = []; for (const i of hot) { const g = groups[groups.length - 1]; if (g && i - g.to <= ctx * 2 + 1) g.to = i; else groups.push({ from: i, to: i }); }
  let out = `diff --git a/${path} b/${path}\n` + (isNew ? 'new file mode 100644\n' : isGone ? 'deleted file mode 100644\n' : '') + `--- ${isNew ? '/dev/null' : 'a/' + path}\n+++ ${isGone ? '/dev/null' : 'b/' + path}\n`;
  let lines = 0, changed = 0, oldSeen = 0, newSeen = 0, at = 0;
  const count = x => { if (x.t === ' ' || x.t === '-') oldSeen++; if (x.t !== '-') newSeen++; };
  for (const g of groups) {
    const a = Math.max(0, g.from - ctx), b = Math.min(ops.length - 1, g.to + ctx);
    while (at < a) count(ops[at++]);
    const o0 = oldSeen, n0 = newSeen; let oc = 0, nc = 0, body = '';
    for (let i = a; i <= b; i++) { const x = ops[i]; count(x); at = i + 1;
      if (x.t === ' ') { body += ' ' + newL[x.n - 1] + '\n'; oc++; nc++; }
      else if (x.t === '-') { body += '-' + oldL[x.o - 1] + '\n'; oc++; }
      else { const s = newL[x.n - 1]; body += '+' + s + '\n'; nc++; if (s.trim()) { lines++; if (x.t === '+') changed++; } } }
    out += `@@ -${oc ? o0 + 1 : o0},${oc} +${nc ? n0 + 1 : n0},${nc} @@\n` + body;
  }
  return { text: out, lines, changed };
}
// net count of opening brackets on a line (strings and line comments skipped)
function openCount(s) {
  let n = 0, q = null;
  for (let i = 0; i < s.length; i++) { const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '/' && s[i + 1] === '/') break; if (c === '#' && /^\s*$/.test(s.slice(0, i))) break;
    if ('{(['.includes(c)) n++; else if ('})]'.includes(c)) n--; }
  return n;
}
function blockEnd(L, s, py) {
  if (py) { const base = (L[s].match(/^\s*/)[0]).length; let e = s; for (let j = s + 1; j < L.length; j++) { if (!L[j].trim()) continue; if ((L[j].match(/^\s*/)[0]).length <= base) break; e = j; } return e; }
  let depth = 0;
  for (let j = s; j < L.length; j++) { depth += openCount(L[j]); if (depth <= 0 && j > s) return j; if (depth <= 0 && j === s) return j; }
  return L.length - 1;
}
// a unified diff of one file in which the lines in `add` are new (the old file is the same file without them)
function fileDiff(path, L, add, ctx) {
  const ns = [...add].sort((a, b) => a - b), groups = [];
  for (const n of ns) { const g = groups.at(-1); if (g && n - g.to <= ctx * 2 + 1) g.to = n; else groups.push({ from: n, to: n }); }
  let out = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
  for (const g of groups) {
    const a = Math.max(1, g.from - ctx), b = Math.min(L.length, g.to + ctx);
    const before = ns.filter(n => n < a).length;
    let oc = 0, nc = 0, body = '';
    for (let n = a; n <= b; n++) { if (add.has(n)) { body += '+' + L[n - 1] + '\n'; nc++; } else { body += ' ' + L[n - 1] + '\n'; oc++; nc++; } }
    out += `@@ -${oc ? a - before : a - before - 1},${oc} +${a},${nc} @@\n` + body;
  }
  return out;
}
// a file's text without its markers: comment lines that hold only a marker (or its end marker) go, a marker comment
// at the end of a code line is cut off
export function stripMarkers(text, marker = BP_MARKER, ignore = []) {
  const m = markerSource(marker, ignore), whole = new RegExp(`^\\s*\\{?\\s*(\\/\\/+|#+|\\/\\*+|\\*+|--|<!--)${m}.*$`, 'i'), tail = new RegExp(`\\s*(\\/\\/+|#+)${m}.*$`, 'i');
  const out = [], parts = String(text).split(/(\r?\n)/);
  for (let i = 0; i < parts.length; i += 2) { const line = parts[i], nl = parts[i + 1] || '';
    if (whole.test(line)) continue;
    out.push(line.replace(tail, '') + nl); }
  return out.join('');
}
