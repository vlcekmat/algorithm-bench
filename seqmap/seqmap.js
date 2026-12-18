// seqmap: call path between two methods -> sequence diagram. Shared by the CLI (cli.js) and the bench.
//
//   language frontends (lang/*.js)   source text -> file models (syntax only)
//   resolve.js                       file models -> call graph (JVM semantics: Java + Kotlin)
//   core.js                          call graph -> paths -> call tree -> diagram model -> PlantUML
//   trace.js                         optional runtime trace -> confirmed / unconfirmed edges
import { loadParsers, langOf } from './parsers.js';
import * as java from './lang/java.js';
import * as kotlin from './lang/kotlin.js';
import * as python from './lang/python.js';
import * as cpp from './lang/cpp.js';
import * as ts from './lang/ts.js';
import { buildGraph } from './resolve.js';
import { findMethods, findPaths, buildTree, buildCallTree, toDiagram, toPlantUML, toMermaid, parseSpec, symbolList, collectData, changedData, toDataPlantUML, toDataMermaid, pruneUnchanged, roleOf, ROLES, ROLE_STYLE } from './core.js';
import { parseDiff, diffChanges, affectedEntries } from './diff.js';
import { parseTrace, traceStatus } from './trace.js';
export { parseReviewUrl, parseRepoUrl, fetchReviewDiff, fetchReviewSource, fetchRepoSource, fetchReviewComments } from './remote.js';
import { flowOf, annotateFlow, flowPlantUML, flowMermaid, flowPseudo, flowSteps } from './flow.js';

const FRONTENDS = { java, kotlin, python, cpp, ts, tsx: ts };
// what the page can rely on; bump when the page starts using something new (2: an empty end draws the whole call tree)
export const API = 17;   // 3: participant roles, data types (diagram.data); 4: diffs (review), argument labels, data depth; 5: explore, Python; 6: C++, explore maps; 7: review in Explore; 8: JavaScript / TypeScript, boilerplate review; 9: packs, stripMarkers; 10: search, scope filters; 11: usages; 12: lifecycle; 13: component lifecycle; 14: file kinds, startHere, ui role; 15: architecture data view and what if; 16: uncommitted changes from .git; 17: UML class diagrams
export { langOf, findMethods, symbolList, toPlantUML, toMermaid, parseTrace, ROLES, ROLE_STYLE, roleOf };
export { fileDeps } from './explore.js';
export { exploreIndex, methodInfo, typeInfo, overview, layerMap, methodMap, typeMap, folderMap, scopeFilter, folders, fuzzy, searchIndex, search, searchText, methodAtLine, fileType, fileKind, fileKinds, FILE_KINDS, startHere } from './explore.js';
export { reviewFiles, reviewChecks, reviewMarkdown, impact, methodAt, permalink, hash, NOTE_KINDS, changeMap, LAYERS, LAYER_NAMES, boilerplate, lineOps, BP_MARKER, markerSource, markerWords, ignoredPath, stripMarkers } from './review.js';
export { uncommitted, blobId } from './gitread.js';
export { umlModel, umlPlantUML, umlMermaid } from './uml.js';
export { parseDiff };
export { usages, usedBySummary, usageTarget, lexMask } from './usages.js';
export { lifecycle, componentLifecycle } from './lifecycle.js';
export { dataView, dataViewJob, dataTypes, cellOf, CRUD, whatIf, whatIfMarkdown, whatIfMermaid, changeText, evidence } from './arch.js';

// other text files (tests, config, styles, docs): searched for review markers only
// GraphQL files are loaded with the code (not parsed): Explore shows them, coloured, with an outline of their operations
export const GQL_FILE = /\.(graphqls?|gql)$/i;
export const TEXT_FILE = /\.(java|kts?|py|c|cc|cpp|cxx|h|hh|hpp|hxx|cs|go|rs|rb|php|swift|scala|m|mm|[mc]?[jt]sx?|vue|svelte|html?|css|scss|sass|less|sql|ya?ml|json|xml|toml|ini|properties|gradle|sh|bash|zsh|ps1|tf|graphqls?|gql|proto|md)$|(^|\/)(Dockerfile|Makefile|CMakeLists\.txt|\.gitignore|\.dockerignore)$/i;
// a project packed into one file by `seqmap --pack` (for folders too large for the browser's folder picker)
export const PACK_FORMAT = 'algobench-pack';
// directories that never hold the code you want to trace
export const SKIP_DIR = /^(\.git|\.gradle|\.idea|build|out|target|node_modules|bin|generated|\.kotlin|cmake-build-[\w-]+|_deps|third_party|3rdparty|\.vs|\.cache|__pycache__|\.venv|venv|\.env|env|\.tox|\.nox|\.mypy_cache|\.pytest_cache|site-packages|dist|\.eggs|\.next|\.nuxt|\.output|\.svelte-kit|\.turbo|\.parcel-cache|\.yarn|\.pnpm-store|coverage|storybook-static|bower_components|public|[\w.-]+\.egg-info|migrations)$/;
export const isTestPath = p => /(^|\/)src\/(test|androidTest|testFixtures|integrationTest)\//.test(p) || (/\.py$/.test(p) && (/(^|\/)tests?\//.test(p) || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(p)))
  || (/^tsx?$/.test(langOf(p) || '') && (/(^|\/)(__tests__|__mocks__|e2e|cypress|playwright|tests?)\//.test(p) || /\.(test|spec|stories|story|cy)\.[mc]?[jt]sx?$/.test(p)))
  || (langOf(p) === 'cpp' && (/(^|\/)(tests?|unittests?|gtest|benchmarks?)\//i.test(p) || /(^|\/)([^/]*_(unit)?tests?|tests?_[^/]*)\.\w+$/i.test(p)));

// files: [{ path, text }]; where: vendor file name -> URL or path
export async function analyze(files, where, { onProgress } = {}) {
  const langs = [...new Set(files.map(f => langOf(f.path)).filter(Boolean))];
  const parsers = await loadParsers(where, langs);
  const models = [], errors = [];
  let i = 0;
  // Python imports are matched against the project's own modules (the frontend rewrites them to full names)
  const ctx = { modules: new Set(files.filter(f => langOf(f.path) === 'python').map(f => python.moduleOf(f.path))),
    tsModules: new Set(files.filter(f => /^tsx?$/.test(langOf(f.path) || '')).map(f => ts.moduleOf(f.path))) };
  for (const f of files) {
    const l = langOf(f.path); if (!l) continue;
    const tree = parsers[l].parse(l === 'cpp' ? cpp.prepare(f.text) : f.text);
    if (tree.rootNode.hasError) errors.push(f.path);
    try { models.push(FRONTENDS[l].extract(tree, f.path, ctx)); } catch (e) { errors.push(f.path + ' (' + e.message + ')'); }
    tree.delete();
    if (onProgress && ++i % 50 === 0) onProgress(i, files.length);
  }
  // C++: method definitions (.cpp) joined to their declarations (.h), free functions onto their namespaces
  if (models.some(m => m.lang === 'cpp')) cpp.link(models.filter(m => m.lang === 'cpp'));
  // JavaScript / TypeScript: default imports and re-exports (index files) joined to where things are defined
  if (models.some(m => m.lang === 'ts' || m.lang === 'tsx')) ts.link(models.filter(m => m.lang === 'ts' || m.lang === 'tsx'));
  const graph = buildGraph(models);
  graph.stats.parseErrors = errors;
  // kept for the detailed mode, which parses one method again for its statements
  graph.parsers = parsers; graph.sources = new Map(files.map(f => [f.path, f.text]));
  return graph;
}

// -> { ok, diagram, plantuml, mermaid, paths, message, starts, ends, trace }
// endSpec empty: the whole call tree of the start method instead of the path to an end
export function sequence(graph, startSpec, endSpec, opts = {}) {
  const { maxDepth = 12, maxPaths = 200, maxCalls = 300, libraries = false, trace = null, returns = true, changes = null, changedOnly = false } = opts;
  const starts = findMethods(graph, startSpec);
  const name = s => { const q = parseSpec(s); return (q.cls ? q.cls + '.' : '') + q.method; };
  if (!starts.length) return { ok: false, message: `No method matches the start "${startSpec}".` + hint(graph, startSpec) };
  if (!endSpec || !String(endSpec).trim()) return callTree(graph, starts, name(startSpec), opts);
  const ends = findMethods(graph, endSpec);
  if (!ends.length) return { ok: false, message: `No method matches the end "${endSpec}".` + hint(graph, endSpec) };
  const r = findPaths(graph, starts, ends, { maxDepth, maxPaths });
  if (!r.paths.length) {
    const why = r.reachableIgnoringDepth ? ` The shortest path is ${r.shortest} calls; raise the max depth (now ${maxDepth}).`
      : ' The end is not reachable from the start in the static call graph (it may be called through reflection, events, HTTP or a framework callback).';
    return { ok: false, message: `No call path from ${name(startSpec)} to ${name(endSpec)}.` + why };
  }
  // several start overloads: keep the ones that actually reach the end, one diagram for the first
  const startId = r.paths[0][0].edge.from;
  const paths = r.paths.filter(p => p[0].edge.from === startId);
  const tree = buildTree(graph, paths, starts.objs && starts.objs[startId]);
  if (changes && changedOnly) pruneUnchanged(tree, changes);
  const tr = trace ? traceStatus(graph, tree, trace) : null;
  const diagram = toDiagram(graph, tree, { returns, title: `${name(startSpec)} → ${name(endSpec)}`, status: tr ? tr.status : null, changes });
  diagram.diffMode = !!changes;
  const calls = diagram.events.filter(e => e.t === 'call'), conf = calls.filter(e => e.status === 'confirmed').length;
  const traceText = tr ? tr.summary.replace(/\.(\n|$)/, `; ${conf} of ${calls.length} calls on the diagram confirmed.$1`) : null;
  return { ok: true, diagram, ...texts(graph, diagram, opts), paths, truncated: r.truncated, starts, ends, trace: traceText,
    message: `${paths.length} path${paths.length === 1 ? '' : 's'}${r.truncated ? ' (stopped at ' + maxPaths + ')' : ''}, ${diagram.participants.length} participants.` };
}

function hint(graph, spec) {
  const q = parseSpec(spec), near = [];
  for (const m of graph.methods.values()) if (!m.external && (m.name === q.method || (q.cls && m.owner.simple === q.cls))) near.push(m.display + '(' + m.params.map(p => p.t ? p.t.n : '?').join(', ') + ')');
  return near.length ? ' Did you mean: ' + [...new Set(near)].slice(0, 6).join(', ') + '?' : '';
}

function callTree(graph, starts, title, opts) {
  const { maxDepth = 12, maxCalls = 300, libraries = false, trace = null, returns = true, changes = null, changedOnly = false } = opts;
  const startId = starts[0];
  const t = buildCallTree(graph, startId, (starts.objs && starts.objs[startId]) || graph.methods.get(startId).owner.fqn, { maxDepth, maxCalls, libraries });
  if (changes && changedOnly) pruneUnchanged(t.root, changes);
  const tr = trace ? traceStatus(graph, t.root, trace) : null;
  const diagram = toDiagram(graph, t.root, { returns, title: `${title}: all calls`, status: tr ? tr.status : null, changes });
  diagram.diffMode = !!changes;
  const calls = diagram.events.filter(e => e.t === 'call'), conf = calls.filter(e => e.status === 'confirmed').length;
  const traceText = tr ? tr.summary.replace(/\.(\n|$)/, `; ${conf} of ${calls.length} calls on the diagram confirmed.$1`) : null;
  const levels = `${t.depth} level${t.depth === 1 ? '' : 's'} deep`;
  const why = t.complete ? `every call, ${levels}` : t.calls > maxCalls ? `only the first level, already more than ${maxCalls} calls` : t.overBudget ? `${levels}; one more level would pass ${maxCalls} calls, so deeper calls are left out` : `${levels} (the max depth); deeper calls are left out`;
  const other = starts.length > 1 ? ` The name also matches ${starts.length - 1} other overload${starts.length > 2 ? 's' : ''}; pick one with Class.method(Type,...).` : '';
  return { ok: true, diagram, ...texts(graph, diagram, opts), paths: [], starts, ends: [], trace: traceText,
    message: `Whole call tree: ${calls.length - 1} calls, ${why}. ${diagram.participants.length} participants${libraries ? '' : ', library calls hidden'}.${other}` };
}

// the text forms of a diagram, and the data types that flow through it (diagram.data, drawn as class boxes on the board)
function texts(graph, diagram, { colors = true, fullArgs = false, argTypes = false, dataDepth = 1, changes = null } = {}) {
  // depth 'all' (any number past 2): follow every field, with room for more boxes
  diagram.data = collectData(graph, diagram, { depth: dataDepth, changes, max: dataDepth > 2 ? 80 : 14 });
  const title = diagram.title ? 'Data in ' + diagram.title : null;
  return { plantuml: toPlantUML(diagram, { colors, fullArgs, argTypes }), mermaid: toMermaid(diagram, { fullArgs, argTypes }),
    dataPlantuml: diagram.data.length ? toDataPlantUML(diagram.data, title) : '', dataMermaid: diagram.data.length ? toDataMermaid(diagram.data) : '' };
}

// ---- review: what a diff changes, and where the flows that reach the changes start ----
// files: the analyzed [{ path, text }] (the new version); text: a unified diff
// -> { ok, changes, entries, message, files }
export function review(graph, files, text) {
  let parsed; try { parsed = parseDiff(text); } catch (e) { return { ok: false, message: 'Could not read the diff: ' + e.message }; }
  if (!parsed.length) return { ok: false, message: 'No changed files found: expected a unified diff (GitLab: Code > Plain diff, or git diff).' };
  const seenTwice = parsed.filter((f, i) => parsed.findIndex(g => g.newPath === f.newPath) !== i).length;
  const changes = diffChanges(graph, files, parsed);
  const role = fqn => roleOf(graph, fqn);
  const entries = affectedEntries(graph, changes, role);
  const nm = [...changes.methods.values()], added = nm.filter(v => v === 'added').length;
  const dataTypes = [...graph.types.values()].filter(t => roleOf(graph, t.fqn) === 'data' && (changes.types.has(t.fqn) || changes.fields.has(t.fqn) || changes.removedFields.has(t.fqn))).map(t => t.name);
  const lines = [`Diff: ${changes.files.code.length} code file${changes.files.code.length === 1 ? '' : 's'}, ${nm.length - added} method${nm.length - added === 1 ? '' : 's'} changed, ${added} new` +
    (changes.removedMethods.length ? `, ${changes.removedMethods.length} removed (${changes.removedMethods.slice(0, 4).join(', ')}${changes.removedMethods.length > 4 ? '...' : ''})` : '') + '.'];
  if (dataTypes.length) lines.push(`Data model: ${dataTypes.slice(0, 8).join(', ')}${dataTypes.length > 8 ? ` and ${dataTypes.length - 8} more` : ''}.`);
  if (changes.files.other.length) lines.push(`Other files (not analyzed): ${changes.files.other.slice(0, 6).join(', ')}${changes.files.other.length > 6 ? '...' : ''}.`);
  if (changes.files.deleted.length) lines.push(`Deleted: ${changes.files.deleted.join(', ')}.`);
  // tests are left out of the analysis on purpose: only other missing files are worth a warning
  const missing = changes.files.unmatched.filter(p => !isTestPath(p) && !/(^|\/)(tests?|__tests__|spec)\//.test(p) && !/(Test|Tests|IT|Spec|_test)\.\w+$/.test(p));
  if (missing.length) lines.push(`Not in the picked folder: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '...' : ''}.`);
  if (changes.mismatched) lines.push(`Warning: ${changes.mismatched} of ${changes.hunks} changed blocks do not match the code in the folder. Pick the folder with the merge request's source branch checked out, or the marks will land on the wrong lines.`);
  if (seenTwice) lines.push('Warning: some files appear more than once, which happens with a series of patches (GitLab "Email patches"). Use "Plain diff" instead, so line numbers refer to the final version.');
  return { ok: true, changes, entries, message: lines.join('\n') };
}
// the data model a diff touches, as class boxes / class diagrams
export function changedModel(graph, changes, { depth = 1 } = {}) {
  const data = changedData(graph, changes, { depth, changes, max: depth > 2 ? 80 : 24 });
  if (!data.length) return { ok: false, message: 'The diff does not change any entity, DTO, record or enum.' };
  const diagram = { title: 'Data model changed by the diff', participants: [], events: [], data, diffMode: true };
  return { ok: true, diagram, data, dataPlantuml: toDataPlantUML(data, diagram.title), dataMermaid: toDataMermaid(data),
    message: `${data.filter(x => x.diff).length} changed data type${data.filter(x => x.diff).length === 1 ? '' : 's'}, with ${data.filter(x => !x.diff).length} related ones.` };
}

// ---- detailed mode: one method's statements as a flowchart, with its variables ----
// -> { ok, flow, plantuml, mermaid, message }
export function detail(graph, spec, { changes = null, id = null } = {}) {
  const ms = (id ? [id] : findMethods(graph, spec)).map(x => graph.methods.get(x)).filter(m => m && !m.external && m.fn);
  if (!ms.length) return { ok: false, message: id ? 'That method has no body in the project (a library or an interface without implementation).' : `No method matches "${spec}".` + hint(graph, spec) };
  // an interface method has no body: take the implementations
  const withBody = ms.filter(m => m.fn.endLine && m.fn.endLine > m.fn.line || !m.owner.kind || m.owner.kind !== 'interface');
  let m = withBody.find(x => x.owner.kind !== 'interface') || withBody[0];
  // an interface method: its implementation (the first one; the message names which one you meant otherwise)
  if (m.owner.kind === 'interface') { const impl = [...graph.methods.values()].find(x => !x.external && x.fn && x.name === m.name && x.params.length === m.params.length && x.owner.kind !== 'interface' && graph.ancestors(x.owner.fqn).includes(m.owner.fqn)); if (impl) m = impl; }
  const path = m.file, text = path && graph.sources && graph.sources.get(path), lang = path && langOf(path);
  if (!text || !graph.parsers || !graph.parsers[lang]) return { ok: false, message: 'The source of this method is not loaded; load the project again.' };
  const tree = graph.parsers[lang].parse(lang === 'cpp' ? cpp.prepare(text) : text);
  let flow; try { flow = flowOf(tree, lang, m.fn); } finally { tree.delete(); }
  if (!flow) return { ok: false, message: `Could not find the body of ${m.display} in ${path}.` };
  flow.method = m.display + '(' + m.params.map(p => p.n).join(', ') + ')'; flow.title = m.display; flow.file = path; flow.line = m.fn.line; flow.id = m.id;
  flow.diff = changes ? changes.methods.get(m.id) || null : null;
  annotateFlow(flow, graph, m, changes);
  if (flow.diff === 'added') (function all(l) { for (const s of l) { s.diff = 'added'; for (const k of ['then', 'else', 'body', 'fin']) if (Array.isArray(s[k])) all(s[k]); for (const c of [...(s.catches || []), ...(s.cases || [])]) all(c.body); } })(flow.body);
  let n = 0; (function count(l) { for (const s of l) { s.sid = n++; for (const k of ['then', 'else', 'body', 'fin']) if (Array.isArray(s[k])) count(s[k]); for (const c of [...(s.catches || []), ...(s.cases || [])]) count(c.body); } })(flow.body);
  const other = ms.length > 1 ? ` The name matches ${ms.length} methods; this is ${m.display} in ${path}.` : '';
  // the exact code: the method's lines, indentation evened out, with the lines the diff added or changed
  const src = text.split(/\r?\n/).slice(m.fn.line - 1, m.fn.endLine || m.fn.line);
  const ind = Math.min(...src.filter(l => l.trim()).map(l => /^\s*/.exec(l.replace(/\t/g, '    '))[0].length));
  const ch = changes && changes.lines.get(path);
  const norm = l => l.replace(/\t/g, '    ').slice(ind).replace(/\s+$/, '');
  const code = { start: m.fn.line, lines: src.map(norm), changed: src.map((_, i) => !!(ch && ch.added.has(m.fn.line + i))),
    // kind per line: 'added' (new), 'changed' (rewritten), null; removed: { index in lines -> the old lines that stood before it }
    kinds: src.map((_, i) => (ch && ch.kinds && ch.kinds.get(m.fn.line + i)) || null), removed: {} };
  if (ch && ch.removed) for (const [n, ls] of ch.removed) { const i = n - m.fn.line; if (i >= 1 && i <= src.length) code.removed[i] = ls.map(l => { const x = l.replace(/\t/g, '    '); return /^\s*$/.test(x.slice(0, ind)) ? x.slice(ind) : x.trimStart(); }); }
  // before / after: the old line number of every line that stayed, and of every removed line
  code.oldNo = src.map((_, i) => code.kinds[i] ? null : ch && ch.oldOf ? ch.oldOf(m.fn.line + i) : m.fn.line + i);
  code.removedNo = {}; if (ch && ch.removedNo) for (const [n, ns] of ch.removedNo) { const i = n - m.fn.line; if (code.removed[i]) code.removedNo[i] = ns; }
  // removed code hangs on the innermost statement around the place it was taken from (or the next one), for the flowchart
  { const all = []; (function walk(l, d) { for (const s of l) { all.push({ s, d }); for (const k of ['then', 'else', 'body', 'fin']) if (Array.isArray(s[k])) walk(s[k], d + 1); for (const c of [...(s.catches || []), ...(s.cases || [])]) walk(c.body, d + 1); } })(flow.body, 0);
    for (const [i, ls] of Object.entries(code.removed)) { const n = m.fn.line + +i;
      const inside = all.filter(x => x.s.line <= n && n <= (x.s.endLine || x.s.line)).sort((a, b) => b.d - a.d)[0];
      const next = all.filter(x => x.s.line >= n).sort((a, b) => a.s.line - b.s.line)[0];
      const at = (inside || next || all[all.length - 1]); if (!at) continue;
      at.s.was = [...(at.s.was || []), ...ls.filter(l => l.trim())]; at.s.wasBefore = at.s.diff === 'changed' && inside === at; } }
  code.stats = { added: code.kinds.filter(k => k === 'added').length, changed: code.kinds.filter(k => k === 'changed').length, removed: Object.values(code.removed).reduce((a, l) => a + l.length, 0) };
  // variables of the project's own classes carry their fields, so the board can draw a mock object to fill in
  { const tstr = r => !r ? '?' : (r.n || '?') + (r.args && r.args.length ? '<' + r.args.map(a => tstr(a && a.t ? a.t : a)).join(', ') + '>' : '');
    const own = name => { const b = String(name || '').replace(/<[\s\S]*$/, '').replace(/[?\[\]\s]/g, '').split('.').pop(); return b ? [...graph.types.values()].find(t => t.name === b || t.simple === b) || null : null; };
    for (const v of [...flow.params, ...flow.locals]) { const t = own(v.t); if (!t || t.kind === 'interface') continue;
      if (t.kind === 'enum') { const cs = (t.decl.constants || t.decl.enumConstants || []).map(c => c.n || c.name || c).filter(x => typeof x === 'string'); if (cs.length) v.oneOf = cs.slice(0, 12); continue; }
      const fs = [...t.fields.values()].filter(f => !f.isStatic).slice(0, 10).map(f => ({ n: f.n, t: f.t && f.t.k === 'type' ? tstr(f.t.t) : '?' }));
      if (fs.length) v.fields = fs; } }
  const pseudo = flowPseudo(flow);
  return { ok: true, flow, code, pseudo, steps: flowSteps(flow), plantuml: flowPlantUML(flow), mermaid: flowMermaid(flow),
    message: `${m.display}: ${n} statement${n === 1 ? '' : 's'}, ${flow.params.length} parameter${flow.params.length === 1 ? '' : 's'}, ${flow.locals.length} local variable${flow.locals.length === 1 ? '' : 's'}.${other}` };
}
