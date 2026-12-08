#!/usr/bin/env node
// seqmap CLI: sequence diagram of the call path between two methods of a Java, Kotlin, Python or C++ codebase.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { analyze, sequence, review, changedModel, detail, fetchReviewDiff, fetchReviewSource, parseReviewUrl, langOf, SKIP_DIR, isTestPath, symbolList, parseTrace, TEXT_FILE, PACK_FORMAT, usages, findMethods } from './seqmap.js';

const HELP = `seqmap - sequence diagram of the call path between two methods (Java, Kotlin, Python, C++, JavaScript, TypeScript), as PlantUML or Mermaid

usage:
  seqmap --start <[file:]Class.method> --end <[file:]Class.method> [options]
  seqmap --start <[file:]Class.method> [options]      (no end: every call the method makes)
  seqmap --list [filter] [--repo <path>]
  seqmap --detail <[file:]Class.method> [--as flow|pseudo|code] [--repo <path>]   (one method in detail: flowchart, pseudocode or its code)
  seqmap --diff <file> | --diff-git <base>   [--repo <path>]   (review: what changed, and the entry points that reach it)
  seqmap --usages <Class | Class.method | Class#field> [--repo <path>] [--all]   (every place it is used, line by line;
                       --all also lists the possible ones and mentions in comments and strings)
  seqmap --pack [<path>] [--out project.json]   (a project too large for the browser's folder picker, in one file:
                       open it in Algorithm Bench with Explore > Project > Pack file)

options:
  --repo <path>        codebase root (default: current directory)
  --trace <file>       runtime trace (OpenTelemetry/OTLP JSON, Jaeger JSON or a plain span list);
                       marks calls the trace saw as confirmed and the rest as possible
  --format F           plantuml (default) or mermaid; --out x.mmd also picks mermaid
  --max-depth N        longest call chain to consider (default 12)
  --max-paths N        stop after N distinct paths (default 200)
  --max-calls N        without --end: stop adding levels past N calls (default 300)
  --libraries          without --end: also show calls into libraries (List.size, JdbcTemplate.query...)
  --no-returns         leave out return arrows
  --no-colors          PlantUML: do not colour participants by role (controller, service, repository...)
  --data               also print a class diagram of the data types that flow through the calls
  --data-depth N|all   how many levels of field references to follow from those types (default 1; all: no limit)
  --full-args          whole argument lists in call labels (default: shortened, e.g. f(a, b, …+3))
  --arg-types          put the parameter type after each argument: f(order: Order)
review:
  --diff <file>        a unified diff (GitLab merge request: Code > Plain diff; or git diff > x.diff); '-' reads stdin
  --diff-git <base>    the same, from git: changes of this branch since it left <base> (git diff <base>...HEAD)
  --mr <link>          the same, straight from a GitLab merge request or GitHub pull request link;
                       without --repo the code is read from the server too, at the merge request's latest commit;
                       private projects: --token or GITLAB_TOKEN / GITHUB_TOKEN (GitLab: read_api scope)
  --changed-only       with --start: keep only the calls that lead to a change
                       without --start: list the changes and the entry points whose flows reach them;
                       with --data, also print a class diagram of the changed data model
  --include-tests      also read src/test/...
  --out <file>         write the diagram here instead of standard output
  --stats              print what was parsed and resolved to standard error

methods:
  OrderService.finalizeOrder            by class and name
  OrderServiceImpl.java:finalizeOrder   by file (path suffix) and name
  OrderArchiveService.callGet(int,String)  pick one overload; or callGet/2 by argument count
`;

function args(argv) {
  const o = { repo: '.', format: 'plantuml', maxDepth: 12, maxPaths: 200, returns: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { if (i + 1 >= argv.length) die(`${a} needs a value`); return argv[++i]; };
    switch (a) {
      case '--start': case '-s': o.start = v(); break;
      case '--end': case '-e': o.end = v(); break;
      case '--repo': case '-r': o.repo = v(); o.repoSet = true; break;
      case '--trace': case '-t': o.trace = v(); break;
      case '--format': case '-f': o.format = v(); break;
      case '--max-depth': o.maxDepth = +v(); break;
      case '--max-paths': o.maxPaths = +v(); break;
      case '--max-calls': o.maxCalls = +v(); break;
      case '--libraries': o.libraries = true; break;
      case '--out': case '-o': o.out = v(); break;
      case '--no-returns': o.returns = false; break;
      case '--no-colors': o.colors = false; break;
      case '--data': o.data = true; break;
      case '--data-depth': { const x = v(); o.dataDepth = /^(all|max|-1)$/i.test(x) ? 99 : +x; if (!(o.dataDepth >= 0)) die('--data-depth takes a number or all'); break; }
      case '--full-args': o.fullArgs = true; break;
      case '--arg-types': o.argTypes = true; break;
      case '--diff': o.diff = v(); break;
      case '--diff-git': o.diffGit = v(); break;
      case '--mr': case '--pr': o.mr = v(); break;
      case '--token': o.token = v(); break;
      case '--changed-only': o.changedOnly = true; break;
      case '--detail': case '-d': o.detail = v(); break;
      case '--as': o.as = v(); break;
      case '--include-tests': o.tests = true; break;
      case '--stats': o.stats = true; break;
      case '--pack': o.pack = argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : '.'; break;
      case '--usages': case '-u': o.usages = v(); break;
      case '--all': o.all = true; break;
      case '--list': o.list = true; if (argv[i + 1] && !argv[i + 1].startsWith('-')) o.filter = argv[++i]; break;
      case '-h': case '--help': process.stdout.write(HELP); process.exit(0);
      default: die(`unknown option ${a} (see seqmap --help)`);
    }
  }
  return o;
}
function die(msg) { process.stderr.write('seqmap: ' + msg + '\n'); process.exit(2); }

function collect(root, tests) {
  const out = [];
  (function walk(d) {
    let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(p); }
      else if (langOf(p)) { const rel = path.relative(root, p).split(path.sep).join('/'); if (tests || !isTestPath(rel)) out.push({ path: rel, text: fs.readFileSync(p, 'utf8') }); }
    }
  })(root);
  return out;
}

const o = args(process.argv.slice(2));
if (o.pack != null) pack(path.resolve(o.pack));
// --pack: the code files (what the bench analyzes) and the other text files that hold review markers, as one JSON file
function pack(root) {
  if (!fs.existsSync(root)) die(`no such directory: ${root}`);
  const files = [], extra = []; let seen = 0, bytes = 0;
  (function walk(d) {
    let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(p); continue; }
      if (!e.isFile()) continue;
      seen++;
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (langOf(rel) && (o.tests || !isTestPath(rel))) { const st = fs.statSync(p); if (st.size > 2e6) continue; const text = fs.readFileSync(p, 'utf8'); bytes += text.length; files.push({ path: rel, text }); }
      else if (TEXT_FILE.test(rel)) { const st = fs.statSync(p); if (st.size > 4e5) continue; const text = fs.readFileSync(p, 'utf8'); if (/claude/i.test(text)) { bytes += text.length; extra.push({ path: rel, text }); } }
    }
  })(root);
  if (!files.length) die(`no .java, .kt, .py, C++, .js or .ts files under ${root}`);
  const json = JSON.stringify({ format: PACK_FORMAT, version: 1, root: path.basename(root), created: new Date().toISOString(), files, extra });
  if (o.out) fs.writeFileSync(o.out, json); else process.stdout.write(json);
  process.stderr.write(`packed ${files.length} code files${extra.length ? ` and ${extra.length} other files with review markers` : ''} (${(bytes / 1e6).toFixed(1)} MB) of ${seen} files under ${root}${o.out ? ` into ${o.out}` : ''}\n` +
    `open it in Algorithm Bench: Explore > Project > Pack file\n`);
  process.exit(0);
}
if (!o.list && !o.start && !o.diff && !o.diffGit && !o.mr && !o.detail && !o.usages) { process.stderr.write(HELP); process.exit(2); }
if (o.out && /\.(mmd|mermaid)$/i.test(o.out) && !process.argv.includes('--format') && !process.argv.includes('-f')) o.format = 'mermaid';
if (!['plantuml', 'mermaid'].includes(o.format)) die(`unknown format "${o.format}" (use plantuml or mermaid)`);
const root = path.resolve(o.repo);
let files, mrPre = null;
const mrToken = () => { const r0 = parseReviewUrl(o.mr); if (!r0) die('--mr: not a merge request or pull request link'); return o.token || (r0.kind === 'github' ? process.env.GITHUB_TOKEN : process.env.GITLAB_TOKEN) || ''; };
if (o.mr && !o.repoSet) {
  // no --repo: the code comes from the server, at the merge request's latest commit
  try { mrPre = await fetchReviewDiff(o.mr, { token: mrToken() });
    const src = await fetchReviewSource(o.mr, { token: mrToken(), sha: mrPre.headSha, want: p => !!langOf(p) && !p.split('/').slice(0, -1).some(d => SKIP_DIR.test(d)) && (o.tests || !isTestPath(p)), onProgress: t => process.stderr.write(t + '\n') });
    files = src.files; process.stderr.write(`code of ${mrPre.sourceBranch} at ${mrPre.headSha.slice(0, 8)}, read from the server (${files.length} files)\n`);
  } catch (e) { die(e.message); }
  if (!files.length) die('no .java, .kt, .py or C++ files in the merge request\'s project');
} else {
  if (!fs.existsSync(root)) die(`no such directory: ${root}`);
  files = collect(root, o.tests);
  if (!files.length) die(`no .java, .kt, .py or C++ files under ${root}`);
}
const vendor = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vendor');
const graph = await analyze(files, name => path.join(vendor, name));
if (o.usages) {
  // a type (simple name or full name), a field (Type#field), or a method (Type.method, file:method)
  const q = o.usages, keys = [];
  if (q.includes('#')) { const [tn, f] = q.split('#'); for (const t of graph.types.values()) if ((t.fqn === tn || t.name === tn || t.simple === tn) && t.fields.has(f)) keys.push('fd:' + t.fqn + '#' + f); }
  else { for (const t of graph.types.values()) if (t.file && (t.fqn === q || t.name === q || t.simple === q)) keys.push('t:' + t.fqn);
    if (!keys.length) for (const id of findMethods(graph, q)) keys.push('m:' + id); }
  if (!keys.length) die(`nothing called ${q} in the project`);
  const out = [];
  for (const key of keys) {
    const r = usages(graph, key); if (!r) continue;
    const hits = r.hits.filter(h => o.all || h.sure === 'yes');
    out.push(`${r.target.display}: ${hits.length} ${o.all ? 'places' : 'sure places'}${o.all ? '' : ` (${r.hits.filter(h => h.sure === 'maybe').length} possible, ${r.hits.filter(h => h.sure === 'mention').length} mentions: --all)`}${r.other ? `; ${r.other} other things share the name` : ''}`);
    for (const h of hits) out.push(`  ${h.path}:${h.line}  ${h.kind}${h.sure !== 'yes' ? ' (' + h.sure + ')' : ''}${h.where ? '  in ' + h.where.name : ''}${h.note ? '  [' + h.note + ']' : ''}\n      ${h.text.trim().slice(0, 140)}`);
  }
  const text = out.join('\n') + '\n';
  if (o.out) fs.writeFileSync(o.out, text); else process.stdout.write(text);
  process.exit(0);
}

if (o.stats || o.list) {
  const s = graph.stats;
  process.stderr.write(`parsed ${s.files} files (${graph.lang.join(', ')}): ${s.types} types, ${s.methods} methods, ${s.calls} calls ` +
    `(${s.resolved} in the codebase, ${s.external} to libraries, ${s.unresolved} unresolved)\n`);
  if (s.parseErrors.length) process.stderr.write(`files with syntax the parser did not fully understand: ${s.parseErrors.join(', ')}\n`);
}
if (o.list) {
  const f = (o.filter || '').toLowerCase();
  for (const m of symbolList(graph)) if (!f || (m.label + ' ' + m.file).toLowerCase().includes(f)) process.stdout.write(`${m.label}(${m.sig.replace(/^[^(]*\(/, '')}  ${m.file}:${m.line}\n`);
  process.exit(0);
}

let changes = null;
if (o.diff || o.diffGit || o.mr) {
  let text;
  if (o.mr) {
    try { const mr = mrPre || await fetchReviewDiff(o.mr, { token: mrToken() }); text = mr.text;
      process.stderr.write(`${mr.label}: ${mr.sourceBranch} -> ${mr.targetBranch}${mr.headSha ? ` (${mr.headSha.slice(0, 8)})` : ''}${mrPre ? '' : `; the repo should be on ${mr.sourceBranch}`}.\n` + (mr.skipped.length ? `GitLab sent no diff for (too large): ${mr.skipped.join(', ')}\n` : ''));
    } catch (e) { die(e.message); }
  }
  else try {
    if (o.diffGit) text = execFileSync('git', ['-C', root, 'diff', '--no-color', '--no-ext-diff', `${o.diffGit}...HEAD`], { encoding: 'utf8', maxBuffer: 1 << 28 });
    else text = fs.readFileSync(o.diff === '-' ? 0 : o.diff, 'utf8');
  } catch (e) { die(`could not get the diff: ${e.message.split('\n')[0]}`); }
  const rv = review(graph, files, text);
  if (!rv.ok) die(rv.message);
  changes = rv.changes;
  process.stderr.write(rv.message + '\n');
  if (!o.start && !o.detail) {
    const out = [];
    const list = (title, m, v) => { const xs = [...m].filter(([, x]) => x === v).map(([id]) => graph.methods.get(id).display + '(' + graph.methods.get(id).sig.replace(/^[^(]*\(/, '')); if (xs.length) out.push(title, ...xs.map(x => '  ' + x), ''); };
    list('changed methods:', changes.methods, 'changed'); list('new methods:', changes.methods, 'added');
    if (rv.entries.length) { out.push('entry points whose flows reach a change (draw one with --start <name> --changed-only):');
      for (const e of rv.entries) out.push(`  ${e.display}(${e.sig.replace(/^[^(]*\(/, '')}   [${e.role}] reaches ${e.reaches} change${e.reaches === 1 ? '' : 's'}${e.changed ? `, itself ${e.changed === 'added' ? 'new' : 'changed'}` : ''}`); out.push(''); }
    if (o.data) { const cm = changedModel(graph, changes, { depth: o.dataDepth ?? 1 }); if (cm.ok) out.push(o.format === 'mermaid' ? cm.dataMermaid : cm.dataPlantuml); else process.stderr.write(cm.message + '\n'); }
    process.stdout.write(out.join('\n') + (out.length ? '\n' : ''));
    process.exit(0);
  }
}
if (o.detail) {
  const r = detail(graph, o.detail, { changes });
  if (!r.ok) die(r.message);
  if (o.as && !['flow', 'pseudo', 'code'].includes(o.as)) die(`unknown --as "${o.as}" (use flow, pseudo or code)`);
  const C = r.code, M = { added: '+', changed: '~' };
  const codeText = () => { const out = []; C.lines.forEach((l, i) => { for (const x of C.removed[i] || []) out.push(`    - ${x}`); out.push(`${String(C.start + i).padStart(4)}${C.kinds[i] ? ' ' + M[C.kinds[i]] : '  '} ${l}`); });
    if (C.removed[C.lines.length]) for (const x of C.removed[C.lines.length]) out.push(`    - ${x}`); return out.join('\n') + '\n'; };
  const text = o.as === 'pseudo' ? r.pseudo : o.as === 'code' ? codeText() : o.format === 'mermaid' ? r.mermaid : r.plantuml;
  if (o.out) fs.writeFileSync(o.out, text); else process.stdout.write(text);
  process.stderr.write(r.message + '\n');
  process.exit(0);
}
let trace = null;
if (o.trace) { try { trace = parseTrace(JSON.parse(fs.readFileSync(o.trace, 'utf8'))); } catch (e) { die(`could not read the trace ${o.trace}: ${e.message}`); } }
const r = sequence(graph, o.start, o.end, { maxDepth: o.maxDepth, maxPaths: o.maxPaths, maxCalls: o.maxCalls || 300, libraries: !!o.libraries, trace, returns: o.returns, colors: o.colors !== false, changes, changedOnly: !!o.changedOnly, dataDepth: o.dataDepth ?? 1, fullArgs: !!o.fullArgs, argTypes: !!o.argTypes });
if (!r.ok) die(r.message);
const extra = o.data ? (o.format === 'mermaid' ? r.dataMermaid : r.dataPlantuml) : '';
const text = (o.format === 'mermaid' ? r.mermaid : r.plantuml) + (extra ? '\n' + extra : '');
if (o.data && !extra) process.stderr.write('no data types from this codebase flow through these calls\n');
if (o.out) { fs.writeFileSync(o.out, text); process.stderr.write(`wrote ${o.out}: ${r.message}\n`); }
else { process.stdout.write(text); process.stderr.write(r.message + '\n'); }
if (r.trace) process.stderr.write(r.trace + '\n');
