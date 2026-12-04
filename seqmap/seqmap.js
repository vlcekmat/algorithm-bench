// seqmap: call path between two methods -> sequence diagram. Shared by the CLI (cli.js) and the bench.
//
//   language frontends (lang/*.js)   source text -> file models (syntax only)
//   resolve.js                       file models -> call graph (JVM semantics: Java + Kotlin)
//   core.js                          call graph -> paths -> call tree -> diagram model -> PlantUML
//   trace.js                         optional runtime trace -> confirmed / unconfirmed edges
import { loadParsers, langOf } from './parsers.js';
import * as java from './lang/java.js';
import * as kotlin from './lang/kotlin.js';
import { buildGraph } from './resolve.js';
import { findMethods, findPaths, buildTree, buildCallTree, toDiagram, toPlantUML, toMermaid, parseSpec, symbolList, collectData, toDataPlantUML, toDataMermaid, ROLES, ROLE_STYLE } from './core.js';
import { parseTrace, traceStatus } from './trace.js';

const FRONTENDS = { java, kotlin };
// what the page can rely on; bump when the page starts using something new (2: an empty end draws the whole call tree)
export const API = 3;   // 3: participant roles, data types (diagram.data)
export { langOf, findMethods, symbolList, toPlantUML, toMermaid, parseTrace, ROLES, ROLE_STYLE };

// directories that never hold the code you want to trace
export const SKIP_DIR = /^(\.git|\.gradle|\.idea|build|out|target|node_modules|bin|generated|\.kotlin)$/;
export const isTestPath = p => /(^|\/)src\/(test|androidTest|testFixtures|integrationTest)\//.test(p);

// files: [{ path, text }]; where: vendor file name -> URL or path
export async function analyze(files, where, { onProgress } = {}) {
  const langs = [...new Set(files.map(f => langOf(f.path)).filter(Boolean))];
  const parsers = await loadParsers(where, langs);
  const models = [], errors = [];
  let i = 0;
  for (const f of files) {
    const l = langOf(f.path); if (!l) continue;
    const tree = parsers[l].parse(f.text);
    if (tree.rootNode.hasError) errors.push(f.path);
    try { models.push(FRONTENDS[l].extract(tree, f.path)); } catch (e) { errors.push(f.path + ' (' + e.message + ')'); }
    tree.delete();
    if (onProgress && ++i % 50 === 0) onProgress(i, files.length);
  }
  const graph = buildGraph(models);
  graph.stats.parseErrors = errors;
  return graph;
}

// -> { ok, diagram, plantuml, mermaid, paths, message, starts, ends, trace }
// endSpec empty: the whole call tree of the start method instead of the path to an end
export function sequence(graph, startSpec, endSpec, { maxDepth = 12, maxPaths = 200, maxCalls = 300, libraries = false, trace = null, returns = true, colors = true } = {}) {
  const starts = findMethods(graph, startSpec);
  const name = s => { const q = parseSpec(s); return (q.cls ? q.cls + '.' : '') + q.method; };
  if (!starts.length) return { ok: false, message: `No method matches the start "${startSpec}".` + hint(graph, startSpec) };
  if (!endSpec || !String(endSpec).trim()) return callTree(graph, starts, name(startSpec), { maxDepth, maxCalls, libraries, trace, returns, colors });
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
  const tr = trace ? traceStatus(graph, tree, trace) : null;
  const diagram = toDiagram(graph, tree, { returns, title: `${name(startSpec)} → ${name(endSpec)}`, status: tr ? tr.status : null });
  const calls = diagram.events.filter(e => e.t === 'call'), conf = calls.filter(e => e.status === 'confirmed').length;
  const traceText = tr ? tr.summary.replace(/\.(\n|$)/, `; ${conf} of ${calls.length} calls on the diagram confirmed.$1`) : null;
  return { ok: true, diagram, ...texts(graph, diagram, colors), paths, truncated: r.truncated, starts, ends, trace: traceText,
    message: `${paths.length} path${paths.length === 1 ? '' : 's'}${r.truncated ? ' (stopped at ' + maxPaths + ')' : ''}, ${diagram.participants.length} participants.` };
}

function hint(graph, spec) {
  const q = parseSpec(spec), near = [];
  for (const m of graph.methods.values()) if (!m.external && (m.name === q.method || (q.cls && m.owner.simple === q.cls))) near.push(m.display + '(' + m.params.map(p => p.t ? p.t.n : '?').join(', ') + ')');
  return near.length ? ' Did you mean: ' + [...new Set(near)].slice(0, 6).join(', ') + '?' : '';
}

function callTree(graph, starts, title, { maxDepth, maxCalls, libraries, trace, returns, colors }) {
  const startId = starts[0];
  const t = buildCallTree(graph, startId, (starts.objs && starts.objs[startId]) || graph.methods.get(startId).owner.fqn, { maxDepth, maxCalls, libraries });
  const tr = trace ? traceStatus(graph, t.root, trace) : null;
  const diagram = toDiagram(graph, t.root, { returns, title: `${title}: all calls`, status: tr ? tr.status : null });
  const calls = diagram.events.filter(e => e.t === 'call'), conf = calls.filter(e => e.status === 'confirmed').length;
  const traceText = tr ? tr.summary.replace(/\.(\n|$)/, `; ${conf} of ${calls.length} calls on the diagram confirmed.$1`) : null;
  const levels = `${t.depth} level${t.depth === 1 ? '' : 's'} deep`;
  const why = t.complete ? `every call, ${levels}` : t.calls > maxCalls ? `only the first level, already more than ${maxCalls} calls` : t.overBudget ? `${levels}; one more level would pass ${maxCalls} calls, so deeper calls are left out` : `${levels} (the max depth); deeper calls are left out`;
  const other = starts.length > 1 ? ` The name also matches ${starts.length - 1} other overload${starts.length > 2 ? 's' : ''}; pick one with Class.method(Type,...).` : '';
  return { ok: true, diagram, ...texts(graph, diagram, colors), paths: [], starts, ends: [], trace: traceText,
    message: `Whole call tree: ${calls.length - 1} calls, ${why}. ${diagram.participants.length} participants${libraries ? '' : ', library calls hidden'}.${other}` };
}

// the text forms of a diagram, and the data types that flow through it (diagram.data, drawn as class boxes on the board)
function texts(graph, diagram, colors) {
  diagram.data = collectData(graph, diagram);
  const title = diagram.title ? 'Data in ' + diagram.title : null;
  return { plantuml: toPlantUML(diagram, { colors }), mermaid: toMermaid(diagram),
    dataPlantuml: diagram.data.length ? toDataPlantUML(diagram.data, title) : '', dataMermaid: diagram.data.length ? toDataMermaid(diagram.data) : '' };
}
