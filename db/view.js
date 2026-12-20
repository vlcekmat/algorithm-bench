// The Database workspace: SQL, query cost, MongoDB, Cypher, XPath / XQuery and normalization.
// mount(view, side, state, app) draws it; state is S.db (saved by the app), app = {save, toast}.
import { Database, opLabel, exprStr, statsText, SqlError } from './sql.js';
import { parseStats, estimate, F, fmt, timeOf, STATS_HELP } from './cost.js';
import { Mongo, parseData, show as mshow } from './mongo.js';
import { Graph, show as cshow, touched, isNode as cIsNode, isRel as cIsRel } from './cypher.js';
import { parseXML, XQuery, itemText, serialize, isNode as xIsNode, strVal } from './xquery.js';
import * as N from './norm.js';
import * as EX from './examples.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const TABS = [['sql', 'SQL'], ['cost', 'Query cost'], ['mongo', 'MongoDB'], ['cypher', 'Neo4j · Cypher'], ['xml', 'XPath · XQuery'], ['norm', 'Normalization']];
const DEFAULTS = { sql: EX.SQL_DEFAULT, cost: EX.COST_DEFAULT, mongo: EX.MONGO_DEFAULT, cypher: EX.CYPHER_DEFAULT, xml: EX.XML_DEFAULT, norm: EX.NORM_DEFAULT };
// the editors of each tab: [field, title, hint]
const EDITORS = {
  sql: [['setup', 'Tables and data', 'runs first, every time'], ['query', 'Query', 'one or more statements']],
  cost: [['stats', 'Statistics', 'sizes, distinct values, indexes'], ['query', 'Query', 'a SELECT to estimate']],
  mongo: [['data', 'Collections', '{ name: [ documents ] }'], ['query', 'Shell', 'db.collection.find(...) and friends']],
  cypher: [['setup', 'Graph', 'CREATE statements, run first'], ['query', 'Query', 'Cypher; separate statements with ;']],
  xml: [['doc', 'XML document', ''], ['query', 'XPath or XQuery', '']],
  norm: [['text', 'Relation and dependencies', 'R(A, B, C) then A B -> C per line']],
};
// syntax colours (hl.js) for each editor, and for code shown in the results
const LANG = { sql: { setup: 'sql', query: 'sql' }, cost: { stats: 'stats', query: 'sql' }, mongo: { data: 'mongo', query: 'mongo' },
  cypher: { setup: 'cypher', query: 'cypher' }, xml: { doc: 'xml', query: 'xquery' }, norm: { text: 'fd' } };
const hl = (s, lang) => self.HL && lang && s.length < 200000 ? self.HL.html(s, lang) : esc(s);   // a big imported script: no colours, it stays fast
// tabs whose data can be kept between runs: the field that builds it; what a file you import may be
const SETUP = { sql: 'setup', mongo: 'data', cypher: 'setup' };
const ACCEPT = { sql: '.sql,.txt', cost: '.txt,.sql', mongo: '.json,.js,.txt', cypher: '.cypher,.cql,.txt', xml: '.xml,.xq,.xquery,.xpath,.txt', norm: '.txt' };
const BIG = 1500000;   // larger than this, an imported script stays in memory only (the browser's storage would overflow)
const OUTS = { sql: [['result', 'Result'], ['steps', 'Steps'], ['plan', 'Plan'], ['tables', 'Tables']], cost: [['plan', 'Plan'], ['order', 'Join order'], ['stats', 'Statistics'], ['formulas', 'Formulas']],
  mongo: [['result', 'Result']], cypher: [['result', 'Result'], ['steps', 'Steps'], ['graph', 'Whole graph']], xml: [['result', 'Result'], ['steps', 'Steps'], ['tree', 'Document']], norm: [['result', 'Analysis']] };
const INTRO = {
  sql: 'A real little SQL database: tables with keys and constraints, joins, grouping, subqueries, WITH RECURSIVE. <b>Steps</b> replays the query one operator at a time; <b>Plan</b> shows it as relational algebra.',
  cost: 'Estimates what a query costs on disk with the textbook model (Silberschatz): block transfers and seeks for every operator, every join algorithm compared, and the cheapest join order.',
  mongo: 'Documents in collections, queried with the mongo shell: find, update, aggregate pipelines (step through each stage) and explain() with and without indexes.',
  cypher: 'A property graph with Cypher, the Neo4j query language. Matches light up in the graph; <b>Steps</b> shows each clause with its rows and db hits.',
  xml: 'XPath 2.0 and XQuery (FLWOR, constructors, group by). Every step of a path shows which nodes it selects, highlighted in the document.',
  norm: 'Functional dependencies: closures, candidate keys, minimal cover, normal forms, BCNF and 3NF decompositions, lossless join and dependency preservation. Every algorithm shows its working.',
};

export function mount(view, side, state, app) {
  for (const [k, d] of Object.entries(DEFAULTS)) state[k] = Object.assign({}, d, state[k] || {});
  if (!TABS.some(t => t[0] === state.tab)) state.tab = 'sql';
  state.out = state.out || {};
  const R = {};            // last results per tab
  const K = {};            // keep mode: the database built once per tab, { eng, src, setupErr }
  const sel = { sqlQ: -1, sqlStep: 0, cyStep: -1, cyRow: -1, xmlStep: -1, mongoStage: {}, costNode: null, costAlt: false, open: new Set() };
  const tab = () => state.tab;
  const out = () => { const o = state.out[tab()]; return OUTS[tab()].some(x => x[0] === o) ? o : OUTS[tab()][0][0]; };

  view.innerHTML = `<div class="db-top" role="tablist" aria-label="Database tools">${TABS.map(([k, l]) => `<button role="tab" data-tab="${k}">${l}</button>`).join('')}</div>
    <div class="db-body"><div class="db-edit"></div><div class="db-out"><div class="db-otabs" role="tablist"></div><div class="db-res" tabindex="-1"></div></div></div>`;
  const edit = view.querySelector('.db-edit'), otabs = view.querySelector('.db-otabs'), res = view.querySelector('.db-res');

  /* ---------- layout ---------- */
  function render() {
    view.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === tab())));
    const eds = EDITORS[tab()];
    edit.innerHTML = eds.map(([f, t, h]) => `<div class="db-ed${eds.length === 1 ? ' solo' : ''}" data-f="${f}"><div class="db-edh"><b title="${esc(h)}">${t}</b>${f === SETUP[tab()] ? '<span class="db-sp"></span>' : `<small>${esc(h)}</small>`}${edhExtra(f)}${f === eds[eds.length - 1][0] ? '<button class="btn primary db-run" data-act="run" title="Run (⌘/Ctrl + Enter)">Run <kbd>⌘↵</kbd></button>' : ''}${f === 'stats' ? '<button class="btn" data-act="measure" title="Take sizes and distinct values from the SQL tab\'s tables">From SQL data</button>' : ''}</div>
      <div class="db-code"><pre class="db-hl" aria-hidden="true"></pre><textarea class="db-ta" data-f="${f}" spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off" aria-label="${t}"></textarea></div></div>`).join('');
    edit.querySelectorAll('textarea').forEach(ta => { ta.value = state[tab()][ta.dataset.f] ?? ''; paint(ta); });
    otabs.innerHTML = OUTS[tab()].length > 1 ? OUTS[tab()].map(([k, l]) => `<button role="tab" data-out="${k}" aria-selected="${k === out()}">${l}</button>`).join('') : '';
    otabs.hidden = OUTS[tab()].length < 2;
    renderSide();
    if (!R[tab()] && !state[tab()].keep) runTab(); else renderOut();
  }
  function renderSide() {
    const t = tab();
    const exs = { sql: EX.SQL_EXAMPLES, cost: EX.COST_EXAMPLES, mongo: EX.MONGO_EXAMPLES, cypher: EX.CYPHER_EXAMPLES, xml: EX.XML_EXAMPLES, norm: EX.NORM_EXAMPLES }[t];
    const cheat = { sql: EX.SQL_CHEAT, mongo: EX.MONGO_CHEAT, cypher: EX.CYPHER_CHEAT, xml: EX.XML_CHEAT, norm: EX.NORM_CHEAT }[t];
    side.innerHTML = `<div class="card"><h3>${TABS.find(x => x[0] === t)[1]}</h3><p class="small muted db-intro">${INTRO[t]}</p></div>
      <div class="card"><h3>Examples <button class="btn db-mini" data-act="reset" title="Put back the example data">Reset data</button></h3><div class="db-exs">${exs.map((e, i) => `<button type="button" class="db-ex" data-ex="${i}"><b>${esc(e.name)}</b><small>${esc(e.d)}</small></button>`).join('')}</div></div>
      ${cheat ? `<div class="card"><h3>Cheat sheet <small class="muted">click to insert</small></h3><div class="db-cheat">${cheat.map(([a, b]) => `<button type="button" data-ins="${esc(t === 'xml' || t === 'norm' ? a : b)}"><code>${hl(a, LANG[t].query || LANG[t].text)}</code>${t === 'xml' || t === 'norm' ? `<small>${esc(b)}</small>` : ''}</button>`).join('')}</div></div>` : ''}
      ${t === 'cost' ? `<div class="card"><h3>Statistics format</h3><pre class="db-pre small">${esc(STATS_HELP)}</pre></div>` : ''}
      <div class="card"><h3>Calculator</h3><p class="small muted" style="margin:0">Press <kbd>Alt</kbd>+<kbd>N</kbd> anywhere (or Calc at the top) for a calculator with <code>log(x, b)</code>, <code>blocks(n, l, B)</code>, <code>bnlj(br, bs, M)</code> and more.</p></div>`;
  }
  // the coloured copy under the (transparent) textarea; it follows the textarea's scroll
  // the editor header's own buttons: import a file; for the data, keep it between runs or run it before every query
  function edhExtra(f) { const t = tab(), keep = !!state[t].keep, isSetup = f === SETUP[t], k = K[t];
    const stale = keep && isSetup && k && k.src !== state[t][f];
    return `<button class="btn db-rb" data-clear="${f}" aria-label="Clear this editor" title="Clear this editor (⌘/Ctrl + Z right after brings it back)">✕</button><label class="btn db-imp" title="Put a file's text in this editor (${ACCEPT[t]})">Import<input type="file" data-import="${f}" accept="${ACCEPT[t]}" hidden></label>`
      + (isSetup ? `<label class="db-keep" title="${keep ? 'Kept: the data is built once and every Run works on it, so INSERTs and updates stay. Rebuild starts it over. (A page reload starts it over too.)' : 'Every Run builds the data again from this script, then runs the query'}"><input type="checkbox" data-act="keep"${keep ? '' : ' checked'}> Rerun every time</label>`
        + (keep && k ? `<button class="btn db-rb${stale ? ' primary' : ''}" data-act="rebuild" aria-label="Rebuild the data" title="${stale ? 'Rebuild: this script changed since the data was built' : 'Rebuild: throw away what your queries changed and build the data again'}">↻</button>` : '') : ''); }
  function paint(ta) { const pre = ta.previousElementSibling; if (!pre) return; pre.innerHTML = hl(ta.value, LANG[tab()][ta.dataset.f]) + '\n '; pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; }
  edit.addEventListener('scroll', e => { const ta = e.target; if (ta.classList?.contains('db-ta')) { const pre = ta.previousElementSibling; pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; } }, true);
  function setOut(o) { state.out[tab()] = o; app.save(); otabs.querySelectorAll('[data-out]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.out === o))); renderOut(); }

  /* ---------- running ---------- */
  // the data to run on: built now (every run), or the one kept from before (built the first time)
  function kept(t, build) { if (!state[t].keep) { delete K[t]; return build(); }
    if (!K[t]) { K[t] = { ...build(), src: state[t][SETUP[t]] }; app.toast('Data built; it is kept between runs now'); }
    return K[t]; }
  function rebuild() { const t = tab(); syncFields(); delete K[t]; runTab(); render(); }
  function runTab() {
    const t = tab(), s = state[t];
    try {
      if (t === 'sql') {
        const k = kept(t, () => { const db = new Database(); return { eng: db, setupErr: db.run(s.setup).filter(r => r.kind === 'error') }; });
        const db = k.eng; const results = db.run(s.query);
        R.sql = { db, setupErr: k.setupErr, results };
        const qs = results.map((r, i) => r.kind === 'rows' ? i : -1).filter(i => i >= 0); sel.sqlQ = qs.length ? qs[qs.length - 1] : -1; sel.sqlStep = R.sql.results[sel.sqlQ]?.steps.length - 1 || 0;
      } else if (t === 'cost') {
        const S = parseStats(s.stats); let r = null, err = null;
        try { r = estimate(s.query, S, { materialize: !!s.materialize }); } catch (e) { err = e.message; }
        R.cost = { S, r, err }; sel.costNode = null; sel.costAlt = false;
      } else if (t === 'mongo') {
        const k = kept(t, () => { try { return { eng: new Mongo(parseData(s.data)), err: null }; } catch (e) { return { eng: null, err: e.message }; } });
        const m = k.eng, err = k.err;
        R.mongo = { m, err, outs: m ? m.run(s.query) : [] }; sel.mongoStage = {};
      } else if (t === 'cypher') {
        const k = kept(t, () => { const g = new Graph(); return { eng: g, setupErr: g.run(s.setup).filter(r => r.kind === 'error') }; });
        const g = k.eng; const results = g.run(s.query);
        R.cypher = { g, setupErr: k.setupErr, results }; sel.cyStep = -1; sel.cyRow = -1;
      } else if (t === 'xml') {
        let doc = null, err = null, r = null; try { doc = parseXML(s.doc); } catch (e) { err = 'XML: ' + e.message; }
        if (doc && s.query.trim()) { try { r = new XQuery(doc).run(s.query); } catch (e) { err = e.message; } }
        R.xml = { doc, err, r }; sel.xmlStep = -1;
      } else if (t === 'norm') {
        let r = null, err = null; try { r = N.analyze(s.text); } catch (e) { err = e.message; } R.norm = { r, err };
      }
    } catch (e) { console.error(e); R[t] = { crash: e.message }; }
    if (state[t].keep) refreshHead();
    renderOut();
  }
  function renderOut() {
    const t = tab(), r = R[t];
    if (!r) { res.innerHTML = state[t].keep ? '<p class="db-note">Press <b>Run</b> (⌘/Ctrl + Enter): the data is built once, then kept.</p>' : ''; return; }
    if (r.crash) { res.innerHTML = `<div class="db-err">Something went wrong inside the tool: ${esc(r.crash)}</div>`; return; }
    const o = out();
    try {
      res.innerHTML = ({ sql: sqlOut, cost: costOut, mongo: mongoOut, cypher: cypherOut, xml: xmlOut, norm: normOut })[t](r, o);
      if (t === 'cypher') drawGraphs();
    } catch (e) { console.error(e); res.innerHTML = `<div class="db-err">Couldn't show this result: ${esc(e.message)}</div>`; }   // never leave old results on screen
  }

  /* ---------- shared bits ---------- */
  const cell = v => v === null || v === undefined ? '<i class="db-null">NULL</i>' : typeof v === 'number' ? `<span class="db-num">${esc(Number.isInteger(v) ? v : Math.round(v * 1e6) / 1e6)}</span>` : typeof v === 'boolean' ? `<span class="db-num">${v}</span>` : esc(v);
  function table(cols, rows, o = {}) {
    const max = o.max || 300; const shown = rows.slice(0, max);
    return `<div class="db-tw"><table class="db-t${o.cls ? ' ' + o.cls : ''}"><thead><tr>${o.num ? '<th class="db-rn">#</th>' : ''}${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${shown.map((r, i) => `<tr${o.rowAttr ? o.rowAttr(i) : ''}>${o.num ? `<td class="db-rn">${i + 1}</td>` : ''}${r.map(v => `<td>${(o.cell || cell)(v)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length + (o.num ? 1 : 0)}" class="db-empty">no rows</td></tr>`}</tbody></table></div>${rows.length > max ? `<p class="db-note">… and ${rows.length - max} more rows</p>` : ''}`;
  }
  const relTable = (rel, o) => table(rel.cols.filter(c => !c.hidden).map(c => c.t && o?.qual ? `${c.t}.${c.n}` : c.n), rel.rows.map(r => r.filter((_, i) => !rel.cols[i].hidden)), o);
  const firstLine = s => { const l = String(s || '').split('\n').map(x => x.trim()).filter(x => x && !x.startsWith('--') && !x.startsWith('//')); return l[0] ? (l[0].length > 90 ? l[0].slice(0, 90) + '…' : l[0]) + (l.length > 1 ? ' …' : '') : ''; };
  const errBox = m => `<div class="db-err">${esc(m)}</div>`;

  /* ---------- SQL ---------- */
  function sqlOut(r, o) {
    let h = r.setupErr.length ? `<div class="db-err"><b>The tables did not load:</b> ${esc(r.setupErr[0].msg)}<br><small>${esc(firstLine(r.setupErr[0].text))}</small></div>` : '';
    const q = r.results[sel.sqlQ];
    if (o === 'result') {
      h += r.results.map((x, i) => `<section class="db-block${i === sel.sqlQ ? ' on' : ''}"><div class="db-bh"><code>${hl(firstLine(x.text), 'sql')}</code>${x.kind === 'rows' && !x.explain ? `<small>${x.rel.rows.length} row${x.rel.rows.length === 1 ? '' : 's'} · ${x.ms < 1 ? '<1' : Math.round(x.ms)} ms</small><span class="db-bb"><button class="btn db-mini" data-sq="${i}" data-go="steps">Steps</button><button class="btn db-mini" data-sq="${i}" data-go="plan">Plan</button><button class="btn db-mini" data-sq="${i}" data-act="tocost" title="Estimate its disk cost in the Query cost tab">Cost</button></span>` : ''}</div>
        ${x.kind === 'error' ? errBox(x.msg) : x.kind === 'ok' ? (x.msg.includes('\n') ? `<pre class="db-ok">${esc(x.msg)}</pre>` : `<div class="db-ok">${esc(x.msg)}</div>`) + (x.rel ? relTable(x.rel) : '') : x.explain ? planTree(x.plan) : relTable(x.rel)}</section>`).join('');
      if (!r.results.length) h += '<p class="db-note">Write a query and press Run.</p>';
      return h;
    }
    if (o === 'tables') return h + schemaSvg(r.db) + [...r.db.tables.values()].map(t => `<section class="db-block"><div class="db-bh"><b>${esc(t.name)}</b><small>${t.rows.length} rows · ${t.cols.map(c => `${c.name}${c.type ? ' ' + c.type : ''}${c.pk ? ' 🔑' : ''}`).join(', ')}</small></div>${table(t.cols.map(c => c.name), t.rows)}</section>`).join('')
      + (r.db.indexes.length ? `<p class="db-note">Indexes: ${r.db.indexes.map(i => `${esc(i.name)} on ${esc(i.table)}(${esc(i.cols.join(', '))})`).join('; ')}</p>` : '') + (r.db.views.size ? `<p class="db-note">Views: ${[...r.db.views.values()].map(v => esc(v.name)).join(', ')}</p>` : '');
    if (!q) return h + '<p class="db-note">Run a SELECT to see its steps and plan.</p>';
    const pick = r.results.filter(x => x.kind === 'rows').length > 1 ? `<div class="db-pick">Query: ${r.results.map((x, i) => x.kind === 'rows' ? `<button class="btn db-mini" data-sq="${i}" aria-pressed="${i === sel.sqlQ}">${esc(firstLine(x.text).slice(0, 34))}</button>` : '').join('')}</div>` : '';
    if (o === 'plan') return h + pick + `<div class="db-sec"><h4>Operator tree</h4><p class="db-note">Read it bottom-up: tables at the leaves, the result at the top. Numbers are the rows each operator produced${q.explain ? ' (EXPLAIN: not run)' : ''}.</p>${planTree(q.plan)}</div>
      <div class="db-sec"><h4>Relational algebra</h4><p class="db-note">As written (a selection over the product of the tables):</p><pre class="db-ra">${esc(q.raCanon)}</pre>
      <p class="db-note">As run (conditions pushed down to the tables and joins they need, so less data flows up):</p><pre class="db-ra">${esc(q.ra)}</pre></div>`;
    // steps
    const steps = q.steps; if (!steps.length) return h + pick + '<p class="db-note">EXPLAIN does not run the query, so there are no steps.</p>';
    const k = Math.max(0, Math.min(sel.sqlStep, steps.length - 1)); const st = steps[k];
    return h + pick + `<div class="db-steps"><ol class="db-slist">${steps.map((s, i) => `<li${i === k ? ' class="on"' : ''} data-step="${i}"><span>${esc(opLabel(s.node))}</span><small>${s.out.rows.length} row${s.out.rows.length === 1 ? '' : 's'}</small></li>`).join('')}</ol>
      <div class="db-sview"><div class="db-snav"><button class="btn" data-act="sprev" ${k ? '' : 'disabled'}>← Back</button><b>Step ${k + 1} of ${steps.length}</b><button class="btn" data-act="snext" ${k < steps.length - 1 ? '' : 'disabled'}>Next →</button><small class="muted">← → keys</small></div>
      <h4>${esc(opLabel(st.node))}</h4><p class="db-explain">${stepExplain(st)}</p>
      ${st.ins.length ? `<div class="db-ins">${st.ins.map((I, j) => `<div><h5>Input${st.ins.length > 1 ? (j ? ' (right)' : ' (left)') : ''} · ${I.rows.length} rows</h5>${relTable(I, { qual: true, max: 60 })}</div>`).join('')}</div>` : ''}
      <h5>Output · ${st.out.rows.length} rows</h5>${st.node.op === 'group' ? table([...st.out.cols.map(c => c.n), 'rows in group'], st.out.rows.map((rr, i) => [...rr, st.out.groupRows[i]]), { max: 100 }) : relTable(st.out, { qual: st.node.op !== 'project', max: 100 })}</div></div>`;
  }
  function stepExplain(st) {
    const n = st.node, I = st.ins;
    switch (n.op) {
      case 'scan': return n.filter ? `Read all ${n.read} rows of ${esc(n.name)} and keep those where <code>${esc(exprStr(n.filter))}</code>: ${st.out.rows.length} stay.${n.pushed ? ' This condition was written in WHERE and pushed down here, so later steps handle fewer rows.' : ''}` : `Read all ${st.out.rows.length} rows of ${esc(n.name)}${n.alias && n.alias !== n.name ? ` (called ${esc(n.alias)} in the query)` : ''}.`;
      case 'subquery': return `Run the ${n.view ? 'view' : 'subquery'} and treat its ${st.out.rows.length} rows as a table named ${esc(n.alias)}.`;
      case 'join': if (n.kids[1].lateral) return `LATERAL: run the right side once for each of the ${I[0].rows.length} left rows, letting it use that row's columns; ${st.out.rows.length} rows come out.${n.jtype === 'left' ? ' Left rows where it gives nothing stay, padded with NULL.' : ''}`;
        return `${n.jtype === 'cross' ? 'Pair every left row with every right row' : 'Try every left row with every right row and keep the pairs where the condition holds'}: ${I[0].rows.length} × ${I[1].rows.length} = ${n.compared} pairs checked, ${st.out.rows.length} kept.${n.jtype === 'left' ? ' Left rows without a partner stay, padded with NULL.' : n.jtype === 'right' ? ' Right rows without a partner stay, padded with NULL.' : n.jtype === 'full' ? ' Rows without a partner on either side stay, padded with NULL.' : ''}${n.fromWhere ? ' (The condition came from WHERE: a comma join plus a WHERE condition is a join.)' : ''}`;
      case 'filter': return `Keep only the rows where the condition is TRUE (NULL counts as not true): ${I[0].rows.length} → ${st.out.rows.length}.`;
      case 'group': if (n.sets) return `Grouping sets: group the ${I[0].rows.length} rows ${n.sets.length} ways (${n.sets.map(set => '(' + set.map(i => esc(exprStr(n.by[i]))).join(', ') + ')').join(', ')}) and stack the results: ${st.out.rows.length} groups. A column a grouping leaves out shows NULL; GROUPING(col) tells such rows apart.`;
        return n.by.length ? `Put rows with the same ${esc(n.by.map(exprStr).join(', '))} together: ${I[0].rows.length} rows → ${st.out.rows.length} groups, and compute the aggregates for each group.` : `No GROUP BY: all ${I[0].rows.length} rows form one group.`;
      case 'having': return `Keep only the groups where the HAVING condition holds: ${I[0].rows.length} → ${st.out.rows.length}.`;
      case 'project': return `Compute the SELECT list for every ${I[0].groups ? 'group' : 'row'}.`;
      case 'distinct': if (n.on) return `DISTINCT ON: keep only the first row of each (${esc(n.on.map(exprStr).join(', '))}) in the sorted order: ${I[0].rows.length} → ${st.out.rows.length}.`;
        return `Drop repeated rows: ${I[0].rows.length} → ${st.out.rows.length}.`;
      case 'sort': return 'Sort the rows (stable: ties keep their order). NULLs go last when ascending, first when descending.';
      case 'limit': if (n.percent || n.ties || n.n == null) return `Keep ${n.n == null ? 'all rows' : n.percent ? n.n + ' % of the rows' : 'the first ' + n.n}${n.off ? ' after skipping ' + n.off : ''}${n.ties ? ', plus the rows that tie with the last one' : ''}: ${I[0].rows.length} → ${st.out.rows.length}.`;
        return `Keep ${n.off ? `rows ${n.off + 1} to ${n.off + (n.n ?? 0)}` : `the first ${n.n}`}: ${I[0].rows.length} → ${st.out.rows.length}.`;
      case 'setop': return `${n.kind}${n.all ? ' ALL (duplicates kept)' : ' (duplicates removed)'}: ${I[0].rows.length} and ${I[1].rows.length} rows → ${st.out.rows.length}.`;
      case 'one': return 'No FROM: one empty row, so the SELECT list is computed once.';
      case 'values': return `VALUES: ${st.out.rows.length} rows written in the query itself, columns column1, column2, …`;
      case 'fnscan': return `Call ${esc(exprStr(n.call))}: it gives ${st.out.rows.length} rows${n.ord ? ', numbered in the ordinality column' : ''}.`;
      case 'window': return `Compute the window functions for every ${I[0].groups ? 'group' : 'row'} without merging rows: split by PARTITION BY, order by the window's ORDER BY, and look at the frame around each row.`;
    }
    return '';
  }
  function planTree(n) {
    const node = x => `<li><div class="db-pn"><span class="db-op db-op-${x.op}">${esc(opLabel(x))}</span>${x.rows != null ? `<small>${x.rows} row${x.rows === 1 ? '' : 's'}</small>` : ''}</div>${(x.kids || []).length ? `<ul>${x.kids.map(node).join('')}</ul>` : ''}</li>`;
    return `<ul class="db-tree">${node(n)}</ul>`;
  }
  function schemaSvg(db) {
    const ts = [...db.tables.values()]; if (!ts.length) return '';
    const depth = new Map(); const d = (t, seen = new Set()) => { if (depth.has(t.name)) return depth.get(t.name); if (seen.has(t.name)) return 0; seen.add(t.name);
      const v = t.fks.filter(f => f.table !== t.name).reduce((m, f) => Math.max(m, 1 + d(db.table(f.table), seen)), 0); depth.set(t.name, v); return v; };
    ts.forEach(t => d(t));
    const cols = []; ts.forEach(t => { const k = depth.get(t.name); (cols[k] = cols[k] || []).push(t); });
    const RH = 19, HH = 26, CW = 7.1, pos = new Map(); let x = 12, H = 0;
    for (const col of cols.filter(Boolean)) { let y = 12; const w = Math.max(...col.map(t => Math.max(t.name.length * 8 + 30, ...t.cols.map(c => (c.name.length + (c.type || '').length + 4) * CW + 34))));
      for (const t of col) { const h = HH + t.cols.length * RH + 6; pos.set(t.name, { x, y, w, h }); y += h + 22; } H = Math.max(H, y); x += w + 70; }
    const W = x - 58; let s = '';
    for (const t of ts) { const p = pos.get(t.name);
      for (const f of t.fks) { const rt = db.table(f.table), q = pos.get(rt.name); const ci = t.cols.findIndex(c => c.k === f.cols[0]), ri = rt.cols.findIndex(c => c.k === f.refCols[0]);
        const y1 = p.y + HH + ci * RH + RH / 2 + 2, y2 = q.y + HH + Math.max(0, ri) * RH + RH / 2 + 2;
        if (rt === t) { s += `<path d="M${p.x + p.w} ${y1} C${p.x + p.w + 34} ${y1} ${p.x + p.w + 34} ${y2} ${p.x + p.w} ${y2}" class="db-fk" marker-end="url(#dbArr)"/>`; continue; }
        const x1 = p.x, x2 = q.x + q.w; s += `<path d="M${x1} ${y1} C${x1 - 40} ${y1} ${x2 + 40} ${y2} ${x2} ${y2}" class="db-fk" marker-end="url(#dbArr)"/>`; } }
    for (const t of ts) { const p = pos.get(t.name);
      s += `<g><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="7" class="db-sbox"/><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${HH}" rx="7" class="db-shead"/><rect x="${p.x}" y="${p.y + HH - 8}" width="${p.w}" height="8" class="db-shead"/>
        <text x="${p.x + 10}" y="${p.y + 17}" class="db-stitle">${esc(t.name)}</text>`;
      t.cols.forEach((c, i) => { const y = p.y + HH + i * RH + 15; const fk = t.fks.some(f => f.cols.includes(c.k));
        s += `<text x="${p.x + 10}" y="${y}" class="db-scol${c.pk ? ' pk' : ''}">${c.pk ? '🔑 ' : fk ? '↗ ' : ''}${esc(c.name)}</text><text x="${p.x + p.w - 8}" y="${y}" text-anchor="end" class="db-stype">${esc((c.type || '').toLowerCase())}${c.notNull && !c.pk ? ' ·nn' : ''}</text>`; });
      s += '</g>'; }
    return `<div class="db-sec"><h4>Schema</h4><p class="db-note">🔑 primary key · ↗ foreign key (the arrow points at the referenced table) · nn = NOT NULL</p><div class="db-svgw"><svg class="db-schema" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs><marker id="dbArr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="var(--muted)"/></marker></defs>${s}</svg></div></div>`;
  }

  /* ---------- cost ---------- */
  function costOut(r, o) {
    const S = r.S; let h = S.errors.length ? `<div class="db-err">${S.errors.map(esc).join('<br>')}</div>` : '';
    const metric = S.metric === 'transfers' ? 'block transfers' : 'time';
    const costTxt = c => S.metric === 'transfers' ? `${fmt(c.tr)} transfers` : `${fmt(c.tr * S.tT + c.sk * S.tS)} ms <small>(${fmt(c.tr)} transfers · ${fmt(c.sk)} seeks)</small>`;
    if (o === 'stats') return h + `<div class="db-sec"><h4>Settings</h4>${table(['B (block)', 'M (buffers)', 'tT', 'tS', 'b_b', 'minimize'], [[S.B + ' B', S.M, S.tT + ' ms', S.tS + ' ms', S.bb, metric]])}</div>` +
      [...S.tables.values()].map(t => `<div class="db-sec"><h4>${esc(t.name)}</h4><p class="db-note">n = ${fmt(t.n)} tuples · l = ${fmt(t.l)} B · f = ⌊${S.B} / ${fmt(t.l)}⌋ = ${t.f} tuples per block · b = ⌈n / f⌉ = ${fmt(t.b)} blocks</p>
        ${table(['attribute', 'V (distinct)', 'min', 'max', 'width', 'key', 'index'], [...t.attrs.values()].map(a => [a.name, a.V, a.min, a.max, a.width, a.key ? 'yes' : '', a.index ? `${a.index.type}${a.index.clustered ? ', clustered' : ''}, h = ${a.index.h}` : '']))}</div>`).join('');
    if (o === 'formulas') return h + formulasHtml(S);
    if (r.err) return h + errBox(r.err);
    const E = r.r; if (!E) return h;
    const plan = sel.costAlt && E.better ? E.better.plan : E.plan; const total = sel.costAlt && E.better ? E.better.total : E.total;
    if (o === 'order') {
      if (!E.dp) return h + '<p class="db-note">Join order search needs a query that joins two or more tables with inner joins (no outer joins or subqueries in FROM).</p>';
      return h + `<div class="db-sec"><h4>Dynamic programming over join orders</h4><p class="db-note">For every set of tables, the cheapest left-deep way to join them (the last table joins the best plan of the rest). Cross products are only used when nothing else connects. Cost includes the scans below.</p>
        ${table(['tables', 'best order', 'est. rows', 'cost', 'last join'], E.dp.rows.map(x => [x.set, x.order + (x.cross ? ' ✕ cross product' : ''), fmt(x.n), S.metric === 'transfers' ? fmt(x.tr) + ' tr' : fmt(x.time) + ' ms', x.algo]))}
        <p class="db-note">As written: <b>${costTxt(E.total)}</b>. Best order ${esc(E.dp.best.label)}: <b>${costTxt(E.dp.best)}</b>.</p></div>`;
    }
    const nodes = []; (function walk(n) { nodes.push(n); (n.kids || []).forEach(walk); })(plan);
    const pick = sel.costNode != null && nodes[sel.costNode] ? nodes[sel.costNode] : nodes.find(n => n.op === 'join') || nodes[nodes.length - 1];
    h += `<div class="db-cost-sum"><div><small>Estimated cost</small><b>${costTxt(total)}</b></div><div><small>Result rows (estimate)</small><b>${fmt(plan.est.n)}</b></div><div><small>Minimizing</small><b>${metric}</b></div></div>`;
    if (E.better) h += `<div class="db-tip">Joining in the order <b>${esc(E.better.order)}</b> costs ${costTxt(E.better.total)} instead of ${costTxt(E.total)}. <button class="btn db-mini" data-act="costalt">${sel.costAlt ? 'Show the order as written' : 'Show that plan'}</button></div>`;
    const node = x => { const i = nodes.indexOf(x); const e = x.est; return `<li><div class="db-pn${x === pick ? ' on' : ''}" data-cn="${i}"><span class="db-op db-op-${x.op}">${esc(costLabel(x))}</span><small>n ≈ ${fmt(e.n)} · b ≈ ${fmt(e.b)}</small>${e.tr || e.sk ? `<small class="db-c">${S.metric === 'transfers' ? fmt(e.tr) + ' tr' : fmt(e.time) + ' ms'}</small>` : ''}</div>${(x.kids || []).length ? `<ul>${x.kids.map(node).join('')}</ul>` : ''}</li>`; };
    h += `<div class="db-costgrid"><div class="db-sec"><h4>Plan <small class="muted">click an operator</small></h4><ul class="db-tree">${node(plan)}</ul></div>
      <div class="db-sec db-cdet"><h4>${esc(costLabel(pick))}</h4><ul class="db-lines">${pick.est.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
      ${pick.est.options ? `<h5>Every option</h5>${table(['algorithm', 'transfers', 'seeks', S.metric === 'transfers' ? 'cost' : 'time (ms)'], pick.est.options.map(x => [x.name, fmt(x.tr), fmt(x.sk), fmt(timeOf(x, S))]), { rowAttr: i => i === 0 ? ' class="db-best"' : '' })}` : ''}</div></div>
      <p class="db-note">Base tables read directly by a join cost nothing on their own: the join formula already counts reading them. Pipelined operators (filter, project) add no I/O.
      <label class="check"><input type="checkbox" data-act="mat"${state.cost.materialize ? ' checked' : ''}> Add the cost of writing intermediate results to disk</label></p>`;
    return h;
  }
  const costLabel = n => n.op === 'join' ? `${n.est?.algo ? n.est.algo.replace(/,.*/, '') : 'join'}${n.cond ? ' on ' + exprStr(n.cond) : ' (cross)'}` : n.op === 'scan' ? `${n.est?.access && n.est.access !== 'pipelined' ? n.est.access + ': ' : 'scan '}${n.name}${n.alias && n.alias !== n.name ? ' ' + n.alias : ''}${n.filter ? ' σ ' + exprStr(n.filter) : ''}` : opLabel(n);
  const FORMS = [
    ['bnlj', 'Block nested-loop join', [['br', 'b_r (outer blocks)', 400], ['bs', 'b_s (inner blocks)', 100], ['M', 'M (buffer blocks)', 12]], v => F.bnlj(v.br, v.bs, v.M)],
    ['nlj', 'Nested-loop join (tuple)', [['nr', 'n_r (outer tuples)', 5000], ['br', 'b_r', 400], ['bs', 'b_s', 100]], v => F.nlj(v.nr, v.br, v.bs)],
    ['inlj', 'Indexed nested-loop join', [['nr', 'n_r', 5000], ['br', 'b_r', 400], ['c', 'c (one index lookup, blocks)', 4]], v => F.inlj(v.nr, v.br, { tr: v.c, sk: v.c })],
    ['merge', 'Merge join (inputs sorted)', [['br', 'b_r', 400], ['bs', 'b_s', 100], ['bb', 'b_b (buffer blocks per input)', 1]], v => F.merge(v.br, v.bs, v.bb)],
    ['hash', 'Hash join (s = build input)', [['br', 'b_r (probe)', 400], ['bs', 'b_s (build)', 100], ['M', 'M', 12], ['bb', 'b_b', 1]], v => F.hash(v.br, v.bs, v.M, v.bb)],
    ['sort', 'External merge sort', [['b', 'b (blocks)', 1000], ['M', 'M', 12], ['bb', 'b_b', 1]], v => F.sort(v.b, v.M, v.bb)],
    ['linear', 'Linear scan (A1)', [['b', 'b_r', 500], ['key', 'equality on a key? 1 = yes', 0]], v => F.linear(v.b, !!v.key)],
    ['index', 'B+ tree index scan (A2–A6)', [['h', 'h_i (tree height)', 3], ['n', 'n (matching tuples)', 20], ['b', 'b (blocks with matches)', 2], ['eq', 'equality? 1 = yes', 1], ['key', 'on a key? 1 = yes', 0], ['cl', 'clustering index? 1 = yes', 0]], v => F.index({ type: 'btree', h: v.h, clustered: !!v.cl }, !!v.eq, !!v.key, v.n, v.b)],
    ['size', 'Join size estimate', [['nr', 'n_r', 10000], ['ns', 'n_s', 5000], ['vr', 'V(A, r)', 100], ['vs', 'V(A, s)', 50]], v => { const x = v.nr * v.ns / Math.max(v.vr, v.vs); return { result: x, text: [`n_r · n_s / max(V(A,r), V(A,s)) = ${fmt(v.nr)} · ${fmt(v.ns)} / ${fmt(Math.max(v.vr, v.vs))} = ${fmt(x)} tuples`] }; }],
    ['blocks', 'Blocks of a relation', [['n', 'n (tuples)', 10000], ['l', 'l (bytes per tuple)', 200], ['B', 'B (block size)', 4096]], v => { const f = Math.floor(v.B / v.l), b = Math.ceil(v.n / f); return { result: b, text: [`f = ⌊B / l⌋ = ⌊${v.B} / ${v.l}⌋ = ${f} tuples per block`, `b = ⌈n / f⌉ = ⌈${v.n} / ${f}⌉ = ${fmt(b)} blocks`] }; }],
  ];
  function formulasHtml(S) {
    const fs = state.cost.forms || (state.cost.forms = {}); const k = fs.pick || 'bnlj'; const f = FORMS.find(x => x[0] === k) || FORMS[0];
    const vals = Object.fromEntries(f[2].map(([n, , d]) => [n, Number(fs[k + '.' + n] ?? d)]));
    let out = ''; try { const r = f[3](vals); out = `<ul class="db-lines">${r.text.map(l => `<li>${esc(l)}</li>`).join('')}</ul>${r.tr != null ? `<p class="db-note">time = ${fmt(r.tr)}·${S.tT} + ${fmt(r.sk)}·${S.tS} = <b>${fmt(r.tr * S.tT + r.sk * S.tS)} ms</b> (tT and tS from the statistics)</p>` : ''}`; } catch (e) { out = errBox(e.message); }
    return `<div class="db-sec"><h4>Formula calculator</h4><p class="db-note">The textbook formulas with your numbers. The calculator (Alt+N) has them too: <code>bnlj(br, bs, M)</code>, <code>sortcost(b, M)</code>, <code>blocks(n, l, B)</code>.</p>
      <div class="db-forms"><select data-act="form">${FORMS.map(x => `<option value="${x[0]}"${x[0] === f[0] ? ' selected' : ''}>${x[1]}</option>`).join('')}</select>
      ${f[2].map(([n, l, d]) => `<label><span>${esc(l)}</span><input type="number" data-fv="${n}" value="${esc(fs[k + '.' + n] ?? d)}"></label>`).join('')}</div><div class="db-fout">${out}</div></div>`;
  }

  /* ---------- mongo ---------- */
  const mval = v => esc(mshow(v, '', 90)).replace(/(&#39;|')([^'\n]*)\1/g, '<span class="db-s">$&</span>').replace(/\b(-?\d+(\.\d+)?)\b(?![^<]*>)/g, '<span class="db-num">$1</span>');
  function docsView(docs, i) {
    const asTable = state.mongo.view === 'table';
    if (asTable && docs.length && docs.every(d => d && typeof d === 'object' && !Array.isArray(d))) { const keys = [...new Set(docs.flatMap(d => Object.keys(d)))];
      return table(keys, docs.map(d => keys.map(k => d[k])), { cell: v => v === undefined ? '' : v !== null && typeof v === 'object' ? `<code>${esc(mshow(v, '', 1e9))}</code>` : cell(v) }); }
    return docs.length ? `<div class="db-docs">${docs.slice(0, 200).map(d => `<pre class="db-doc">${mval(d)}</pre>`).join('')}</div>${docs.length > 200 ? `<p class="db-note">… ${docs.length - 200} more</p>` : ''}` : '<p class="db-note">no documents</p>';
  }
  function mongoOut(r) {
    if (r.err) return errBox(r.err);
    let h = `<div class="db-bar"><span class="seg"><button data-act="mview" data-v="docs" aria-pressed="${state.mongo.view !== 'table'}">Documents</button><button data-act="mview" data-v="table" aria-pressed="${state.mongo.view === 'table'}">Table</button></span><small class="muted">${Object.entries(r.m.data).map(([k, v]) => `${esc(k)}: ${v.length}`).join(' · ')}</small></div>`;
    h += r.outs.map((o, i) => {
      const head = o.src ? `<div class="db-bh"><code>${hl(firstLine(o.src), 'mongo')}</code>${o.kind === 'docs' || o.kind === 'pipeline' ? `<small>${o.value.length} document${o.value.length === 1 ? '' : 's'}</small>` : ''}</div>` : '';
      if (o.kind === 'error') return `<section class="db-block">${errBox(o.msg)}</section>`;
      if (o.kind === 'print') return `<pre class="db-print">${esc(o.value)}</pre>`;
      if (o.kind === 'docs') return `<section class="db-block">${head}${docsView(o.value, i)}</section>`;
      if (o.kind === 'pipeline') { const k = sel.mongoStage[i] ?? o.stages.length - 1; const st = o.stages[k];
        return `<section class="db-block">${head}<div class="db-stages">${o.stages.map((s, j) => `<button class="db-stage${j === k ? ' on' : ''}" data-ms="${i}:${j}"><b>${esc(s.name)}</b><small>${s.in} → ${s.out.length}</small></button>`).join('<span class="db-arrow">→</span>')}</div>
          ${st ? `<p class="db-note">After stage ${k + 1} <code>${esc(mshow({ [st.name]: st.spec }, '', 1e9)).slice(0, 160)}</code>: ${st.out.length} document${st.out.length === 1 ? '' : 's'}</p>${docsView(st.out, i)}` : docsView(o.value, i)}</section>`; }
      if (o.kind === 'explain') return `<section class="db-block">${head}${explainView(o.value)}</section>`;
      return `<section class="db-block">${head}<pre class="db-doc">${mval(o.value)}</pre></section>`;
    }).join('');
    return h || '<p class="db-note">Nothing to show. Write a query and press Run.</p>';
  }
  function explainView(x) {
    const st = x.executionStats; const stages = []; for (let s = x.queryPlanner.winningPlan; s; s = s.inputStage) stages.push(s);
    const desc = s => { switch (s.stage) {   // only the matching stage's fields exist
      case 'COLLSCAN': return `read every document (${s.docsExamined})`;
      case 'IXSCAN': return `walk index ${s.indexName} over ${Object.values(s.indexBounds || {}).join('')}: ${s.keysExamined} keys`;
      case 'FETCH': return `fetch ${s.docsExamined} documents${s.filter ? ', check ' + mshow(s.filter, '', 1e9) : ''}`;
      case 'SORT': return `sort in memory by ${mshow(s.sortPattern, '', 1e9)}`;
      case 'LIMIT': return `first ${s.limitAmount}`;
      case 'SKIP': return `skip ${s.skipAmount}`;
      case 'PROJECTION': return `keep ${mshow(s.transformBy, '', 1e9)}`;
    } return ''; };
    const good = st.totalDocsExamined <= Math.max(1, st.nReturned) * 1.5;
    return `<div class="db-explain-box"><div class="db-xstats"><div><small>returned</small><b>${st.nReturned}</b></div><div><small>keys examined</small><b>${st.totalKeysExamined}</b></div><div><small>documents examined</small><b>${st.totalDocsExamined}</b></div><div><small>in collection</small><b>${st.collectionSize}</b></div></div>
      <ol class="db-xplan">${stages.reverse().map(s => `<li><b>${s.stage}</b> <span>${esc(desc(s))}</span></li>`).join('')}</ol>
      <p class="db-note">${stages.some(s => s.stage === 'COLLSCAN') ? 'COLLSCAN: no index helps this filter, every document is read. ' + (st.collectionSize > st.nReturned ? 'An index on the filtered field would avoid that.' : '') : good ? 'The index finds the matches without reading other documents.' : 'The index narrows the search, but more documents are read than returned.'}${stages.some(s => s.stage === 'SORT') ? ' The sort happens in memory (no index gives this order).' : ''}</p>
      <details><summary>Raw explain output</summary><pre class="db-doc">${mval(x)}</pre></details></div>`;
  }

  /* ---------- cypher ---------- */
  function cypherOut(r, o) {
    let h = r.setupErr.length ? `<div class="db-err"><b>The graph did not load:</b> ${esc(r.setupErr[0].msg)}</div>` : '';
    const last = [...r.results].reverse().find(x => x.kind === 'rows');
    if (o === 'graph') return h + `<div class="db-graph" data-g="all"></div><p class="db-note">${r.g.nodes.length} nodes · ${r.g.rels.length} relationships, after running the setup and the query. Drag the empty area to look around; the layout is fixed per run.</p>`;
    if (o === 'steps') {
      const q = sel.cyQ != null && r.results[sel.cyQ]?.steps ? r.results[sel.cyQ] : last || r.results.find(x => x.steps);
      if (!q) return h + '<p class="db-note">Run a query to see its clauses.</p>';
      const k = sel.cyStep >= 0 && sel.cyStep < q.steps.length ? sel.cyStep : q.steps.length - 1; const st = q.steps[k];
      return h + `<div class="db-steps"><ol class="db-slist">${q.steps.map((s, i) => `<li${i === k ? ' class="on"' : ''} data-cstep="${i}"><span>${esc(s.label)}</span><small>${s.rows} row${s.rows === 1 ? '' : 's'} · ${s.dbHits} db hits</small></li>`).join('')}</ol>
        <div class="db-sview"><div class="db-snav"><button class="btn" data-act="cprev" ${k ? '' : 'disabled'}>← Back</button><b>Clause ${k + 1} of ${q.steps.length}</b><button class="btn" data-act="cnext" ${k < q.steps.length - 1 ? '' : 'disabled'}>Next →</button><small class="muted">total ${q.dbHits} db hits</small></div>
        <h4>${esc(st.label)}</h4>${st.ops ? `<p class="db-note">Plan: ${st.ops.map(esc).join('<br>')}</p>` : ''}<p class="db-explain">${st.inRows != null ? `${st.inRows} row${st.inRows === 1 ? '' : 's'} in → ${st.rows} out. ` : ''}${st.dbHits} db hits (nodes, relationships and properties read).</p>
        <div class="db-graph" data-g="step:${k}"></div>${table(st.cols, st.sample.map(rw => rw.map(v => v)), { cell: v => cyCell(v), max: 50 })}</div></div>`;
    }
    h += r.results.map((x, i) => {
      const head = `<div class="db-bh"><code>${hl(firstLine(x.text), 'cypher')}</code>${x.kind === 'rows' ? `<small>${x.rows.length} row${x.rows.length === 1 ? '' : 's'} · ${x.dbHits} db hits</small><span class="db-bb"><button class="btn db-mini" data-cq="${i}">Steps</button></span>` : ''}</div>`;
      if (x.kind === 'error') return `<section class="db-block">${head}${errBox(x.msg)}</section>`;
      if (x.kind === 'ok') return `<section class="db-block">${head}<div class="db-ok">${esc(x.msg)}</div></section>`;
      return `<section class="db-block">${head}${x === last ? `<div class="db-graph" data-g="res:${i}"></div>` : ''}${x.msg ? `<div class="db-ok">${esc(x.msg)}</div>` : ''}${table(x.cols, x.rows, { cell: cyCell, rowAttr: j => ` data-crow="${i}:${j}"${sel.cyRow === `${i}:${j}` ? ' class="on"' : ''}` })}</section>`;
    }).join('');
    return h;
  }
  const cyCell = v => v === null || v === undefined ? '<i class="db-null">null</i>' : cIsNode(v) || cIsRel(v) || (v && v.__p) ? `<code class="db-gv">${esc(cshow(v))}</code>` : typeof v === 'object' ? `<code>${esc(cshow(v))}</code>` : cell(v);
  const PALETTE = ['var(--accent)', 'var(--cmp)', 'var(--done)', 'var(--ink)', 'var(--hl-k)', 'var(--hl-t)', 'var(--swap)'];   // the theme's colours
  function layout(g) {
    const ns = g.nodes; const P = new Map(); const n = ns.length || 1;
    ns.forEach((x, i) => P.set(x, { x: Math.cos(2 * Math.PI * i / n) * 140, y: Math.sin(2 * Math.PI * i / n) * 140, vx: 0, vy: 0 }));
    for (let it = 0; it < 260; it++) {
      const t = 1 - it / 260;
      for (const a of ns) for (const b of ns) { if (a === b) continue; const p = P.get(a), q = P.get(b); let dx = p.x - q.x, dy = p.y - q.y; const d2 = Math.max(dx * dx + dy * dy, 25); const f = 5200 / d2; p.vx += dx / Math.sqrt(d2) * f; p.vy += dy / Math.sqrt(d2) * f; }
      for (const r of g.rels) { const p = P.get(r.from), q = P.get(r.to); if (!p || !q || p === q) continue; const dx = q.x - p.x, dy = q.y - p.y, d = Math.sqrt(dx * dx + dy * dy) || 1; const f = (d - 110) * 0.04; p.vx += dx / d * f; p.vy += dy / d * f; q.vx -= dx / d * f; q.vy -= dy / d * f; }
      for (const a of ns) { const p = P.get(a); p.vx -= p.x * 0.006; p.vy -= p.y * 0.006; p.x += Math.max(-20, Math.min(20, p.vx)) * t; p.y += Math.max(-20, Math.min(20, p.vy)) * t; p.vx *= 0.5; p.vy *= 0.5; }
    }
    return P;
  }
  function drawGraphs() {
    const r = R.cypher; if (!r) return; const g = r.g; if (!r.pos || r.pos.size !== g.nodes.length || g.nodes.some(n => !r.pos.has(n))) r.pos = layout(g);
    res.querySelectorAll('.db-graph').forEach(el => {
      const k = el.dataset.g; let hi = null;
      if (k.startsWith('res:')) { const x = r.results[+k.slice(4)]; const j = typeof sel.cyRow === 'string' && sel.cyRow.startsWith(k.slice(4) + ':') ? +sel.cyRow.split(':')[1] : -1;
        // highlight what was matched for the rows, not only what they return (RETURN p.name still lights up p)
        const src = x.srcs ? (j >= 0 ? x.srcs[j] : x.srcs) : null; hi = touched(j >= 0 ? [x.rows[j], src] : [x.rows, src]);
        if (!hi.nodes.size && !hi.rels.size) hi = null; }
      if (k.startsWith('step:')) { const q = sel.cyQ != null && r.results[sel.cyQ]?.steps ? r.results[sel.cyQ] : [...r.results].reverse().find(x => x.kind === 'rows') || r.results.find(x => x.steps); const st = q.steps[+k.slice(5)]; hi = touched([st.sample, st.matched]); if (!hi.nodes.size && !hi.rels.size) hi = null; }
      el.innerHTML = graphSvg(g, r.pos, hi);
    });
  }
  function graphSvg(g, P, hi) {
    if (!g.nodes.length) return '<p class="db-note">The graph is empty.</p>';
    const xs = [...P.values()].map(p => p.x), ys = [...P.values()].map(p => p.y);
    const minX = Math.min(...xs) - 70, maxX = Math.max(...xs) + 70, minY = Math.min(...ys) - 40, maxY = Math.max(...ys) + 40;
    const labels = [...new Set(g.nodes.map(n => n.labels[0] || ''))]; const col = n => PALETTE[labels.indexOf(n.labels[0] || '') % PALETTE.length];
    const on = x => !hi || (cIsNode(x) ? hi.nodes.has(x.id) : hi.rels.has(x.id));
    const cap = n => String(n.props.name ?? n.props.title ?? n.props[Object.keys(n.props)[0]] ?? (n.labels[0] || '#' + n.id));
    let s = '';
    const pairs = new Map();
    for (const r of g.rels) { const a = P.get(r.from), b = P.get(r.to); if (!a || !b) continue;
      const key = [r.from.id, r.to.id].sort().join('-'); const k = pairs.get(key) || 0; pairs.set(key, k + 1);
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1; const ux = dx / d, uy = dy / d; const R0 = 20;
      const bend = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 22; const mx = (a.x + b.x) / 2 - uy * bend, my = (a.y + b.y) / 2 + ux * bend;
      const x1 = a.x + ux * R0, y1 = a.y + uy * R0, x2 = b.x - ux * (R0 + 3), y2 = b.y - uy * (R0 + 3);
      const cls = on(r) ? (hi ? 'db-gr hit' : 'db-gr') : 'db-gr dim';
      if (r.from === r.to) { s += `<path class="${cls}" d="M${a.x + 14} ${a.y - 14} C${a.x + 60} ${a.y - 60} ${a.x - 60} ${a.y - 60} ${a.x - 14} ${a.y - 14}" marker-end="url(#cyA)"/>`; continue; }
      s += `<path class="${cls}" d="M${x1} ${y1} Q${mx} ${my} ${x2} ${y2}" marker-end="url(#cyA${on(r) && hi ? 'h' : ''})"/><text class="db-grl${on(r) ? '' : ' dim'}" x="${(x1 + 2 * mx + x2) / 4}" y="${(y1 + 2 * my + y2) / 4 - 3}" text-anchor="middle">${esc(r.type)}</text>`; }
    for (const n of g.nodes) { const p = P.get(n); const c = col(n);
      s += `<g class="${on(n) ? (hi ? 'hit' : '') : 'dim'}"><title>${esc(cshow(n))}</title><circle cx="${p.x}" cy="${p.y}" r="20" style="fill:${c}" class="db-gn"/><text x="${p.x}" y="${p.y + 34}" text-anchor="middle" class="db-gt">${esc(cap(n).slice(0, 22))}</text><text x="${p.x}" y="${p.y + 4}" text-anchor="middle" class="db-gl">${esc((n.labels[0] || '').slice(0, 3))}</text></g>`; }
    const legend = labels.map((l, i) => `<span><i style="background:${PALETTE[i % PALETTE.length]}"></i>${esc(l || '(no label)')}</span>`).join('');
    return `<svg class="db-gsvg" viewBox="${minX} ${minY} ${maxX - minX} ${maxY - minY}" preserveAspectRatio="xMidYMid meet"><defs><marker id="cyA" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="var(--muted)"/></marker><marker id="cyAh" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="var(--ink)"/></marker></defs>${s}</svg><div class="db-legend">${legend}${hi ? '<span class="muted">highlighted: in the result</span>' : ''}</div>`;
  }

  /* ---------- XML ---------- */
  function xmlOut(r, o) {
    let h = r.err ? errBox(r.err) : '';
    const traces = r.r ? r.r.trace : [];
    const allSteps = traces.flatMap((t, ti) => t.steps.map((s, si) => ({ ...s, ti, si, kind: t.kind })));
    const pickStep = sel.xmlStep >= 0 ? allSteps[sel.xmlStep] : null;
    const hitSet = new Set(pickStep && pickStep.nodes ? pickStep.nodes : (r.r ? r.r.result.filter(xIsNode) : []));
    if (o === 'tree') return h + (r.doc ? `<p class="db-note">${pickStep ? `Highlighted: the nodes after <code>${esc(pickStep.src)}</code>.` : 'Highlighted: the nodes in the result.'}</p><div class="db-xtree">${xtree(r.doc, hitSet)}</div>` : '');
    if (o === 'steps') {
      if (!traces.length) return h + '<p class="db-note">Steps show up for path expressions (like //book[price &gt; 30]/title) and FLWOR expressions.</p>';
      return h + traces.map((t, ti) => `<div class="db-sec"><h4>${t.kind === 'path' ? 'Path' : 'FLWOR'} <code>${hl(t.src.length > 80 ? t.src.slice(0, 80) + '…' : t.src, 'xquery')}</code></h4><ol class="db-xsteps">${t.steps.map((s, si) => { const gi = allSteps.findIndex(x => x.ti === ti && x.si === si);
        return `<li class="${gi === sel.xmlStep ? 'on' : ''}" data-xs="${gi}"><code>${hl(s.src, 'xquery')}</code><small>${s.nodes ? `${s.nodes.length} node${s.nodes.length === 1 ? '' : 's'}${s.note ? ' · ' + esc(s.note) : ''}` : `${s.tuples} ${s.note ? esc(s.note) : 'tuple' + (s.tuples === 1 ? '' : 's')}`}</small>${s.sample && s.sample.length && gi === sel.xmlStep ? table(Object.keys(s.sample[0] || {}).map(k => '$' + k), s.sample.map(x => Object.values(x)), { max: 8 }) : ''}</li>`; }).join('')}</ol></div>`).join('')
        + (pickStep && pickStep.nodes ? `<div class="db-sec"><h4>Nodes after <code>${esc(pickStep.src)}</code></h4><div class="db-xtree">${xtree(r.doc, hitSet)}</div></div>` : '<p class="db-note">Click a path step to see its nodes in the document.</p>');
    }
    if (!r.r) return h;
    const items = r.r.result;
    return h + `<div class="db-bh"><small>${items.length} item${items.length === 1 ? '' : 's'} · ${r.r.ms} ms</small></div>` + (items.length ? `<ol class="db-xres">${items.slice(0, 300).map(v => `<li><pre class="db-doc">${xmlHl(itemText(v))}</pre>${xIsNode(v) && v.type === 'elem' ? `<small>${esc(pathOf(v))}</small>` : ''}</li>`).join('')}</ol>` : '<p class="db-note">The result is empty.</p>');
  }
  const xmlHl = s => hl(s, 'xml');   // results: XML nodes, or plain values (no tags, so nothing to colour)
  const pathOf = n => { const p = []; for (let x = n; x && x.type === 'elem'; x = x.parent) { const sib = x.parent ? x.parent.children.filter(c => c.type === 'elem' && c.name === x.name) : [x]; p.unshift(x.name + (sib.length > 1 ? `[${sib.indexOf(x) + 1}]` : '')); } return n.parent && n.parent.type !== 'doc' && !p.length ? '' : '/' + p.join('/'); };
  function xtree(n, hit) {
    if (n.type === 'doc') return n.children.map(c => xtree(c, hit)).join('');
    const on = hit.has(n) ? ' hit' : '';
    if (n.type === 'text') return `<div class="db-xt${on}">${esc(n.value.trim())}</div>`;
    if (n.type === 'comment') return `<div class="db-xc${on}">&lt;!--${esc(n.value)}--&gt;</div>`;
    if (n.type !== 'elem') return '';
    const at = n.attrs.map(a => ` <span class="db-xa${hit.has(a) ? ' hit' : ''}">${esc(a.name)}="${esc(a.value)}"</span>`).join('');
    if (n.children.length === 1 && n.children[0].type === 'text') return `<div class="db-xe${on}"><span class="db-xn">&lt;${esc(n.name)}</span>${at}<span class="db-xn">&gt;</span><span class="db-xt${hit.has(n.children[0]) ? ' hit' : ''}">${esc(n.children[0].value)}</span><span class="db-xn">&lt;/${esc(n.name)}&gt;</span></div>`;
    if (!n.children.length) return `<div class="db-xe${on}"><span class="db-xn">&lt;${esc(n.name)}</span>${at}<span class="db-xn">/&gt;</span></div>`;
    return `<div class="db-xe${on}"><span class="db-xn">&lt;${esc(n.name)}</span>${at}<span class="db-xn">&gt;</span><div class="db-xk">${n.children.map(c => xtree(c, hit)).join('')}</div><span class="db-xn">&lt;/${esc(n.name)}&gt;</span></div>`;
  }

  /* ---------- normalization ---------- */
  function normOut(r) {
    if (r.err) return errBox(r.err);
    const a = r.r; const o = a.attrs; const S = s => esc(N.fmtSet(s, o)); const FD = f => esc(N.fdStr(f, o));
    const clSteps = c => `<ol class="db-lines">${c.steps.map(s => `<li>${FD(s.fd)} adds ${esc(s.added.join(o.every(x => x.length === 1) ? '' : ', '))}</li>`).join('') || '<li>no dependency adds anything</li>'}</ol>`;
    const nfBadge = { BCNF: 'BCNF', '3NF': '3NF, not BCNF', '2NF': '2NF, not 3NF', '1NF': '1NF only (not 2NF)' }[a.nf.nf];
    const parts = (P, info) => `<p class="db-parts">${P.map(p => `<span>${esc(a.name)}<sub></sub>(${S(p)})</span>`).join(' ')}</p><p class="db-note">${info.lossless ? '✓ lossless join' : '✗ not lossless'} · ${info.preserve.ok ? '✓ keeps every dependency' : '✗ loses ' + info.preserve.lost.map(esc).join(', ')}</p>`;
    let h = `<div class="db-cost-sum"><div><small>Relation</small><b>${esc(a.name)}(${esc(o.join(', '))})</b></div><div><small>Candidate key${a.keys.length > 1 ? 's' : ''}</small><b>${a.keys.map(S).join(' · ')}</b></div><div><small>Normal form</small><b>${nfBadge}</b></div></div>`;
    if (a.checks.length) h += `<div class="db-sec"><h4>Checks</h4>${a.checks.map(c => `<p><b>${S(c.l)} → ${S(c.r)}</b>: ${c.ok ? '✓ implied' : '✗ not implied'}, because ${S(c.l)}⁺ = ${S(c.cl.set)}</p>${clSteps(c.cl)}`).join('')}</div>`;
    if (a.closures.length) h += `<div class="db-sec"><h4>Closures</h4>${a.closures.map(c => `<p><b>${S(c.X)}⁺ = ${S(c.set)}</b></p>${clSteps(c)}`).join('')}</div>`;
    h += `<div class="db-sec"><h4>Candidate keys</h4><ul class="db-lines">${a.keyNotes.map(n => `<li>${esc(n)}</li>`).join('')}<li>keys (minimal sets whose closure is everything): <b>${a.keys.map(S).join(', ')}</b></li><li>prime attributes (in some key): ${S(a.nf.prime)}</li></ul>
      <details><summary>Closure of every left side</summary>${a.lhsClosures.map(c => `<p>${S(c.X)}⁺ = ${S(c.set)}${c.set.size === o.length ? ' <b>(superkey)</b>' : ''}</p>`).join('')}</details></div>`;
    const viol = (list, what) => list.length ? `<ul class="db-lines bad">${list.map(v => `<li>${FD(v.f)}: ${esc(v.why)}</li>`).join('')}</ul>` : `<p class="db-ok">✓ ${what}</p>`;
    h += `<div class="db-sec"><h4>Normal forms</h4><p class="db-note">2NF: no non-key attribute depends on part of a key. 3NF: for every X → A, X is a superkey or A is in a key. BCNF: for every X → A, X is a superkey.</p>
      <h5>2NF</h5>${viol(a.nf.v2, 'no partial dependencies')}<h5>3NF</h5>${viol(a.nf.v3, 'every dependency has a superkey on the left or a key attribute on the right')}<h5>BCNF</h5>${viol(a.nf.vB, 'every left side is a superkey')}</div>`;
    h += `<div class="db-sec"><h4>Minimal cover</h4><ol class="db-lines">${a.cover.steps.map(s => `<li>${esc(s.text)}</li>`).join('')}</ol><p><b>${a.cover.cover.map(FD).join(', ') || '∅'}</b></p>${a.cover.grouped.length < a.cover.cover.length ? `<p class="db-note">Grouped by left side: ${a.cover.grouped.map(FD).join(', ')}</p>` : ''}</div>`;
    h += `<div class="db-sec"><h4>BCNF decomposition</h4><ol class="db-lines">${a.bcnf.steps.map(s => `<li>${esc(s.text)}</li>`).join('')}</ol>${parts(a.bcnf.parts, a.bcnf)}</div>`;
    h += `<div class="db-sec"><h4>3NF synthesis</h4><ol class="db-lines">${a.s3nf.steps.map(s => `<li>${esc(s.text)}</li>`).join('')}</ol>${parts(a.s3nf.parts, a.s3nf)}</div>`;
    if (a.decomp) { const d = a.decomp; h += `<div class="db-sec"><h4>Your decomposition</h4><p class="db-parts">${d.parts.map(p => `<span>(${S(p)})</span>`).join(' ')}</p>${d.missing.length ? `<p class="db-err">Attributes in no part: ${esc(d.missing.join(', '))}</p>` : ''}
      <p class="db-note">${d.chase.ok ? '✓ lossless: the chase produced a row of all a' : '✗ lossy: no row became all a, so joining the parts can create rows that were never there'} · ${d.preserve.ok ? '✓ keeps every dependency' : '✗ loses ' + d.preserve.lost.map(esc).join(', ')}</p>
      <details${d.chase.ok ? '' : ' open'}><summary>The chase, step by step</summary>${d.chase.steps.map(s => `<p class="db-note">${esc(s.text)}</p>${table(o, s.table, { cell: v => v === 'a' ? '<b>a</b>' : `<span class="muted">${esc(v)}</span>` })}`).join('')}</details></div>`; }
    return h;
  }

  /* ---------- events ---------- */
  view.addEventListener('click', e => {
    const t = e.target.closest('[data-tab]'); if (t) { state.tab = t.dataset.tab; app.save(); render(); return; }
    const ot = e.target.closest('[data-out]'); if (ot) { setOut(ot.dataset.out); return; }
    const sq = e.target.closest('[data-sq]'); if (sq) { sel.sqlQ = +sq.dataset.sq; sel.sqlStep = R.sql.results[sel.sqlQ].steps.length - 1; if (sq.dataset.act === 'tocost') { toCost(R.sql.results[sel.sqlQ]); return; } setOut(sq.dataset.go || out()); return; }
    const stp = e.target.closest('[data-step]'); if (stp) { sel.sqlStep = +stp.dataset.step; renderOut(); return; }
    const cs = e.target.closest('[data-cstep]'); if (cs) { sel.cyStep = +cs.dataset.cstep; renderOut(); return; }
    const cq = e.target.closest('[data-cq]'); if (cq) { sel.cyQ = +cq.dataset.cq; sel.cyStep = -1; setOut('steps'); return; }
    const cr = e.target.closest('[data-crow]'); if (cr) { sel.cyRow = sel.cyRow === cr.dataset.crow ? -1 : cr.dataset.crow; renderOut(); return; }
    const ms = e.target.closest('[data-ms]'); if (ms) { const [i, j] = ms.dataset.ms.split(':').map(Number); sel.mongoStage[i] = j; renderOut(); return; }
    const xs = e.target.closest('[data-xs]'); if (xs) { sel.xmlStep = sel.xmlStep === +xs.dataset.xs ? -1 : +xs.dataset.xs; renderOut(); return; }
    const cn = e.target.closest('[data-cn]'); if (cn) { sel.costNode = +cn.dataset.cn; renderOut(); return; }
    const clr = e.target.closest('[data-clear]'); if (clr) { clearField(clr.dataset.clear); return; }
    const b = e.target.closest('[data-act]'); if (!b) return; const act = b.dataset.act;
    if (act === 'run') { syncFields(); runTab(); }
    else if (act === 'rebuild') { rebuild(); }
    else if (act === 'sprev' || act === 'snext') { sel.sqlStep += act === 'snext' ? 1 : -1; renderOut(); }
    else if (act === 'cprev' || act === 'cnext') { const q = sel.cyQ != null && R.cypher.results[sel.cyQ]?.steps ? R.cypher.results[sel.cyQ] : [...R.cypher.results].reverse().find(x => x.kind === 'rows'); const n = q ? q.steps.length : 0; const k = sel.cyStep >= 0 ? sel.cyStep : n - 1; sel.cyStep = Math.max(0, Math.min(n - 1, k + (act === 'cnext' ? 1 : -1))); renderOut(); }
    else if (act === 'mview') { state.mongo.view = b.dataset.v; app.save(); renderOut(); }
    else if (act === 'costalt') { sel.costAlt = !sel.costAlt; sel.costNode = null; renderOut(); }
    else if (act === 'measure') { measure(); }
  });
  view.addEventListener('change', e => {
    const a = e.target.dataset.act;
    if (a === 'keep') { const t = tab(); state[t].keep = !e.target.checked; delete K[t]; app.save(); render(); if (!state[t].keep) runTab(); return; }
    const imp = e.target.dataset.import; if (imp && e.target.files && e.target.files[0]) { importFile(imp, e.target.files[0]); e.target.value = ''; return; }
    if (a === 'mat') { state.cost.materialize = e.target.checked; app.save(); runTab(); }
    if (a === 'form') { (state.cost.forms = state.cost.forms || {}).pick = e.target.value; app.save(); renderOut(); }
  });
  view.addEventListener('input', e => {
    const ta = e.target.closest('textarea.db-ta'); if (ta) { state[tab()][ta.dataset.f] = ta.value; paint(ta); app.save(); if (state[tab()].keep && ta.dataset.f === SETUP[tab()] && K[tab()]) { const rb = edit.querySelector('[data-act="rebuild"]'); const st = K[tab()].src !== ta.value; if (!rb || rb.classList.contains('primary') !== st) refreshHead(); } return; }
    const fv = e.target.dataset.fv; if (fv) { const fs = state.cost.forms = state.cost.forms || {}; fs[(fs.pick || 'bnlj') + '.' + fv] = e.target.value; app.save();
      const k = fs.pick || 'bnlj'; const f = FORMS.find(x => x[0] === k); const box = res.querySelector('.db-fout'); if (!f || !box) return;
      const vals = Object.fromEntries(f[2].map(([n, , d]) => [n, Number(fs[k + '.' + n] ?? d)])); const S = R.cost.S;
      try { const r = f[3](vals); box.innerHTML = `<ul class="db-lines">${r.text.map(l => `<li>${esc(l)}</li>`).join('')}</ul>${r.tr != null ? `<p class="db-note">time = ${fmt(r.tr)}·${S.tT} + ${fmt(r.sk)}·${S.tS} = <b>${fmt(r.tr * S.tT + r.sk * S.tS)} ms</b></p>` : ''}`; } catch (er) { box.innerHTML = errBox(er.message); } }
  });
  view.addEventListener('keydown', e => {
    const ta = e.target.closest('textarea.db-ta');
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); syncFields(); runTab(); return; }
    if (ta && e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText('  ', s, ta.selectionEnd, 'end'); state[tab()][ta.dataset.f] = ta.value; paint(ta); app.save(); }
    if (ta || ['INPUT', 'SELECT'].includes(e.target.tagName)) e.stopPropagation();   // typing never triggers the app's shortcuts
  });
  side.addEventListener('click', e => {
    const ex = e.target.closest('[data-ex]'); const t = tab();
    if (ex) { const list = { sql: EX.SQL_EXAMPLES, cost: EX.COST_EXAMPLES, mongo: EX.MONGO_EXAMPLES, cypher: EX.CYPHER_EXAMPLES, xml: EX.XML_EXAMPLES, norm: EX.NORM_EXAMPLES }[t]; const x = list[+ex.dataset.ex];
      if (t === 'norm') state.norm.text = x.t; else state[t].query = x.q; app.save(); render(); runTab(); return; }
    const ins = e.target.closest('[data-ins]'); if (ins) { const f = t === 'norm' ? 'text' : 'query'; const ta = edit.querySelector(`textarea[data-f="${f}"]`); if (!ta) return;
      const s = ta.selectionStart, txt = ins.dataset.ins; ta.focus(); ta.setRangeText(txt, s, ta.selectionEnd, 'end'); state[t][f] = ta.value; paint(ta); app.save(); return; }
    const b = e.target.closest('[data-act="reset"]'); if (b) { const d = DEFAULTS[t]; for (const [k, v] of Object.entries(d)) if (k !== 'query') state[t][k] = v; if (t === 'norm') state.norm.text = d.text; delete K[t]; app.save(); render(); runTab(); app.toast('Example data restored'); }
  });
  async function importFile(f, file) { const t = tab(); let text; try { text = await file.text(); } catch (e) { app.toast('Could not read ' + file.name); return; }
    text = text.replace(/\r\n?/g, '\n');
    if (text.length > BIG) { Object.defineProperty(state[t], f, { value: text, writable: true, enumerable: false, configurable: true });   // left out of the saved state
      app.toast(`${file.name}: ${(text.length / 1e6).toFixed(1)} MB, too big to keep in the browser: it is here until you reload`); }
    else { delete state[t][f]; state[t][f] = text; app.toast(`${file.name} imported`); }
    app.save(); render();
    if (f === SETUP[t] && state[t].keep) { delete K[t]; } }
  // empty an editor the way typing would, so the browser's undo can bring the text back
  function clearField(f) { const ta = edit.querySelector(`textarea[data-f="${f}"]`); if (!ta || !ta.value) return;
    ta.focus(); ta.select(); document.execCommand('delete'); if (ta.value) { ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); }
    app.toast('Cleared: ⌘/Ctrl + Z brings it back'); }
  // after a run in keep mode: the header's Rebuild button may change
  function refreshHead() { const f = SETUP[tab()]; const h = edit.querySelector(`.db-ed[data-f="${f}"] .db-edh`); if (!h) return; h.querySelectorAll('[data-clear],.db-imp,.db-keep,[data-act="rebuild"]').forEach(x => x.remove()); h.querySelector('small,.db-sp').insertAdjacentHTML('afterend', edhExtra(f)); }
  function syncFields() { edit.querySelectorAll('textarea.db-ta').forEach(ta => state[tab()][ta.dataset.f] = ta.value); app.save(); }
  function measure() {
    const db = new Database(); const r = db.run(state.sql.setup); const err = r.find(x => x.kind === 'error'); if (err) { app.toast('The SQL tab\'s tables have an error: ' + err.msg); return; }
    const scale = Number(prompt0()) || 1; state.cost.stats = statsText(db, scale); state.cost.scale = scale; app.save(); render(); runTab(); app.toast(`Statistics measured from the SQL tables${scale !== 1 ? `, every table × ${scale}` : ''}`);
  }
  // how much bigger than the example data: real costs only show with real sizes
  const prompt0 = () => state.cost.scale || 1000;
  function toCost(q) { state.cost.query = q.text.replace(/;\s*$/, ''); const db = R.sql.db; state.cost.stats = statsText(db, state.cost.scale || 1000); state.tab = 'cost'; app.save(); render(); app.toast(`Statistics measured from the SQL tables, every table × ${state.cost.scale || 1000} (change "rows" to try other sizes)`); }

  render();
  return {
    show() { render(); },
    key(e) {   // ← → step through Steps when focus is not in an editor
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey) return false;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
      const d = e.key === 'ArrowRight' ? 1 : -1;
      if (tab() === 'sql' && out() === 'steps' && R.sql?.results[sel.sqlQ]) { const n = R.sql.results[sel.sqlQ].steps.length; sel.sqlStep = Math.max(0, Math.min(n - 1, sel.sqlStep + d)); renderOut(); e.preventDefault(); return true; }
      if (tab() === 'cypher' && out() === 'steps') { view.querySelector(`[data-act="${d > 0 ? 'cnext' : 'cprev'}"]`)?.click(); e.preventDefault(); return true; }
      return false;
    },
  };
}
