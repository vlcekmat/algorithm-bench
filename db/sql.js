// A small SQL database that runs in the browser (and in node, for tests).
// It parses a useful subset of SQL, runs it on in-memory tables and records every operator of the plan
// (scan, join, filter, group, project, sort...) with its output, so a query can be stepped through.
//
//   const db = new Database();
//   const results = db.run(scriptText);     // one result per statement: {kind:'rows'|'ok'|'error', ...}
//
// Supported: CREATE TABLE (PRIMARY KEY, NOT NULL, UNIQUE, CHECK, REFERENCES ... ON DELETE CASCADE / SET NULL),
// CREATE INDEX, CREATE VIEW, DROP, INSERT (VALUES / SELECT), UPDATE, DELETE, EXPLAIN, and SELECT with
// DISTINCT, joins (inner, left, right, full, cross, natural, USING), WHERE, GROUP BY, HAVING, ORDER BY,
// LIMIT / OFFSET / FETCH FIRST, UNION / INTERSECT / EXCEPT, WITH (and WITH RECURSIVE), subqueries
// (IN, EXISTS, ANY / ALL, scalar, correlated, in FROM), CASE, CAST, LIKE, BETWEEN and common functions.

export class SqlError extends Error {}
const fail = (m) => { throw new SqlError(m); };

/* ---------------- tokens ---------------- */
// longest first: the first one that matches wins
const OPS = ['::', '->>', '->', '!~*', '~*', '!~', '<=', '>=', '<>', '!=', '||', '<<', '>>', '=', '<', '>', '+', '-', '*', '/', '%', '(', ')', ',', '.', ';', '~', '^', '&', '|'];
export function tokenize(src) {
  const out = []; let i = 0; const n = src.length;
  // a quoted text from i (at the quote); E'...' understands backslash escapes
  const quoted = (esc) => { let s = ''; i++;
    for (;;) { if (i >= n) fail('A text value is missing its closing quote \'');
      if (esc && src[i] === '\\') { const x = src[i + 1]; s += x === 'n' ? '\n' : x === 't' ? '\t' : x === 'r' ? '\r' : x; i += 2; continue; }
      if (src[i] === "'") { if (src[i + 1] === "'") { s += "'"; i += 2; continue; } i++; break; } s += src[i++]; }
    return s; };
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && src[i + 1] === '-') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    const pos = i;
    if (c === "'") { out.push({ t: 'str', v: quoted(false), pos }); continue; }
    // E'escapes', N'national', X'hex', B'bits'
    if (/[EeNnXxBb]/.test(c) && src[i + 1] === "'") { const k = c.toUpperCase(); i++; const s = quoted(k === 'E');
      if (k === 'X') { if (!/^[0-9a-fA-F]*$/.test(s)) fail(`X'${s}' is not hexadecimal`); out.push({ t: 'num', v: parseInt(s || '0', 16), raw: `X'${s}'`, pos }); }
      else if (k === 'B') { if (!/^[01]*$/.test(s)) fail(`B'${s}' is not binary`); out.push({ t: 'num', v: parseInt(s || '0', 2), raw: `B'${s}'`, pos }); }
      else out.push({ t: 'str', v: s, pos }); continue; }
    // $$ body $$ or $tag$ body $tag$ (function bodies); $1 is a parameter
    if (c === '$') { const m = /^\$([A-Za-z_]\w*)?\$/.exec(src.slice(i));
      if (m) { const e = src.indexOf(m[0], i + m[0].length); if (e < 0) fail(`${m[0]} is missing its closing ${m[0]}`); out.push({ t: 'str', v: src.slice(i + m[0].length, e), pos, dollar: true }); i = e + m[0].length; continue; }
      const p = /^\$\d+/.exec(src.slice(i)); if (p) { out.push({ t: 'id', v: p[0], u: p[0], pos }); i += p[0].length; continue; } }
    if (c === '0' && /[xX]/.test(src[i + 1]) && /[0-9a-fA-F]/.test(src[i + 2] || '')) { const m = /^0[xX][0-9a-fA-F]+/.exec(src.slice(i)); out.push({ t: 'num', v: parseInt(m[0].slice(2), 16), raw: m[0], pos }); i += m[0].length; continue; }
    if (c === '"' || c === '`' || c === '[') { const close = c === '[' ? ']' : c; const e = src.indexOf(close, i + 1); if (e < 0) fail('A quoted name is missing its closing ' + close);
      out.push({ t: 'id', v: src.slice(i + 1, e), q: true, pos }); i = e + 1; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) { const m = /^(\d*\.?\d+(?:[eE][-+]?\d+)?|\d+\.)/.exec(src.slice(i)); out.push({ t: 'num', v: Number(m[0]), raw: m[0], pos }); i += m[0].length; continue; }
    if (/[A-Za-z_À-￿]/.test(c)) { const m = /^[A-Za-z_À-￿][\w$À-￿]*/.exec(src.slice(i)); out.push({ t: 'id', v: m[0], u: m[0].toUpperCase(), pos }); i += m[0].length; continue; }
    const op = OPS.find(o => src.startsWith(o, i)); if (!op) fail(`Unexpected character "${c}"`);
    out.push({ t: 'op', v: op === '!=' ? '<>' : op, pos }); i += op.length;
  }
  out.push({ t: 'eof', pos: n });
  return out;
}

// words that end an expression or a table, so they are never taken as an alias
const RESERVED = new Set(('SELECT FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET FETCH UNION INTERSECT EXCEPT MINUS JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL ON USING AND OR NOT AS ' +
  'IN IS NULL LIKE ILIKE SIMILAR REGEXP RLIKE BETWEEN CASE WHEN THEN ELSE END EXISTS ALL ANY SOME DISTINCT ASC DESC INTO VALUES SET WITH RECURSIVE NULLS FIRST LAST WINDOW OVER RETURNING LATERAL ESCAPE FOR DEFAULT COLLATE').split(' '));
export const AGGS = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'GROUP_CONCAT', 'STRING_AGG', 'LISTAGG', 'ARRAY_AGG', 'JSON_AGG', 'JSONB_AGG', 'JSON_ARRAYAGG', 'JSON_OBJECT_AGG', 'JSON_OBJECTAGG',
  'BOOL_AND', 'BOOL_OR', 'EVERY', 'ANY_VALUE', 'STDDEV', 'STDDEV_SAMP', 'STDDEV_POP', 'VARIANCE', 'VAR_SAMP', 'VAR_POP', 'MEDIAN', 'PERCENTILE_CONT', 'PERCENTILE_DISC', 'MODE',
  'COUNT_IF', 'PRODUCT', 'CORR', 'COVAR_POP', 'COVAR_SAMP', 'REGR_SLOPE', 'REGR_INTERCEPT', 'REGR_COUNT', 'REGR_R2', 'BIT_AND', 'BIT_OR', 'BIT_XOR']);
// functions that only work with OVER (...)
export const WINFNS = new Set(['ROW_NUMBER', 'RANK', 'DENSE_RANK', 'PERCENT_RANK', 'CUME_DIST', 'NTILE', 'LAG', 'LEAD', 'FIRST_VALUE', 'LAST_VALUE', 'NTH_VALUE']);

/* ---------------- parser ---------------- */
class Parser {
  constructor(src) { this.src = src; this.t = tokenize(src); this.i = 0; }
  peek(k = 0) { return this.t[Math.min(this.i + k, this.t.length - 1)]; }
  next() { const t = this.t[this.i]; if (this.i < this.t.length - 1) this.i++; return t; }
  isKw(...w) { const t = this.peek(); return t.t === 'id' && !t.q && w.includes(t.u); }
  isKwAt(k, ...w) { const t = this.peek(k); return t && t.t === 'id' && !t.q && w.includes(t.u); }
  eatKw(...w) { if (this.isKw(...w)) return this.next().u; return null; }
  kw(w) { if (!this.eatKw(w)) this.err(`expected ${w}`); }
  isOp(o) { const t = this.peek(); return t.t === 'op' && t.v === o; }
  eatOp(o) { if (this.isOp(o)) { this.i++; return true; } return false; }
  op(o) { if (!this.eatOp(o)) this.err(`expected "${o}"`); }
  err(m) { const t = this.peek(); const line = this.src.slice(0, t.pos).split('\n').length;
    const near = t.t === 'eof' ? 'the end' : `"${this.src.slice(t.pos, t.pos + 18).split('\n')[0]}"`; fail(`Line ${line}: ${m}, near ${near}`); }
  ident(what = 'a name') { const t = this.peek(); if (t.t !== 'id' || (!t.q && RESERVED.has(t.u) && !['FIRST', 'LAST'].includes(t.u))) this.err(`expected ${what}`); this.i++; return t.v; }
  alias() { if (this.eatKw('AS')) return this.ident('an alias'); const t = this.peek(); if (t.t === 'id' && (t.q || !RESERVED.has(t.u))) { this.i++; return t.v; } return null; }
  // a name that may carry a schema in front: public.emp is emp
  qname(what = 'a name') { let n = this.ident(what); this.schema = null; if (this.isOp('.') && this.peek(1).t === 'id') { this.i++; this.schema = n; n = this.ident(what); } return n; }
  nameList() { this.op('('); const a = this.identList(); this.op(')'); return a; }
  identList() { const a = [this.ident('a column')]; while (this.eatOp(',')) a.push(this.ident('a column')); return a; }
  skipTo() { while (!this.isOp(';') && this.peek().t !== 'eof') this.next(); }
  ifNotExists() { if (this.isKw('IF') && this.isKwAt(1, 'NOT')) { this.i += 2; this.kw('EXISTS'); return true; } return false; }
  ifExists() { if (this.isKw('IF') && this.isKwAt(1, 'EXISTS')) { this.i += 2; return true; } return false; }
  signedNum() { const neg = this.eatOp('-'); this.eatOp('+'); const t = this.next(); if (t.t !== 'num') { this.i--; this.err('expected a number'); } return neg ? -t.v : t.v; }
  dflt() { return this.isKw('DEFAULT') ? (this.next(), { k: 'default' }) : this.expr(); }
  // a type: INT, VARCHAR(20), DECIMAL(10,2), DOUBLE PRECISION, CHARACTER VARYING(5), TIMESTAMP WITH TIME ZONE, ENUM('a','b')
  typeName() {
    const t = this.peek(); if (t.t !== 'id') this.err('expected a type'); this.i++;
    let type = t.v.toUpperCase(), enumVals = null;
    if (type === 'DOUBLE') this.eatKw('PRECISION');
    if (['CHARACTER', 'CHAR', 'NATIONAL', 'NCHAR'].includes(type)) { if (type === 'NATIONAL') this.eatKw('CHARACTER', 'CHAR'); type = this.eatKw('VARYING') ? 'VARCHAR' : 'CHAR'; }
    if (this.eatOp('(')) { const a = []; if (!this.isOp(')')) do { const x = this.next(); if (x.t === 'eof') this.err('expected ")"'); a.push(x.t === 'str' ? x.v : x.raw ?? x.v); } while (this.eatOp(','));
      this.op(')'); if (type === 'ENUM' || type === 'SET') enumVals = a.map(String); else type += '(' + a.join(',') + ')'; }
    if (/^(TIMESTAMP|TIME)/.test(type) && this.isKw('WITH', 'WITHOUT') && this.isKwAt(1, 'TIME')) { const w = this.next().u; this.i++; this.kw('ZONE'); if (w === 'WITH') type = type.replace(/^(TIMESTAMP|TIME)/, '$1TZ'); }
    this.eatKw('UNSIGNED', 'SIGNED');
    return { type, enumVals };
  }

  script() {
    const out = [];
    while (this.peek().t !== 'eof') {
      if (this.eatOp(';')) continue;
      const start = this.peek().pos; const st = this.statement(); const end = this.peek().pos;
      st.text = this.src.slice(start, end).trim(); out.push(st);
      if (!this.eatOp(';') && this.peek().t !== 'eof') this.err('expected ";" between statements');
    }
    return out;
  }
  // statements up to END (trigger and function bodies)
  block() { const body = [];
    while (!this.eatKw('END')) { if (this.eatOp(';')) continue; if (this.peek().t === 'eof') this.err('expected END');
      const s0 = this.peek().pos; const s = this.statement(); s.text = this.src.slice(s0, this.peek().pos).trim(); body.push(s); }
    return body; }
  statement() {
    if (this.isKw('WITH')) { const save = this.i; this.next(); const recursive = !!this.eatKw('RECURSIVE'); const withs = this.withList();
      if (this.isKw('INSERT', 'UPDATE', 'DELETE', 'MERGE')) { const st = this.statement(); st.withs = withs; st.recursive = recursive; return st; }
      this.i = save; }
    if (this.isKw('SELECT', 'WITH', 'VALUES', 'TABLE') || this.isOp('(')) return { type: 'query', q: this.query() };
    const w = this.peek().t === 'id' && !this.peek().q ? this.peek().u : '';
    switch (w) {
      case 'EXPLAIN': { this.next(); let analyze = false;
        if (this.isOp('(') && this.isKwAt(1, 'ANALYZE', 'ANALYSE', 'VERBOSE', 'COSTS', 'FORMAT', 'BUFFERS', 'TIMING', 'SUMMARY')) { this.next(); while (!this.eatOp(')')) { if (this.eatKw('ANALYZE', 'ANALYSE')) { analyze = !this.eatKw('FALSE', 'OFF'); continue; } if (this.peek().t === 'eof') this.err('expected ")"'); this.next(); } }
        if (this.eatKw('ANALYZE', 'ANALYSE')) analyze = true; this.eatKw('VERBOSE'); if (this.eatKw('QUERY')) this.kw('PLAN'); this.eatKw('PLAN'); this.eatKw('FOR');
        return { type: 'explain', q: this.query(), analyze }; }
      case 'CREATE': this.next(); return this.create();
      case 'DROP': this.next(); return this.drop();
      case 'ALTER': this.next(); return this.alter();
      case 'INSERT': case 'REPLACE': return this.insert();
      case 'UPDATE': this.next(); return this.update();
      case 'DELETE': this.next(); return this.del();
      case 'MERGE': this.next(); return this.merge();
      case 'TRUNCATE': { this.next(); this.eatKw('TABLE'); this.eatKw('ONLY'); const tables = [this.qname('a table')]; while (this.eatOp(',')) tables.push(this.qname('a table'));
        let restart = false; if (this.eatKw('RESTART')) { this.kw('IDENTITY'); restart = true; } else if (this.eatKw('CONTINUE')) this.kw('IDENTITY');
        const cascade = this.eatKw('CASCADE') === 'CASCADE'; this.eatKw('RESTRICT'); return { type: 'truncate', tables, restart, cascade }; }
      case 'BEGIN': case 'START': { this.next(); if (w === 'START') this.kw('TRANSACTION'); else this.eatKw('TRANSACTION', 'WORK', 'DEFERRED', 'IMMEDIATE', 'EXCLUSIVE'); this.skipTo(); return { type: 'tx', op: 'begin' }; }
      case 'COMMIT': case 'END': { this.next(); this.eatKw('TRANSACTION', 'WORK'); return { type: 'tx', op: 'commit' }; }
      case 'ROLLBACK': case 'ABORT': { this.next(); this.eatKw('TRANSACTION', 'WORK');
        if (this.eatKw('TO')) { this.eatKw('SAVEPOINT'); return { type: 'tx', op: 'rollbackTo', name: this.ident('a savepoint') }; } return { type: 'tx', op: 'rollback' }; }
      case 'SAVEPOINT': this.next(); return { type: 'tx', op: 'savepoint', name: this.ident('a savepoint') };
      case 'RELEASE': this.next(); this.eatKw('SAVEPOINT'); return { type: 'tx', op: 'release', name: this.ident('a savepoint') };
      case 'SHOW': { this.next();
        if (this.eatKw('TABLES')) return { type: 'show', what: 'tables' };
        if (this.eatKw('COLUMNS', 'FIELDS')) { this.eatKw('FROM', 'IN'); return { type: 'describe', table: this.qname('a table') }; }
        if (this.eatKw('INDEXES', 'INDEX', 'KEYS')) { this.eatKw('FROM', 'IN'); return { type: 'show', what: 'indexes', table: this.qname('a table') }; }
        if (this.eatKw('CREATE')) { this.kw('TABLE'); return { type: 'show', what: 'create', table: this.qname('a table') }; }
        this.skipTo(); return { type: 'noop', msg: 'Nothing to show for that (try SHOW TABLES, SHOW COLUMNS FROM t, SHOW CREATE TABLE t)' }; }
      case 'DESCRIBE': case 'DESC': this.next(); return { type: 'describe', table: this.qname('a table') };
      case 'REFRESH': { this.next(); this.kw('MATERIALIZED'); this.kw('VIEW'); this.eatKw('CONCURRENTLY'); const name = this.qname(); if (this.eatKw('WITH')) { this.eatKw('NO'); this.kw('DATA'); } return { type: 'refresh', name }; }
      case 'CALL': { this.next(); const f = this.primary(); if (f.k !== 'fn') this.err('expected a procedure call'); return { type: 'call', f }; }
      case 'GRANT': case 'REVOKE': case 'SET': case 'USE': case 'ANALYZE': case 'VACUUM': case 'COMMENT': case 'LOCK': case 'PRAGMA': case 'RESET': case 'DISCARD': case 'CHECKPOINT': case 'REINDEX': case 'CLUSTER':
        this.next(); this.skipTo(); return { type: 'noop', msg: { GRANT: 'GRANT noted (there are no users here, so every privilege is yours)', REVOKE: 'REVOKE noted (there are no users here)', SET: 'Setting noted', USE: 'There is one database here' }[w] || `${w}: nothing to do here` };
    }
    this.err('expected a statement (SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP...)');
  }
  withList() { const withs = [];
    do { const name = this.ident('a name for the WITH query'); const cols = this.isOp('(') ? this.nameList() : null; this.kw('AS'); if (this.eatKw('NOT')) this.kw('MATERIALIZED'); else this.eatKw('MATERIALIZED');
      this.op('('); const q = this.query(); this.op(')');
      if (this.isKw('SEARCH', 'CYCLE')) this.err('SEARCH / CYCLE clauses are not supported: stop the recursion with a WHERE');
      withs.push({ name, cols, q }); } while (this.eatOp(','));
    return withs; }

  create() {
    const orReplace = !!(this.eatKw('OR') && (this.kw('REPLACE'), true));
    this.eatKw('GLOBAL', 'LOCAL'); this.eatKw('TEMPORARY', 'TEMP'); this.eatKw('UNLOGGED');
    const unique = !!this.eatKw('UNIQUE');
    if (this.eatKw('TABLE')) return this.createTable();
    if (this.eatKw('INDEX')) { this.eatKw('CONCURRENTLY'); const ifNot = this.ifNotExists(); const name = this.isKw('ON') ? null : this.ident(); this.kw('ON'); this.eatKw('ONLY'); const table = this.qname('a table'); let using = null;
      if (this.eatKw('USING')) using = this.ident().toLowerCase();
      this.op('('); const cols = [];
      do { if (this.peek().t === 'id' && (this.peek(1).v === ',' || this.peek(1).v === ')' || this.isKwAt(1, 'ASC', 'DESC', 'NULLS', 'COLLATE'))) cols.push(this.ident('a column')); else cols.push({ e: this.expr() });
        this.eatKw('ASC', 'DESC'); if (this.eatKw('NULLS')) this.eatKw('FIRST', 'LAST'); } while (this.eatOp(','));
      this.op(')'); if (!using && this.eatKw('USING')) using = this.ident().toLowerCase(); if (this.eatKw('INCLUDE')) this.nameList();
      const where = this.eatKw('WHERE') ? this.expr() : null;
      return { type: 'createIndex', name: name || `${table}_${cols.map(c => typeof c === 'string' ? c : 'expr').join('_')}_idx`, table, cols, unique, using: using || 'btree', ifNot, where }; }
    const mat = !!this.eatKw('MATERIALIZED'); this.eatKw('RECURSIVE');
    if (this.eatKw('VIEW')) { const ifNot = this.ifNotExists(); const name = this.qname(); const cols = this.isOp('(') ? this.nameList() : null; this.kw('AS'); const q = this.query(); let check = false, data = true;
      if (this.eatKw('WITH')) { if (this.eatKw('NO')) { this.kw('DATA'); data = false; } else if (this.eatKw('DATA')) {} else { this.eatKw('CASCADED', 'LOCAL'); this.kw('CHECK'); this.kw('OPTION'); check = true; } }
      return { type: 'createView', name, cols, q, orReplace, materialized: mat, ifNot, check, data }; }
    if (mat) this.err('expected VIEW');
    if (this.eatKw('SEQUENCE')) { const ifNot = this.ifNotExists(); const name = this.qname(); return { type: 'createSequence', name, ifNot, ...this.seqOptions() }; }
    if (this.eatKw('DOMAIN')) { const name = this.qname(); this.eatKw('AS'); const { type, enumVals } = this.typeName(); const d = { type: 'createDomain', name, base: type, enumVals, notNull: false, def: null, checks: [] };
      for (;;) { if (this.eatKw('CONSTRAINT')) { this.ident(); continue; } if (this.eatKw('NOT')) { this.kw('NULL'); d.notNull = true; continue; } if (this.eatKw('NULL')) continue;
        if (this.eatKw('DEFAULT')) { d.def = this.unary(); continue; } if (this.eatKw('CHECK')) { this.op('('); d.checks.push(this.expr()); this.op(')'); continue; } if (this.eatKw('COLLATE')) { this.ident(); continue; } break; }
      return d; }
    if (this.eatKw('TYPE')) { const name = this.qname(); this.kw('AS');
      if (this.eatKw('ENUM')) { this.op('('); const vals = []; if (!this.isOp(')')) do { const s = this.next(); if (s.t !== 'str') { this.i--; this.err('expected a quoted value'); } vals.push(s.v); } while (this.eatOp(',')); this.op(')'); return { type: 'createType', name, vals }; }
      this.err('only CREATE TYPE ... AS ENUM (...) is supported (use a table or a domain for the rest)'); }
    if (this.eatKw('FUNCTION', 'PROCEDURE')) return this.createFunction(orReplace, this.t[this.i - 1].u);
    if (this.eatKw('TRIGGER')) return this.createTrigger(orReplace);
    if (this.eatKw('ASSERTION')) { const name = this.ident(); this.kw('CHECK'); this.op('('); const e = this.expr(); this.op(')'); return { type: 'createAssertion', name, e }; }
    if (this.eatKw('SCHEMA', 'DATABASE', 'USER', 'ROLE', 'EXTENSION')) { const what = this.t[this.i - 1].u; this.skipTo(); return { type: 'noop', msg: `CREATE ${what} noted (there is one database and no users here)` }; }
    this.err('expected TABLE, VIEW, INDEX, SEQUENCE, DOMAIN, TYPE, FUNCTION, TRIGGER or ASSERTION');
  }
  seqOptions() { const o = {};
    for (;;) {
      if (this.eatKw('START')) { this.eatKw('WITH'); o.start = this.signedNum(); }
      else if (this.eatKw('RESTART')) { o.restart = true; if (this.eatKw('WITH') || this.peek().t === 'num' || this.isOp('-')) o.restartWith = this.signedNum(); }
      else if (this.eatKw('INCREMENT')) { this.eatKw('BY'); o.inc = this.signedNum(); }
      else if (this.eatKw('MINVALUE')) o.min = this.signedNum(); else if (this.eatKw('MAXVALUE')) o.max = this.signedNum();
      else if (this.eatKw('NO')) { const x = this.next().u; if (x === 'CYCLE') o.cycle = false; else if (x === 'MINVALUE') o.min = null; else if (x === 'MAXVALUE') o.max = null; }
      else if (this.eatKw('CYCLE')) o.cycle = true; else if (this.eatKw('CACHE')) this.signedNum(); else if (this.eatKw('AS')) this.typeName();
      else if (this.eatKw('OWNED')) { this.kw('BY'); this.qname(); if (this.eatOp('.')) this.ident(); }
      else break; }
    return o; }
  createTable() {
    const ifNot = this.ifNotExists(); const name = this.qname('a table name');
    if (this.eatKw('AS')) { const paren = this.isOp('(') && this.isKwAt(1, 'SELECT', 'WITH', 'VALUES'); const q = this.query(); let data = true;
      if (this.eatKw('WITH')) { data = !this.eatKw('NO'); this.kw('DATA'); } return { type: 'createTable', name, ifNot, asQuery: q, data, paren }; }
    this.op('(');
    const T = { cols: [], pk: [], uniques: [], fks: [], checks: [], cnames: [] };
    do { this.tableElement(T); } while (this.eatOp(','));
    this.op(')'); this.skipTo();   // ENGINE=..., WITHOUT ROWID, ...
    return { type: 'createTable', name, ifNot, ...T };
  }
  // one item inside CREATE TABLE ( ... ): a table constraint or a column
  tableElement(T) {
    let cname = null; if (this.eatKw('CONSTRAINT')) cname = this.ident('a constraint name');
    if (this.eatKw('PRIMARY')) { this.kw('KEY'); const c = this.nameList(); T.pk.push(...c); T.cnames.push({ name: cname, kind: 'pk', cols: c }); return; }
    if (this.isKw('UNIQUE') && (this.peek(1).v === '(' || this.isKwAt(1, 'KEY', 'INDEX'))) { this.next(); if (this.eatKw('KEY', 'INDEX') && !this.isOp('(')) this.ident(); const c = this.nameList(); T.uniques.push(c); T.cnames.push({ name: cname, kind: 'unique', cols: c }); return; }
    if (this.eatKw('FOREIGN')) { this.kw('KEY'); const c = this.nameList(); const f = { cols: c, ...this.references() }; T.fks.push(f); T.cnames.push({ name: cname, kind: 'fk', ref: f }); return; }
    if (this.eatKw('CHECK')) { this.op('('); const e = this.expr(); this.op(')'); T.checks.push(e); T.cnames.push({ name: cname, kind: 'check', ref: e }); return; }
    if (cname) this.err('expected PRIMARY KEY, UNIQUE, FOREIGN KEY or CHECK after the constraint name');
    T.cols.push(this.colDef(T));
  }
  colDef(T) {
    const cname = this.ident('a column name'); let type = '', enumVals = null;
    if (this.peek().t === 'id' && !this.isKw('PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'REFERENCES', 'CHECK', 'DEFAULT', 'CONSTRAINT', 'GENERATED', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'IDENTITY', 'COLLATE')) ({ type, enumVals } = this.typeName());
    const col = { name: cname, k: cname.toLowerCase(), type, notNull: false, def: null };
    if (enumVals) col.enumVals = enumVals;
    const serial = /^(SMALL|BIG)?SERIAL(2|4|8)?$/.exec(type);
    if (serial) { col.auto = { next: 1, step: 1 }; col.notNull = true; col.type = serial[1] === 'BIG' || serial[2] === '8' ? 'BIGINT' : serial[1] === 'SMALL' || serial[2] === '2' ? 'SMALLINT' : 'INTEGER'; }
    for (;;) {
      let cn = null; if (this.eatKw('CONSTRAINT')) cn = this.ident('a constraint name');
      if (this.eatKw('PRIMARY')) { this.kw('KEY'); this.eatKw('ASC', 'DESC'); T.pk.push(cname); T.cnames.push({ name: cn, kind: 'pk', cols: [cname] }); if (this.eatKw('AUTOINCREMENT', 'AUTO_INCREMENT')) col.auto = { next: 1, step: 1, onNull: true }; continue; }
      if (this.eatKw('NOT')) { this.kw('NULL'); col.notNull = true; continue; }
      if (this.eatKw('NULL')) continue;
      if (this.eatKw('UNIQUE')) { this.eatKw('KEY'); T.uniques.push([cname]); T.cnames.push({ name: cn, kind: 'unique', cols: [cname] }); continue; }
      if (this.eatKw('DEFAULT')) { col.def = this.unary(); continue; }
      if (this.eatKw('CHECK')) { this.op('('); const e = this.expr(); this.op(')'); T.checks.push(e); T.cnames.push({ name: cn, kind: 'check', ref: e }); continue; }
      if (this.isKw('REFERENCES')) { const f = { cols: [cname], ...this.references() }; T.fks.push(f); T.cnames.push({ name: cn, kind: 'fk', ref: f }); continue; }
      if (this.eatKw('AUTOINCREMENT', 'AUTO_INCREMENT')) { col.auto = { next: 1, step: 1, onNull: true }; continue; }
      if (this.eatKw('IDENTITY')) { col.auto = { next: 1, step: 1 }; col.notNull = true; if (this.eatOp('(')) { col.auto.next = this.signedNum(); this.op(','); col.auto.step = this.signedNum(); this.op(')'); } continue; }
      if (this.eatKw('GENERATED')) { let always = false; if (this.eatKw('ALWAYS')) always = true; else { this.kw('BY'); this.kw('DEFAULT'); if (this.eatKw('ON')) this.kw('NULL'); } this.kw('AS');
        if (this.eatKw('IDENTITY')) { col.auto = { next: 1, step: 1, always }; col.notNull = true;
          if (this.eatOp('(')) { const o = this.seqOptions(); this.op(')'); if (o.start != null) col.auto.next = o.start; if (o.inc != null) col.auto.step = o.inc; } continue; }
        this.op('('); col.gen = this.expr(); this.op(')'); this.eatKw('STORED', 'VIRTUAL'); continue; }
      if (this.eatKw('COLLATE')) { this.ident(); continue; }
      if (this.eatKw('COMMENT')) { this.next(); continue; }
      if (this.isKw('ON') && this.isKwAt(1, 'UPDATE')) { this.i += 2; this.unary(); continue; }   // MySQL: ON UPDATE CURRENT_TIMESTAMP
      if (cn) this.err('expected a constraint after the constraint name');
      break;
    }
    return col;
  }
  references() { this.kw('REFERENCES'); const table = this.qname('a table'); const refCols = this.isOp('(') ? this.nameList() : null; let onDelete = 'restrict', onUpdate = 'restrict';
    for (;;) {
      if (this.isKw('ON') && this.isKwAt(1, 'DELETE', 'UPDATE')) { this.next(); const w = this.next().u; let act;
        if (this.eatKw('CASCADE')) act = 'cascade'; else if (this.eatKw('SET')) act = this.eatKw('NULL') ? 'set null' : (this.kw('DEFAULT'), 'set default'); else { if (this.eatKw('NO')) this.kw('ACTION'); else this.kw('RESTRICT'); act = 'restrict'; }
        if (w === 'DELETE') onDelete = act; else onUpdate = act; continue; }
      if (this.eatKw('MATCH')) { this.next(); continue; }
      if (this.eatKw('DEFERRABLE')) continue; if (this.isKw('NOT') && this.isKwAt(1, 'DEFERRABLE')) { this.i += 2; continue; }
      if (this.eatKw('INITIALLY')) { this.next(); continue; }
      break; }
    return { table, refCols, onDelete, onUpdate }; }
  createFunction(orReplace, kind) {
    const name = this.qname('a function name'); this.op('('); const params = [];
    if (!this.isOp(')')) do { this.eatKw('IN', 'OUT', 'INOUT', 'VARIADIC'); let pname = null;
      if (this.peek().t === 'id' && this.peek(1).t === 'id' && !this.isKwAt(1, 'PRECISION', 'VARYING', 'DEFAULT', 'WITH', 'WITHOUT')) pname = this.next().v;
      const { type } = this.typeName(); let def = null; if (this.eatKw('DEFAULT') || this.eatOp('=')) def = this.expr(); params.push({ name: pname, type, def }); } while (this.eatOp(','));
    this.op(')');
    const f = { type: 'createFunction', name, params, orReplace, proc: kind === 'PROCEDURE', returns: null, table: null, setof: false, body: null, bodyExpr: null, bodyStmts: null, lang: 'sql' };
    if (this.eatKw('RETURNS')) { if (this.eatKw('TABLE')) { this.op('('); f.table = []; do { const n = this.ident(); f.table.push({ name: n, type: this.typeName().type }); } while (this.eatOp(',')); this.op(')'); f.setof = true; }
      else { if (this.eatKw('SETOF')) f.setof = true; f.returns = this.typeName().type; } }
    for (;;) {
      if (this.eatKw('LANGUAGE')) { f.lang = this.next().v.toLowerCase(); continue; }
      if (this.eatKw('AS')) { const b = this.next(); if (b.t !== 'str') { this.i--; this.err('expected the body in $$ ... $$ or quotes'); } f.body = b.v; continue; }
      if (this.eatKw('RETURN')) { f.bodyExpr = this.expr(); continue; }
      if (this.eatKw('BEGIN')) { this.eatKw('ATOMIC'); f.bodyStmts = []; while (!this.eatKw('END')) { if (this.eatOp(';')) continue; if (this.peek().t === 'eof') this.err('expected END');
          if (this.eatKw('RETURN')) { f.bodyExpr = this.expr(); continue; } const s0 = this.peek().pos; const s = this.statement(); s.text = this.src.slice(s0, this.peek().pos).trim(); f.bodyStmts.push(s); } continue; }
      if (this.eatKw('IMMUTABLE', 'STABLE', 'VOLATILE', 'STRICT', 'DETERMINISTIC', 'LEAKPROOF', 'PARALLEL', 'SECURITY', 'COST', 'ROWS', 'CALLED', 'RETURNS', 'NO', 'READS', 'MODIFIES', 'CONTAINS', 'SQL', 'DEFINER', 'INVOKER', 'SAFE', 'UNSAFE', 'RESTRICTED', 'NULL', 'INPUT', 'ON', 'DATA', 'NOT')) { if (this.peek().t === 'num') this.next(); continue; }
      break; }
    if (f.body == null && f.bodyExpr == null && !f.bodyStmts) this.err('expected the body: AS $$ ... $$, RETURN ... or BEGIN ATOMIC ... END');
    return f; }
  createTrigger(orReplace) {
    const name = this.qname(); const when = this.eatKw('BEFORE', 'AFTER', 'INSTEAD') || this.err('expected BEFORE, AFTER or INSTEAD OF'); if (when === 'INSTEAD') this.kw('OF');
    const events = []; let ofCols = null;
    do { const ev = this.eatKw('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE') || this.err('expected INSERT, UPDATE or DELETE'); if (ev === 'UPDATE' && this.eatKw('OF')) ofCols = this.identList(); events.push(ev); } while (this.eatKw('OR'));
    this.kw('ON'); const table = this.qname('a table'); let each = 'ROW';
    if (this.eatKw('REFERENCING')) while (this.isKw('OLD', 'NEW')) { this.next(); this.eatKw('TABLE', 'ROW'); this.eatKw('AS'); this.ident(); }
    if (this.eatKw('FOR')) { this.eatKw('EACH'); each = this.eatKw('ROW', 'STATEMENT') || 'ROW'; }
    const cond = this.eatKw('WHEN') ? this.expr() : null;
    const t = { type: 'createTrigger', name, when: when === 'INSTEAD' ? 'instead' : when.toLowerCase(), events, ofCols, table, each, cond, orReplace };
    if (this.eatKw('EXECUTE')) { this.eatKw('FUNCTION', 'PROCEDURE'); t.fn = this.qname(); this.op('('); while (!this.eatOp(')')) { if (this.peek().t === 'eof') this.err('expected ")"'); this.next(); } return t; }
    this.kw('BEGIN'); t.body = this.block(); return t; }
  drop() {
    const mat = !!this.eatKw('MATERIALIZED');
    const what = this.eatKw('TABLE', 'VIEW', 'INDEX', 'SEQUENCE', 'DOMAIN', 'TYPE', 'FUNCTION', 'PROCEDURE', 'TRIGGER', 'ASSERTION', 'SCHEMA', 'DATABASE', 'USER', 'ROLE', 'EXTENSION') || this.err('expected TABLE, VIEW, INDEX, SEQUENCE, TYPE, DOMAIN, FUNCTION or TRIGGER');
    this.eatKw('CONCURRENTLY'); const ifExists = this.ifExists(); const names = [];
    do { names.push(this.qname());
      if (this.isOp('(')) { let d = 0; do { if (this.isOp('(')) d++; else if (this.isOp(')')) d--; this.next(); } while (d > 0 && this.peek().t !== 'eof'); }   // a function's signature
      if (this.eatKw('ON')) this.qname(); } while (this.eatOp(','));
    const cascade = this.eatKw('CASCADE') === 'CASCADE'; this.eatKw('RESTRICT');
    return { type: 'drop', what: mat ? 'MVIEW' : what, name: names[0], names, ifExists, cascade }; }
  alter() {
    if (this.eatKw('SEQUENCE')) { const ifExists = this.ifExists(); const name = this.qname(); return { type: 'alterSequence', name, ifExists, ...this.seqOptions() }; }
    const kind = this.eatKw('TABLE', 'VIEW', 'INDEX', 'MATERIALIZED') || this.err('expected TABLE, VIEW, INDEX or SEQUENCE'); if (kind === 'MATERIALIZED') this.kw('VIEW');
    const ifExists = this.ifExists(); this.eatKw('ONLY'); const table = this.qname('a name');
    if (kind !== 'TABLE') { this.kw('RENAME'); this.kw('TO'); return { type: 'renameObject', kind: kind === 'MATERIALIZED' ? 'VIEW' : kind, name: table, to: this.qname(), ifExists }; }
    const acts = []; do { acts.push(this.alterAction()); } while (this.eatOp(','));
    return { type: 'alter', table, ifExists, acts };
  }
  alterAction() {
    const T0 = () => ({ cols: [], pk: [], uniques: [], fks: [], checks: [], cnames: [] });
    if (this.eatKw('ADD')) {
      if (this.isKw('CONSTRAINT', 'PRIMARY', 'FOREIGN', 'CHECK') || (this.isKw('UNIQUE') && (this.peek(1).v === '(' || this.isKwAt(1, 'KEY', 'INDEX')))) { const T = T0(); this.tableElement(T); return { op: 'addConstraint', T }; }
      this.eatKw('COLUMN'); const ifNot = this.ifNotExists(); const T = T0(); const col = this.colDef(T); return { op: 'addColumn', col, T, ifNot }; }
    if (this.eatKw('DROP')) {
      if (this.eatKw('CONSTRAINT')) { const ifExists = this.ifExists(); const name = this.ident(); this.eatKw('CASCADE', 'RESTRICT'); return { op: 'dropConstraint', name, ifExists }; }
      if (this.eatKw('PRIMARY')) { this.kw('KEY'); return { op: 'dropPk' }; }
      if (this.eatKw('FOREIGN')) { this.kw('KEY'); return { op: 'dropConstraint', name: this.ident() }; }
      if (this.eatKw('INDEX', 'KEY')) { return { op: 'dropIndex', name: this.ident() }; }
      this.eatKw('COLUMN'); const ifExists = this.ifExists(); const name = this.ident('a column'); const cascade = this.eatKw('CASCADE') === 'CASCADE'; this.eatKw('RESTRICT'); return { op: 'dropColumn', name, ifExists, cascade }; }
    if (this.eatKw('RENAME')) {
      if (this.eatKw('TO', 'AS')) return { op: 'renameTable', name: this.qname() };
      if (this.eatKw('CONSTRAINT')) { const from = this.ident(); this.kw('TO'); return { op: 'renameConstraint', from, to: this.ident() }; }
      this.eatKw('COLUMN'); const from = this.ident('a column'); this.kw('TO'); return { op: 'renameColumn', from, to: this.ident('a column') }; }
    const w = this.eatKw('ALTER', 'MODIFY', 'CHANGE');
    if (w === 'MODIFY' || w === 'CHANGE') { this.eatKw('COLUMN'); const from = w === 'CHANGE' ? this.ident('a column') : null; const T = T0(); const col = this.colDef(T); return { op: 'change', from: from || col.name, col, T }; }
    if (w === 'ALTER') { this.eatKw('COLUMN'); const name = this.ident('a column');
      if (this.eatKw('SET')) { if (this.eatKw('DEFAULT')) return { op: 'setDefault', name, e: this.unary() }; if (this.eatKw('NOT')) { this.kw('NULL'); return { op: 'notNull', name, v: true }; } this.kw('DATA'); this.kw('TYPE'); return this.alterType(name); }
      if (this.eatKw('DROP')) { if (this.eatKw('DEFAULT')) return { op: 'setDefault', name, e: null }; if (this.eatKw('IDENTITY')) { this.ifExists(); return { op: 'dropIdentity', name }; } this.kw('NOT'); this.kw('NULL'); return { op: 'notNull', name, v: false }; }
      if (this.eatKw('TYPE')) return this.alterType(name);
      this.err('expected SET DEFAULT, DROP DEFAULT, SET NOT NULL, DROP NOT NULL or TYPE'); }
    this.err('expected ADD, DROP, RENAME, ALTER COLUMN or MODIFY');
  }
  alterType(name) { const { type, enumVals } = this.typeName(); const using = this.eatKw('USING') ? this.expr() : null; return { op: 'type', name, type, enumVals, using }; }
  insert() {
    let mode = null;
    if (this.eatKw('REPLACE')) mode = 'replace';
    else { this.kw('INSERT'); if (this.eatKw('OR')) { const m = this.eatKw('IGNORE', 'REPLACE', 'ABORT', 'FAIL', 'ROLLBACK') || this.err('expected IGNORE or REPLACE'); mode = m === 'IGNORE' || m === 'REPLACE' ? m.toLowerCase() : null; } else if (this.eatKw('IGNORE')) mode = 'ignore'; }
    this.eatKw('INTO');
    const table = this.qname('a table'); const st = { type: 'insert', table, alias: null, cols: null, mode };
    if (this.eatKw('AS')) st.alias = this.ident();
    if (this.isOp('(') && !this.isKwAt(1, 'SELECT', 'WITH', 'VALUES')) st.cols = this.nameList();
    if (this.eatKw('OVERRIDING')) { this.eatKw('SYSTEM', 'USER'); this.kw('VALUE'); st.overriding = true; }
    if (this.eatKw('DEFAULT')) { this.kw('VALUES'); st.defaults = true; st.rows = [[]]; }
    else if (this.eatKw('VALUES', 'VALUE')) { st.rows = []; do { this.op('('); const r = []; if (!this.isOp(')')) do r.push(this.dflt()); while (this.eatOp(',')); this.op(')'); st.rows.push(r); } while (this.eatOp(',')); }
    else if (this.eatKw('SET')) { st.cols = []; const r = []; do { st.cols.push(this.ident('a column')); this.op('='); r.push(this.dflt()); } while (this.eatOp(',')); st.rows = [r]; }
    else st.q = this.query();
    if (this.isKw('ON') && this.isKwAt(1, 'CONFLICT')) { this.i += 2; const c = { target: null, action: 'nothing' };
      if (this.isOp('(')) { c.target = this.nameList(); if (this.eatKw('WHERE')) this.expr(); } else if (this.eatKw('ON')) { this.kw('CONSTRAINT'); c.constraint = this.ident(); }
      this.kw('DO'); if (!this.eatKw('NOTHING')) { this.kw('UPDATE'); this.kw('SET'); c.action = 'update'; c.sets = this.assignments(); c.where = this.eatKw('WHERE') ? this.expr() : null; }
      st.conflict = c; }
    else if (this.isKw('ON') && this.isKwAt(1, 'DUPLICATE')) { this.i += 2; this.kw('KEY'); this.kw('UPDATE'); st.conflict = { target: null, action: 'update', sets: this.assignments() }; }
    st.returning = this.returning();
    return st;
  }
  returning() { if (!this.eatKw('RETURNING')) return null; return this.selectItems(); }
  assignments() { const sets = [];
    do { if (this.eatOp('(')) { const cols = this.identList(); this.op(')'); this.op('='); sets.push({ cols, e: this.expr() }); }
      else { let col = this.ident('a column'); if (this.eatOp('.')) col = this.ident('a column'); this.op('='); sets.push({ col, e: this.dflt() }); } } while (this.eatOp(','));
    return sets; }
  update() { this.eatKw('ONLY'); const table = this.qname('a table'); const alias = this.alias(); this.kw('SET'); const sets = this.assignments();
    const from = this.eatKw('FROM') ? this.fromList() : null; const where = this.eatKw('WHERE') ? this.expr() : null;
    let orderBy = null, limit = null; if (this.eatKw('ORDER')) { this.kw('BY'); orderBy = this.orderList(); } if (this.eatKw('LIMIT')) limit = this.expr();
    return { type: 'update', table, alias, sets, from, where, orderBy, limit, returning: this.returning() }; }
  del() { this.eatKw('FROM'); this.eatKw('ONLY'); const table = this.qname('a table'); const alias = this.alias();
    const using = this.eatKw('USING') ? this.fromList() : null; const where = this.eatKw('WHERE') ? this.expr() : null;
    let orderBy = null, limit = null; if (this.eatKw('ORDER')) { this.kw('BY'); orderBy = this.orderList(); } if (this.eatKw('LIMIT')) limit = this.expr();
    return { type: 'delete', table, alias, using, where, orderBy, limit, returning: this.returning() }; }
  merge() { this.kw('INTO'); const table = this.qname('a table'); const alias = this.alias() || table; this.kw('USING'); const src = this.fromPrimary(); this.kw('ON'); const on = this.expr(); const whens = [];
    while (this.eatKw('WHEN')) { let matched = true, bySource = false;
      if (this.eatKw('NOT')) { matched = false; this.kw('MATCHED'); if (this.eatKw('BY')) bySource = (this.eatKw('SOURCE', 'TARGET') || this.err('expected SOURCE or TARGET')) === 'SOURCE'; } else this.kw('MATCHED');
      const cond = this.eatKw('AND') ? this.expr() : null; this.kw('THEN'); const w = { matched, bySource, cond };
      if (this.eatKw('UPDATE')) { this.kw('SET'); w.act = 'update'; w.sets = this.assignments(); }
      else if (this.eatKw('DELETE')) w.act = 'delete';
      else if (this.eatKw('DO')) { this.kw('NOTHING'); w.act = 'nothing'; }
      else { this.kw('INSERT'); w.act = 'insert'; w.cols = this.isOp('(') ? this.nameList() : null;
        if (this.eatKw('DEFAULT')) { this.kw('VALUES'); w.values = null; } else { this.kw('VALUES'); this.op('('); w.values = []; do w.values.push(this.dflt()); while (this.eatOp(',')); this.op(')'); } }
      whens.push(w); }
    if (!whens.length) this.err('expected WHEN MATCHED or WHEN NOT MATCHED');
    return { type: 'merge', table, alias, src, on, whens, returning: this.returning() }; }

  // query := [WITH ...] setExpr [ORDER BY ...] [LIMIT / OFFSET / FETCH]
  query() {
    let withs = null, recursive = false;
    if (this.eatKw('WITH')) { recursive = !!this.eatKw('RECURSIVE'); withs = this.withList(); }
    let q = this.setExpr();
    if (this.isKw('ORDER') || this.isKw('LIMIT', 'OFFSET', 'FETCH')) {
      if ((q.type === 'select' || q.type === 'values') && (q.orderBy || q.limit != null || q.offset != null)) q = { type: 'select', wrap: q };   // (select ... limit) order by
      if (this.eatKw('ORDER')) { this.kw('BY'); q.orderBy = this.orderList(); }
      this.limitClause(q);
    }
    this.lockClause();
    if (withs) q = { ...q, withs, recursive };
    return q;
  }
  lockClause() {
    while (this.isKw('FOR') && this.isKwAt(1, 'UPDATE', 'SHARE', 'NO', 'KEY')) { this.next(); while (this.eatKw('UPDATE', 'SHARE', 'NO', 'KEY', 'NOWAIT')) {} if (this.eatKw('OF')) this.identList(); if (this.eatKw('SKIP')) this.kw('LOCKED'); this.eatKw('NOWAIT'); }
    if (this.isKw('LOCK') && this.isKwAt(1, 'IN')) { this.i += 2; this.kw('SHARE'); this.kw('MODE'); } }
  limitClause(q) {
    if (this.eatKw('LIMIT')) { if (this.eatKw('ALL')) q.limit = null; else { const a = this.expr(); if (this.eatOp(',')) { q.offset = a; q.limit = this.expr(); } else q.limit = a; } }
    if (this.eatKw('OFFSET')) { q.offset = this.expr(); this.eatKw('ROWS', 'ROW'); }
    if (this.eatKw('FETCH')) { this.eatKw('FIRST', 'NEXT'); q.limit = this.isKw('ROWS', 'ROW') ? { k: 'num', v: 1 } : this.expr(); if (this.eatKw('PERCENT')) q.percent = true; this.eatKw('ROWS', 'ROW');
      if (this.eatKw('WITH')) { this.kw('TIES'); q.ties = true; } else this.kw('ONLY'); }
  }
  orderList() { const a = []; do { const e = this.expr(); const desc = this.eatKw('DESC') === 'DESC'; this.eatKw('ASC'); let nulls = null; if (this.eatKw('NULLS')) nulls = this.eatKw('FIRST', 'LAST'); a.push({ e, desc, nulls }); } while (this.eatOp(',')); return a; }
  // INTERSECT binds tighter than UNION and EXCEPT
  setExpr() {
    let l = this.intersectExpr();
    for (;;) { const op = this.eatKw('UNION', 'EXCEPT', 'MINUS'); if (!op) break;
      const all = this.eatKw('ALL') === 'ALL'; this.eatKw('DISTINCT');
      l = { type: 'setop', op: op === 'MINUS' ? 'EXCEPT' : op, all, left: l, right: this.intersectExpr() }; }
    return l;
  }
  intersectExpr() { let l = this.selectCore(); while (this.eatKw('INTERSECT')) { const all = this.eatKw('ALL') === 'ALL'; this.eatKw('DISTINCT'); l = { type: 'setop', op: 'INTERSECT', all, left: l, right: this.selectCore() }; } return l; }
  selectCore() {
    if (this.isOp('(')) { this.op('('); const q = this.query(); this.op(')'); return q; }
    if (this.eatKw('VALUES')) { const rows = []; do { this.op('('); const r = [this.expr()]; while (this.eatOp(',')) r.push(this.expr()); this.op(')'); rows.push(r); } while (this.eatOp(','));
      return { type: 'values', rows, orderBy: null, limit: null, offset: null }; }
    const q = { type: 'select', distinct: false, items: [], from: null, where: null, groupBy: null, having: null, orderBy: null, limit: null, offset: null };
    if (this.eatKw('TABLE')) { const name = this.qname('a table'); q.items = [{ star: true }]; q.from = { kind: 'table', name, alias: name }; return q; }
    this.kw('SELECT');
    if (this.eatKw('DISTINCT')) { if (this.eatKw('ON')) { this.op('('); q.distinctOn = [this.expr()]; while (this.eatOp(',')) q.distinctOn.push(this.expr()); this.op(')'); } else q.distinct = true; } else this.eatKw('ALL');
    if (this.isKw('TOP') && (this.peek(1).t === 'num' || this.peek(1).v === '(')) { this.next(); q.limit = this.primary(); if (this.eatKw('PERCENT')) q.percent = true; if (this.eatKw('WITH')) { this.kw('TIES'); q.ties = true; } }
    q.items = this.selectItems();
    if (this.eatKw('INTO')) { this.eatKw('TEMPORARY', 'TEMP'); this.eatKw('UNLOGGED'); this.eatKw('TABLE'); q.into = this.qname('a table'); }
    if (this.eatKw('FROM')) q.from = this.fromList();
    if (this.eatKw('WHERE')) q.where = this.expr();
    if (this.eatKw('GROUP')) { this.kw('BY'); this.groupBy(q); }
    if (this.eatKw('HAVING')) q.having = this.expr();
    if (this.eatKw('WINDOW')) { q.windows = {}; do { const n = this.ident('a window name'); this.kw('AS'); q.windows[n.toLowerCase()] = this.windowSpec(); } while (this.eatOp(',')); }
    return q;
  }
  selectItems() { const items = [];
    do { if (this.eatOp('*')) { items.push({ star: true }); continue; }
      const t = this.peek();
      if (t.t === 'id' && this.peek(1).v === '.' && this.peek(2).v === '*') { this.i += 3; items.push({ star: true, table: t.v }); continue; }
      const e = this.expr(); items.push({ e, alias: this.alias() }); } while (this.eatOp(','));
    return items; }
  fromList() { let f = this.fromItem(); while (this.eatOp(',')) f = { kind: 'join', jtype: 'cross', left: f, right: this.fromItem(), comma: true }; return f; }
  // GROUP BY a, b | ROLLUP (...) | CUBE (...) | GROUPING SETS (...): the distinct expressions, and the sets as lists of their indexes
  groupBy(q) {
    this.eatKw('ALL', 'DISTINCT');
    const exprs = []; const idx = e => { const s = exprStr(e); let i = exprs.findIndex(x => exprStr(x) === s); if (i < 0) { exprs.push(e); i = exprs.length - 1; } return i; };
    const parenList = () => { this.op('('); const a = []; if (!this.isOp(')')) do a.push(idx(this.expr())); while (this.eatOp(',')); this.op(')'); return a; };
    const item = () => this.isOp('(') ? parenList() : [idx(this.expr())];
    const element = () => {
      if (this.isKw('ROLLUP', 'CUBE') && this.peek(1).v === '(') { const w = this.next().u; this.op('('); const items = []; do items.push(item()); while (this.eatOp(',')); this.op(')');
        if (w === 'ROLLUP') return items.map((_, n) => items.slice(0, items.length - n).flat()).concat([[]]);
        const out = []; for (let m = (1 << items.length) - 1; m >= 0; m--) out.push(items.filter((_, b) => m & (1 << (items.length - 1 - b))).flat()); return out; }
      if (this.isKw('GROUPING') && this.isKwAt(1, 'SETS')) { this.i += 2; this.op('('); const sets = [];
        do { if (this.isKw('ROLLUP', 'CUBE') || (this.isKw('GROUPING') && this.isKwAt(1, 'SETS'))) sets.push(...element()); else sets.push(item()); } while (this.eatOp(','));
        this.op(')'); return sets; }
      if (this.isOp('(') && this.peek(1).v === ')') { this.i += 2; return [[]]; }
      return [[idx(this.expr())]];
    };
    let sets = [[]], plain = true;
    do { const el = element(); if (el.length !== 1) plain = false; sets = sets.flatMap(s => el.map(x => [...s, ...x])); } while (this.eatOp(','));
    q.groupBy = exprs; if (!plain) q.gsets = sets.map(s => [...new Set(s)]);
  }
  windowSpec() { this.op('('); const w = { base: null, partition: null, order: null, frame: null };
    if (this.peek().t === 'id' && !this.isKw('PARTITION', 'ORDER', 'ROWS', 'RANGE', 'GROUPS')) w.base = this.ident().toLowerCase();
    if (this.eatKw('PARTITION')) { this.kw('BY'); w.partition = [this.expr()]; while (this.eatOp(',')) w.partition.push(this.expr()); }
    if (this.eatKw('ORDER')) { this.kw('BY'); w.order = this.orderList(); }
    const unit = this.eatKw('ROWS', 'RANGE', 'GROUPS');
    if (unit) {
      const bound = () => { if (this.eatKw('UNBOUNDED')) return { k: (this.eatKw('PRECEDING', 'FOLLOWING') || this.err('expected PRECEDING or FOLLOWING')) === 'PRECEDING' ? 'up' : 'uf' };
        if (this.eatKw('CURRENT')) { this.kw('ROW'); return { k: 'cur' }; }
        const e = this.add(); const d = this.eatKw('PRECEDING', 'FOLLOWING') || this.err('expected PRECEDING or FOLLOWING'); return { k: d === 'PRECEDING' ? 'p' : 'f', e }; };
      let start, end; if (this.eatKw('BETWEEN')) { start = bound(); this.kw('AND'); end = bound(); } else { start = bound(); end = { k: 'cur' }; }
      w.frame = { unit, start, end };
      if (this.eatKw('EXCLUDE')) { if (this.eatKw('CURRENT')) { this.kw('ROW'); w.frame.exclude = 'cur'; } else if (this.eatKw('GROUP')) w.frame.exclude = 'group'; else if (this.eatKw('TIES')) w.frame.exclude = 'ties'; else { this.kw('NO'); this.kw('OTHERS'); } } }
    this.op(')'); return w; }
  fromItem() {
    let l = this.fromPrimary();
    for (;;) {
      let jtype = null, natural = false;
      if (this.eatKw('NATURAL')) natural = true;
      if (this.eatKw('CROSS')) { if (this.eatKw('APPLY')) { const r = this.fromPrimary(); r.lateral = true; l = { kind: 'join', jtype: 'cross', left: l, right: r }; continue; }
        this.kw('JOIN'); l = { kind: 'join', jtype: 'cross', left: l, right: this.fromPrimary() }; continue; }
      if (this.isKw('OUTER') && this.isKwAt(1, 'APPLY')) { this.i += 2; const r = this.fromPrimary(); r.lateral = true; l = { kind: 'join', jtype: 'left', left: l, right: r, on: { k: 'bool', v: true } }; continue; }
      if (this.eatKw('JOIN')) jtype = 'inner';
      else if (this.eatKw('INNER')) { this.kw('JOIN'); jtype = 'inner'; }
      else if (this.isKw('LEFT', 'RIGHT', 'FULL')) { jtype = this.next().u.toLowerCase(); this.eatKw('OUTER'); this.kw('JOIN'); }
      else { if (natural) this.err('expected JOIN'); break; }
      const right = this.fromPrimary(); const j = { kind: 'join', jtype, left: l, right, natural };
      if (!natural) { if (this.eatKw('ON')) j.on = this.expr(); else if (this.eatKw('USING')) j.using = this.nameList(); else this.err('expected ON or USING after JOIN'); }
      l = j;
    }
    return l;
  }
  fromPrimary() {
    const lateral = !!this.eatKw('LATERAL');
    if (this.eatOp('(')) {
      if (this.isKw('SELECT', 'WITH', 'VALUES', 'TABLE') || this.isOp('(')) { const q = this.query(); this.op(')'); const alias = this.alias(); if (!alias) this.err('a subquery in FROM needs a name, e.g. (SELECT ...) AS t');
        const cols = this.isOp('(') ? this.nameList() : null; return { kind: 'sub', q, alias, cols, lateral }; }
      const f = this.fromItem(); this.op(')'); return f;
    }
    const at = this.i; let name = this.ident('a table name'), schema = null;
    if (this.isOp('.') && this.peek(1).t === 'id') { this.i++; schema = name; name = this.ident('a table name'); }
    if (this.isOp('(')) {   // a function in FROM: generate_series(1, 5) AS g
      this.i = schema ? at + 2 : at; const call = this.primary(); let ord = false; if (this.isKw('WITH') && this.isKwAt(1, 'ORDINALITY')) { this.i += 2; ord = true; }
      const alias = this.alias(); const cols = this.isOp('(') ? this.nameList() : null; return { kind: 'fn', call, alias: alias || call.name.toLowerCase(), cols, ord, lateral: true }; }
    const alias = this.alias() || name; const colAlias = alias !== name && this.isOp('(') ? this.nameList() : null;
    return { kind: 'table', name, alias, schema, colAlias };
  }

  /* expressions, lowest precedence first */
  expr() { return this.or(); }
  or() { let l = this.and(); while (this.eatKw('OR')) l = { k: 'bin', op: 'OR', l, r: this.and() }; return l; }
  and() { let l = this.not(); while (this.eatKw('AND')) l = { k: 'bin', op: 'AND', l, r: this.not() }; return l; }
  not() { if (this.eatKw('NOT')) return { k: 'un', op: 'NOT', e: this.not() }; return this.pred(); }
  pred() {
    let l = this.bits();
    for (;;) {
      if (this.eatKw('IS')) { const not = !!this.eatKw('NOT');
        if (this.eatKw('NULL')) { l = { k: 'isnull', e: l, not }; continue; }
        const tv = this.eatKw('TRUE', 'FALSE', 'UNKNOWN'); if (tv) { l = { k: 'istruth', e: l, v: tv === 'TRUE' ? true : tv === 'FALSE' ? false : null, not }; continue; }
        if (this.eatKw('DISTINCT')) { this.kw('FROM'); l = { k: 'isdistinct', l, r: this.bits(), not }; continue; }
        this.err('expected NULL, TRUE, FALSE, UNKNOWN or DISTINCT FROM after IS'); }
      if (this.isKw('ISNULL', 'NOTNULL') && this.peek(1).v !== '(') { l = { k: 'isnull', e: l, not: this.next().u === 'NOTNULL' }; continue; }
      const not = this.isKw('NOT') && this.isKwAt(1, 'IN', 'BETWEEN', 'LIKE', 'ILIKE', 'SIMILAR', 'REGEXP', 'RLIKE') ? (this.next(), true) : false;
      if (this.eatKw('IN')) { this.op('(');
        if (this.isKw('SELECT', 'WITH', 'VALUES')) { const q = this.query(); this.op(')'); l = { k: 'in', e: l, q, not }; }
        else { const list = [this.expr()]; while (this.eatOp(',')) list.push(this.expr()); this.op(')'); l = { k: 'in', e: l, list, not }; }
        continue; }
      if (this.eatKw('BETWEEN')) { const sym = this.eatKw('SYMMETRIC') === 'SYMMETRIC'; this.eatKw('ASYMMETRIC'); const lo = this.bits(); this.kw('AND'); const hi = this.bits(); l = { k: 'between', e: l, lo, hi, not, sym }; continue; }
      const lk = this.eatKw('LIKE', 'ILIKE'); if (lk) { const pat = this.bits(); let esc = null; if (this.eatKw('ESCAPE')) esc = this.primary(); l = { k: 'like', e: l, pat, not, ci: lk === 'ILIKE', esc }; continue; }
      if (this.eatKw('SIMILAR')) { this.kw('TO'); const pat = this.bits(); let esc = null; if (this.eatKw('ESCAPE')) esc = this.primary(); l = { k: 'like', e: l, pat, not, sim: true, esc }; continue; }
      if (this.eatKw('REGEXP', 'RLIKE')) { l = { k: 'regex', e: l, pat: this.bits(), not, ci: true }; continue; }
      if (not) this.err('expected IN, BETWEEN, LIKE or SIMILAR TO after NOT');
      const t = this.peek();
      if (t.t === 'op' && ['~', '~*', '!~', '!~*'].includes(t.v)) { this.i++; l = { k: 'regex', e: l, pat: this.bits(), not: t.v[0] === '!', ci: t.v.endsWith('*') }; continue; }
      if (t.t === 'op' && ['=', '<>', '<', '<=', '>', '>='].includes(t.v)) { this.i++;
        const q = this.eatKw('ANY', 'SOME', 'ALL');
        if (q) { this.op('('); let query = null, list = null; if (this.isKw('SELECT', 'WITH', 'VALUES')) query = this.query(); else { list = [this.expr()]; while (this.eatOp(',')) list.push(this.expr()); }
          this.op(')'); l = { k: 'quant', op: t.v, e: l, q: q === 'ALL' ? 'all' : 'any', query, list }; continue; }
        l = { k: 'bin', op: t.v, l, r: this.bits() }; continue; }
      return l;
    }
  }
  bits() { let l = this.concat(); for (;;) { const t = this.peek(); if (t.t === 'op' && ['&', '|', '<<', '>>'].includes(t.v)) { this.i++; l = { k: 'bin', op: t.v, l, r: this.concat() }; } else return l; } }
  concat() { let l = this.add(); while (this.eatOp('||')) l = { k: 'bin', op: '||', l, r: this.add() }; return l; }
  add() { let l = this.mul(); for (;;) { if (this.eatOp('+')) l = { k: 'bin', op: '+', l, r: this.mul() }; else if (this.eatOp('-')) l = { k: 'bin', op: '-', l, r: this.mul() }; else return l; } }
  mul() { let l = this.pow(); for (;;) { const t = this.peek(); if (t.t === 'op' && ['*', '/', '%'].includes(t.v)) { this.i++; l = { k: 'bin', op: t.v, l, r: this.pow() }; } else if (this.isKw('MOD')) { this.i++; l = { k: 'bin', op: '%', l, r: this.pow() }; } else if (this.isKw('DIV')) { this.i++; l = { k: 'fn', name: 'TRUNC', args: [{ k: 'bin', op: '/', l, r: this.pow() }] }; } else return l; } }
  pow() { let l = this.unary(); while (this.eatOp('^')) l = { k: 'bin', op: '^', l, r: this.unary() }; return l; }
  unary() { if (this.eatOp('-')) { const e = this.unary(); return e.k === 'num' ? { k: 'num', v: -e.v } : { k: 'un', op: '-', e }; } if (this.eatOp('+')) return this.unary(); if (this.eatOp('~')) return { k: 'un', op: '~', e: this.unary() }; return this.postfix(this.primary()); }
  postfix(e) {
    for (;;) {
      if (this.eatOp('::')) { e = { k: 'cast', e, ...this.typeName() }; continue; }
      if (this.isOp('->') || this.isOp('->>')) { const op = this.next().v; e = { k: 'json', op, e, key: this.primary() }; continue; }
      if (this.eatKw('COLLATE')) { this.ident(); continue; }
      if (this.isKw('AT') && this.isKwAt(1, 'TIME')) { this.i += 2; this.kw('ZONE'); this.primary(); continue; }
      return e; } }
  interval() {   // INTERVAL '1 day', INTERVAL '1' DAY, INTERVAL 1 DAY, INTERVAL '1-2' YEAR TO MONTH
    const t = this.peek(); let e; if (t.t === 'str') { this.i++; e = { k: 'str', v: t.v }; } else e = this.unary();
    let unit = null; const U = ['YEAR', 'YEARS', 'MONTH', 'MONTHS', 'WEEK', 'WEEKS', 'DAY', 'DAYS', 'HOUR', 'HOURS', 'MINUTE', 'MINUTES', 'SECOND', 'SECONDS', 'QUARTER', 'QUARTERS'];
    if (this.isKw(...U)) { unit = this.next().u.replace(/S$/, ''); if (this.eatKw('TO')) this.next(); }
    return { k: 'interval', e, unit }; }
  primary() {
    const t = this.peek();
    if (t.t === 'num') { this.i++; return { k: 'num', v: t.v, raw: t.raw }; }
    if (t.t === 'str') { this.i++; return { k: 'str', v: t.v }; }
    if (this.eatOp('(')) {
      if (this.isKw('SELECT', 'WITH', 'VALUES')) { const q = this.query(); this.op(')'); return { k: 'sub', q }; }
      const e = this.expr(); if (this.eatOp(',')) { const items = [e]; do items.push(this.expr()); while (this.eatOp(',')); this.op(')'); return { k: 'row', items }; }
      this.op(')'); return e; }
    if (this.eatOp('*')) return { k: 'star' };
    if (t.t !== 'id') this.err('expected a value');
    const call = this.peek(1).v === '(' && this.peek(1).t === 'op';
    if (!t.q) {
      if (this.eatKw('NULL')) return { k: 'null' };
      if (this.eatKw('TRUE')) return { k: 'bool', v: true };
      if (this.eatKw('FALSE')) return { k: 'bool', v: false };
      if (this.isKw('DATE', 'TIMESTAMP', 'TIME', 'TIMESTAMPTZ') && this.peek(1).t === 'str') { this.i++; return { k: 'str', v: this.next().v }; }
      if (this.eatKw('INTERVAL')) return this.interval();
      if (this.isKw('CURRENT_DATE', 'CURRENT_TIMESTAMP', 'CURRENT_TIME', 'LOCALTIME', 'LOCALTIMESTAMP', 'SYSDATE', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_SCHEMA', 'CURRENT_CATALOG') && !call) { const u = this.next().u;
        return { k: 'fn', name: { CURRENT_DATE: 'CURRENT_DATE', CURRENT_TIME: 'CURRENT_TIME', LOCALTIME: 'CURRENT_TIME', CURRENT_USER: 'CURRENT_USER', SESSION_USER: 'CURRENT_USER', CURRENT_SCHEMA: 'CURRENT_SCHEMA', CURRENT_CATALOG: 'CURRENT_SCHEMA' }[u] || 'NOW', args: [] }; }
      if (this.eatKw('EXISTS')) { this.op('('); const q = this.query(); this.op(')'); return { k: 'exists', q }; }
      if (this.eatKw('CASE')) { const base = this.isKw('WHEN') ? null : this.expr(); const whens = [];
        while (this.eatKw('WHEN')) { const c = this.expr(); this.kw('THEN'); whens.push([c, this.expr()]); }
        const els = this.eatKw('ELSE') ? this.expr() : null; this.kw('END'); return { k: 'case', base, whens, els }; }
      if (call && this.isKw('CAST', 'TRY_CAST', 'SAFE_CAST')) { const tr = this.next().u !== 'CAST'; this.i++; const e = this.expr(); this.kw('AS'); const ty = this.typeName(); this.op(')'); return { k: 'cast', e, ...ty, try: tr }; }
      if (call && this.isKw('EXTRACT', 'DATE_PART') && this.isKw('EXTRACT')) { this.i += 2; const ft = this.next(); const field = String(ft.v).toUpperCase(); this.kw('FROM'); const e = this.expr(); this.op(')'); return { k: 'fn', name: field, args: [e] }; }
      if (call && this.isKw('SUBSTRING', 'SUBSTR')) { this.i += 2; const a = [this.expr()];
        if (this.eatKw('FROM')) { a.push(this.expr()); if (this.eatKw('FOR')) a.push(this.expr()); } else if (this.eatKw('FOR')) { a.push({ k: 'num', v: 1 }); a.push(this.expr()); } else while (this.eatOp(',')) a.push(this.expr());
        this.op(')'); return { k: 'fn', name: 'SUBSTRING', args: a }; }
      if (call && this.isKw('TRIM')) { this.i += 2; const side = this.eatKw('LEADING', 'TRAILING', 'BOTH') || 'BOTH'; let chars = null, s;
        if (this.eatKw('FROM')) s = this.expr(); else { const a = this.expr(); if (this.eatKw('FROM')) { chars = a; s = this.expr(); } else if (this.eatOp(',')) { s = a; chars = this.expr(); } else s = a; }
        this.op(')'); return { k: 'fn', name: side === 'LEADING' ? 'LTRIM' : side === 'TRAILING' ? 'RTRIM' : 'TRIM', args: chars ? [s, chars] : [s] }; }
      if (call && this.isKw('POSITION')) { this.i += 2; const sub = this.bits(); if (this.eatKw('IN')) { const s = this.expr(); this.op(')'); return { k: 'fn', name: 'POSITION', args: [sub, s] }; } this.op(','); const s = this.expr(); this.op(')'); return { k: 'fn', name: 'POSITION', args: [sub, s] }; }
      if (call && this.isKw('OVERLAY')) { this.i += 2; const s = this.expr(); this.kw('PLACING'); const r = this.expr(); this.kw('FROM'); const a = this.expr(); const n = this.eatKw('FOR') ? this.expr() : null; this.op(')'); return { k: 'fn', name: 'OVERLAY', args: n ? [s, r, a, n] : [s, r, a] }; }
      if (this.isKw('NEXT') && this.isKwAt(1, 'VALUE') && this.isKwAt(2, 'FOR')) { this.i += 3; return { k: 'fn', name: 'NEXTVAL', args: [{ k: 'str', v: this.qname('a sequence') }] }; }
      if (call && this.isKw('RAISE')) { this.i += 2; const how = this.eatKw('IGNORE', 'ROLLBACK', 'ABORT', 'FAIL') || this.err('expected IGNORE, ROLLBACK, ABORT or FAIL'); const args = [{ k: 'str', v: how }]; if (this.eatOp(',')) args.push(this.expr()); this.op(')'); return { k: 'fn', name: 'RAISE', args }; }
      if (call && this.isKw('VALUES')) { this.i += 2; const n = this.ident('a column'); this.op(')'); return { k: 'col', t: 'excluded', n }; }   // MySQL ON DUPLICATE KEY UPDATE
      if (call && this.isKw('ROW')) { this.i += 2; const items = []; if (!this.isOp(')')) do items.push(this.expr()); while (this.eatOp(',')); this.op(')'); return { k: 'row', items }; }
      if (RESERVED.has(t.u) && !(call && ['LEFT', 'RIGHT'].includes(t.u))) this.err('expected a value');
    }
    this.i++;
    if (call) { this.i++;
      const name = t.v.toUpperCase(); const f = { k: 'fn', name, args: [], distinct: false };
      if (this.eatKw('DISTINCT')) f.distinct = true; else this.eatKw('ALL');
      if (this.eatOp('*')) { f.star = true; this.op(')'); }
      else if (!this.eatOp(')')) { f.args.push(this.expr()); while (this.eatOp(',')) f.args.push(this.expr());
        if (this.eatKw('ORDER')) { this.kw('BY'); f.order = this.orderList(); }
        if (this.eatKw('SEPARATOR')) f.args.push(this.expr());
        this.op(')'); }
      if (this.eatKw('WITHIN')) { this.kw('GROUP'); this.op('('); this.kw('ORDER'); this.kw('BY'); f.order = this.orderList(); f.within = true; this.op(')'); }
      if (this.isKw('FILTER') && this.peek(1).v === '(') { this.i += 2; this.kw('WHERE'); f.filter = this.expr(); this.op(')'); }
      if (this.isKw('IGNORE', 'RESPECT') && this.isKwAt(1, 'NULLS')) { f.ignoreNulls = this.next().u === 'IGNORE'; this.next(); }
      if (this.eatKw('OVER')) f.over = this.isOp('(') ? this.windowSpec() : { base: this.ident('a window name').toLowerCase(), partition: null, order: null, frame: null };
      return f;
    }
    if (this.eatOp('.')) { const n = this.ident('a column name'); if (this.isOp('.') && this.peek(1).t === 'id') { this.i++; return { k: 'col', t: n, n: this.ident('a column name') }; } return { k: 'col', t: t.v, n }; }
    return { k: 'col', t: null, n: t.v };
  }
}
export const parseScript = (src) => new Parser(src).script();
export function parseQuery(src) { const p = new Parser(src); const q = p.query(); p.eatOp(';'); if (p.peek().t !== 'eof') p.err('expected the end of the query'); return q; }

/* ---------------- printing (labels, relational algebra) ---------------- */
const lit = v => v === null || v === undefined ? 'NULL' : typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : String(v);
const RA_OP = { AND: '∧', OR: '∨', '<>': '≠', '<=': '≤', '>=': '≥' };
export function overStr(w) { if (!w) return ''; const p = [];
  if (w.base) p.push(w.base);
  if (w.partition) p.push('PARTITION BY ' + w.partition.map(x => exprStr(x)).join(', '));
  if (w.order) p.push('ORDER BY ' + w.order.map(o => exprStr(o.e) + (o.desc ? ' DESC' : '')).join(', '));
  if (w.frame) { const b = x => x.k === 'up' ? 'UNBOUNDED PRECEDING' : x.k === 'uf' ? 'UNBOUNDED FOLLOWING' : x.k === 'cur' ? 'CURRENT ROW' : `${exprStr(x.e)} ${x.k === 'p' ? 'PRECEDING' : 'FOLLOWING'}`;
    p.push(`${w.frame.unit} BETWEEN ${b(w.frame.start)} AND ${b(w.frame.end)}`); }
  return p.join(' '); }
export function exprStr(e, ra) {
  if (!e) return '';
  const S = x => exprStr(x, ra);
  switch (e.k) {
    case 'num': return e.raw ?? String(e.v);
    case 'str': return lit(e.v);
    case 'null': return 'NULL';
    case 'bool': return e.v ? 'TRUE' : 'FALSE';
    case 'star': return '*';
    case 'default': return 'DEFAULT';
    case 'col': return e.t ? `${e.t}.${e.n}` : e.n;
    case 'bin': { const p = x => (x.k === 'bin' && prec(x.op) < prec(e.op)) ? `(${S(x)})` : S(x); return `${p(e.l)} ${ra ? RA_OP[e.op] || e.op : e.op} ${p(e.r)}`; }
    case 'un': return e.op === 'NOT' ? (ra ? `¬(${S(e.e)})` : `NOT ${S(e.e)}`) : `${e.op}${S(e.e)}`;
    case 'fn': return `${e.name}(${e.distinct ? 'DISTINCT ' : ''}${e.star ? '*' : e.args.map(S).join(', ')}${e.order && !e.within ? ' ORDER BY ' + e.order.map(o => S(o.e) + (o.desc ? ' DESC' : '')).join(', ') : ''})`
      + (e.within ? ` WITHIN GROUP (ORDER BY ${e.order.map(o => S(o.e) + (o.desc ? ' DESC' : '')).join(', ')})` : '') + (e.filter ? ` FILTER (WHERE ${S(e.filter)})` : '') + (e.over ? ` OVER (${overStr(e.over)})` : '');
    case 'isnull': return `${S(e.e)} IS ${e.not ? 'NOT ' : ''}NULL`;
    case 'istruth': return `${S(e.e)} IS ${e.not ? 'NOT ' : ''}${e.v === null ? 'UNKNOWN' : e.v ? 'TRUE' : 'FALSE'}`;
    case 'isdistinct': return `${S(e.l)} IS ${e.not ? 'NOT ' : ''}DISTINCT FROM ${S(e.r)}`;
    case 'in': return `${S(e.e)} ${e.not ? 'NOT ' : ''}IN (${e.list ? e.list.map(S).join(', ') : 'SELECT …'})`;
    case 'between': return `${S(e.e)} ${e.not ? 'NOT ' : ''}BETWEEN ${e.sym ? 'SYMMETRIC ' : ''}${S(e.lo)} AND ${S(e.hi)}`;
    case 'like': return `${S(e.e)} ${e.not ? 'NOT ' : ''}${e.sim ? 'SIMILAR TO' : e.ci ? 'ILIKE' : 'LIKE'} ${S(e.pat)}`;
    case 'regex': return `${S(e.e)} ${e.not ? '!' : ''}~${e.ci ? '*' : ''} ${S(e.pat)}`;
    case 'exists': return 'EXISTS (SELECT …)';
    case 'sub': return '(SELECT …)';
    case 'quant': return `${S(e.e)} ${e.op} ${e.q.toUpperCase()} (${e.list ? e.list.map(S).join(', ') : 'SELECT …'})`;
    case 'case': return 'CASE … END';
    case 'cast': return `CAST(${S(e.e)} AS ${e.type})`;
    case 'row': return `(${e.items.map(S).join(', ')})`;
    case 'interval': return `INTERVAL ${S(e.e)}${e.unit ? ' ' + e.unit : ''}`;
    case 'json': return `${S(e.e)}${e.op}${S(e.key)}`;
  }
  return '?';
}
const prec = op => ({ OR: 1, AND: 2, '=': 4, '<>': 4, '<': 4, '<=': 4, '>': 4, '>=': 4, '&': 5, '|': 5, '<<': 5, '>>': 5, '||': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '^': 8 })[op] || 9;
// relational algebra uses symbols for the logic
const raExpr = e => exprStr(e, true);

/* ---------------- values ---------------- */
const isNum = v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)));
const NUM_TYPES = /^(INT|INTEGER|SMALLINT|BIGINT|TINYINT|MEDIUMINT|NUMBER|NUMERIC|DECIMAL|DEC|REAL|FLOAT|DOUBLE|SERIAL|MONEY|INT2|INT4|INT8|FLOAT4|FLOAT8)/;
const INT_TYPES = /^(INT|INTEGER|SMALLINT|BIGINT|TINYINT|MEDIUMINT|INT2|INT4|INT8)\b/;
// an interval: months, days and seconds kept apart, as SQL does
export class Interval {
  constructor(m = 0, d = 0, s = 0) { this.m = m; this.d = d; this.s = s; }
  times(k) { return new Interval(this.m * k, this.d * k, this.s * k); }
  plus(o) { return new Interval(this.m + o.m, this.d + o.d, this.s + o.s); }
  total() { return this.m * 30 * 86400 + this.d * 86400 + this.s; }
  toString() { const p = []; const y = Math.trunc(this.m / 12), mo = this.m % 12; const pl = (n, w) => `${n} ${w}${Math.abs(n) === 1 ? '' : 's'}`;
    if (y) p.push(pl(y, 'year')); if (mo) p.push(pl(mo, 'mon')); if (this.d) p.push(pl(this.d, 'day'));
    if (this.s || !p.length) { const s = Math.abs(this.s), h = Math.floor(s / 3600), mi = Math.floor(s % 3600 / 60), se = +(s % 60).toFixed(6); p.push(`${this.s < 0 ? '-' : ''}${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(Math.floor(se)).padStart(2, '0')}${se % 1 ? String(+(se % 1).toFixed(6)).slice(1) : ''}`); }
    return p.join(' '); }
  toJSON() { return this.toString(); }
}
const UNIT_S = { SECOND: [0, 0, 1], MINUTE: [0, 0, 60], HOUR: [0, 0, 3600], DAY: [0, 1, 0], WEEK: [0, 7, 0], MONTH: [1, 0, 0], QUARTER: [3, 0, 0], YEAR: [12, 0, 0], DECADE: [120, 0, 0], CENTURY: [1200, 0, 0] };
export function parseInterval(v, unit) {
  if (v instanceof Interval) return v;
  if (unit) { const s = String(v).trim();
    if (unit === 'YEAR' && /^-?\d+-\d+$/.test(s)) { const [y, m] = s.split('-').map(Number); return new Interval(y * 12 + Math.sign(y || 1) * m, 0, 0); }
    if (/^\d+:\d+/.test(s) && ['HOUR', 'MINUTE', 'SECOND', 'DAY'].includes(unit)) return parseInterval(s);
    const n = Number(s); if (!isFinite(n)) fail(`"${v}" is not a number of ${unit.toLowerCase()}s`); const [m, d, se] = UNIT_S[unit]; return new Interval(m * n, d * n, se * n); }
  let s = String(v).trim().toLowerCase(), out = new Interval(); if (!s) fail('An empty interval');
  const neg = s.startsWith('-') && !/\d\s*[a-z]/.test(s.slice(1)) ? -1 : 1;
  s = s.replace(/(-?\d+):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?/, (_, h, mi, se) => { out = out.plus(new Interval(0, 0, Number(h) * 3600 + Math.sign(Number(h) || neg) * (Number(mi) * 60 + Number(se || 0)))); return ''; });
  const re = /(-?\d+(?:\.\d+)?)\s*([a-z]+)/g; let m, any = /\d/.test(String(v)) && !s.trim() ? 1 : 0;
  while ((m = re.exec(s))) { any = 1; let u = m[2].toUpperCase().replace(/S$/, ''); u = { Y: 'YEAR', YR: 'YEAR', MON: 'MONTH', MO: 'MONTH', W: 'WEEK', D: 'DAY', H: 'HOUR', HR: 'HOUR', MIN: 'MINUTE', M: 'MINUTE', SEC: 'SECOND', S: 'SECOND', MILLISECOND: 'MS', MS: 'MS' }[u] || u;
    if (u === 'MS') { out = out.plus(new Interval(0, 0, Number(m[1]) / 1000)); continue; }
    if (!UNIT_S[u]) fail(`Unknown interval unit "${m[2]}"`); const [a, b, c] = UNIT_S[u]; out = out.plus(new Interval(a * m[1], b * m[1], c * m[1])); }
  if (!any) fail(`"${v}" is not an interval (try '2 days', '1 hour 30 minutes' or '01:30:00')`);
  return out; }
// dates and timestamps are text: 'YYYY-MM-DD' and 'YYYY-MM-DD HH:MM:SS'
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;
const isDateStr = v => typeof v === 'string' && DATE_RE.test(v.trim());
function toDate(v, what = 'a date') { if (v instanceof Date) return v; const m = DATE_RE.exec(String(v).trim()); if (!m) fail(`"${v}" is not ${what} (write it as 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM:SS')`);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), Math.round(Number(m[7] || 0) * 1000)));
  if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) fail(`"${v}" is not a real date`); return d; }
const pad = (n, w = 2) => String(n).padStart(w, '0');
const fmtDate = d => `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const fmtTs = d => `${fmtDate(d)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` + (d.getUTCMilliseconds() ? '.' + pad(d.getUTCMilliseconds(), 3).replace(/0+$/, '') : '');
const hasTime = v => /\d[ T]\d{2}:/.test(String(v));
function addInterval(v, iv, sign = 1) { const d = toDate(v);
  if (iv.m) { const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + sign * iv.m); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(day, last)); }
  if (iv.d) d.setUTCDate(d.getUTCDate() + sign * iv.d);
  if (iv.s) d.setTime(d.getTime() + sign * iv.s * 1000);
  return hasTime(v) || iv.s % 86400 ? fmtTs(d) : fmtDate(d); }
export function compare(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return null;
  if (Array.isArray(a) && Array.isArray(b)) { if (a.length !== b.length) fail(`Comparing rows of ${a.length} and ${b.length} values`); for (let i = 0; i < a.length; i++) { const c = compare(a[i], b[i]); if (c !== 0) return c; } return 0; }
  if (a instanceof Interval) a = a.total(); if (b instanceof Interval) b = b.total();
  if (typeof a === 'boolean') a = +a; if (typeof b === 'boolean') b = +b;
  if (typeof a === 'number' || typeof b === 'number') { if (isNum(a) && isNum(b)) { const x = Number(a), y = Number(b); return x < y ? -1 : x > y ? 1 : 0; } }
  a = String(a); b = String(b); return a < b ? -1 : a > b ? 1 : 0;
}
const and3 = (a, b) => (a === false || b === false) ? false : (a === null || b === null) ? null : true;
const or3 = (a, b) => (a === true || b === true) ? true : (a === null || b === null) ? null : false;
const truth = v => v === null || v === undefined ? null : typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : typeof v === 'string' ? (/^(t|true|y|yes|on|1)$/i.test(v.trim()) ? true : /^(f|false|n|no|off|0)$/i.test(v.trim()) ? false : !!v) : !!v;
export const keyOf = row => JSON.stringify(row.map(v => typeof v === 'number' ? v : v === undefined ? null : v));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function likeRe(p, ci, esc) { let s = '';
  for (let i = 0; i < p.length; i++) { const c = p[i]; if (esc && c === esc) { s += reEsc(p[++i] || ''); continue; }
    s += c === '%' ? '.*' : c === '_' ? '.' : reEsc(c); }
  return new RegExp('^' + s + '$', ci ? 'is' : 's'); }
// SIMILAR TO: LIKE's % and _, plus regular-expression | * + ? {} () []
function similarRe(p, esc) { let s = '';
  for (let i = 0; i < p.length; i++) { const c = p[i]; if (esc && c === esc) { s += reEsc(p[++i] || ''); continue; }
    s += c === '%' ? '.*' : c === '_' ? '.' : '|*+?{}()[]'.includes(c) ? c : reEsc(c); }
  return new RegExp('^(?:' + s + ')$', 's'); }
const reCache = new Map(); const mkRe = (p, f) => { const k = f + '\u0000' + p; if (!reCache.has(k)) { try { reCache.set(k, new RegExp(p, f)); } catch (e) { fail(`Bad regular expression ${lit(p)}: ${e.message}`); } } return reCache.get(k); };

/* ---------------- evaluation ---------------- */
// env: {cols:[{t,n,hidden}], row:[...], outer:env|null, grp:{rows, cols, aggs:Map, gcols:Map(index->value), gexprs:Map(str->value), absent:Set}|null, win:Map(fn->value)}
function findCol(env, t, n, ctx) {
  const tl = t && t.toLowerCase(), nl = n.toLowerCase();
  for (let e = env, depth = 0; e; e = e.outer, depth++) {
    let hit = -1;
    for (let i = 0; i < e.cols.length; i++) { const c = e.cols[i];
      if (c.n.toLowerCase() !== nl) continue;
      if (tl ? (c.t && c.t.toLowerCase() === tl) : !c.hidden) { if (hit >= 0 && !tl) fail(`Column "${n}" is ambiguous: it is in ${e.cols[hit].t} and ${c.t}. Write ${e.cols[hit].t}.${n} or ${c.t}.${n}.`); hit = i; if (tl) break; }
    }
    if (hit >= 0) { if (depth && ctx) ctx.correlated = true; return { env: e, i: hit }; }
  }
  return null;
}
function num(v, what) { if (typeof v === 'number') return v; if (typeof v === 'boolean') return +v; if (isNum(v)) return Number(v); fail(`${lit(v)} is not a number${what ? ' (' + what + ')' : ''}`); }
export function evalExpr(e, env, ctx) {
  const g = env && env.grp;
  if (g && g.gexprs.size && e.k !== 'col' && e.k !== 'num' && e.k !== 'str') { const s = exprStr(e); if (g.gexprs.has(s)) return g.gexprs.get(s); }
  switch (e.k) {
    case 'num': case 'str': case 'bool': return e.v;
    case 'null': return null;
    case 'default': fail('DEFAULT can only stand for a whole value in INSERT ... VALUES or UPDATE ... SET');
    case 'col': {
      const f = findCol(env, e.t, e.n, ctx);
      if (!f) { if (!e.t && /^\$\d+$/.test(e.n)) fail(`There is no parameter ${e.n} here`);
        if (e.t && ctx?.db) { const sq = ctx.db.seq(e.t, false); if (sq && /^(NEXTVAL|CURRVAL)$/i.test(e.n)) return ctx.db.seqCall(e.n.toUpperCase(), e.t); }   // Oracle: s.NEXTVAL
        fail(`Unknown column ${e.t ? e.t + '.' : ''}${e.n}` + (env && env.cols.length ? ` (here there are: ${[...new Set(env.cols.filter(c => !c.hidden).map(c => (c.t ? c.t + '.' : '') + c.n))].join(', ')})` : '')); }
      const fg = f.env.grp;
      if (fg && !ctx?.inAgg) { if (fg.gcols.has(f.i)) return fg.gcols.get(f.i);
        fail(`Column ${exprStr(e)} must be in GROUP BY or inside an aggregate like COUNT, SUM, MAX…`); }
      return f.env.row[f.i];
    }
    case 'star': fail('* is only allowed in SELECT * or COUNT(*)');
    case 'row': return e.items.map(x => evalExpr(x, env, ctx));
    case 'un': { const v = evalExpr(e.e, env, ctx); if (e.op === 'NOT') { const t = truth(v); return t === null ? null : !t; } if (v === null) return null;
      if (v instanceof Interval) return v.times(-1); return e.op === '~' ? ~num(v) : -num(v); }
    case 'bin': {
      if (e.op === 'AND') { const a = truth(evalExpr(e.l, env, ctx)); if (a === false) return false; return and3(a, truth(evalExpr(e.r, env, ctx))); }
      if (e.op === 'OR') { const a = truth(evalExpr(e.l, env, ctx)); if (a === true) return true; return or3(a, truth(evalExpr(e.r, env, ctx))); }
      const a = evalExpr(e.l, env, ctx), b = evalExpr(e.r, env, ctx);
      if (e.op === '||') { if (a === null || b === null) return null; const s = x => x instanceof Interval ? x.toString() : typeof x === 'boolean' ? (x ? 'true' : 'false') : String(x); return s(a) + s(b); }
      if (a === null || b === null || a === undefined || b === undefined) return null;
      switch (e.op) {
        case '=': return compare(a, b) === 0; case '<>': return compare(a, b) !== 0;
        case '<': return compare(a, b) < 0; case '<=': return compare(a, b) <= 0; case '>': return compare(a, b) > 0; case '>=': return compare(a, b) >= 0;
        case '+': case '-': {
          const s = e.op === '+' ? 1 : -1;
          if (a instanceof Interval && b instanceof Interval) return a.plus(b.times(s));
          if (b instanceof Interval && isDateStr(a)) return addInterval(a, b, s);
          if (a instanceof Interval && isDateStr(b) && s === 1) return addInterval(b, a, 1);
          if (isDateStr(a) && isDateStr(b) && s === -1) { const x = toDate(a), y = toDate(b); const ms = x - y; if (!hasTime(a) && !hasTime(b)) return Math.round(ms / 864e5); return new Interval(0, Math.trunc(ms / 864e5), (ms % 864e5) / 1000); }
          if (isDateStr(a) && !isNum(a) && isNum(b)) return addInterval(a, new Interval(0, Number(b), 0), s);
          if (isDateStr(b) && !isNum(b) && isNum(a) && s === 1) return addInterval(b, new Interval(0, Number(a), 0), 1);
          return s === 1 ? num(a) + num(b) : num(a) - num(b); }
        case '*': if (a instanceof Interval) return a.times(num(b)); if (b instanceof Interval) return b.times(num(a)); return num(a) * num(b);
        case '/': { if (a instanceof Interval) return a.times(1 / num(b)); const y = num(b); if (y === 0) fail('Division by zero'); const x = num(a); const r = x / y;
          return Number.isInteger(x) && Number.isInteger(y) && (ctx?.intDiv || isIntLit(e.l, env) && isIntLit(e.r, env)) ? Math.trunc(r) : r; }
        case '%': { const y = num(b); if (y === 0) fail('Division by zero'); return num(a) % y; }
        case '^': return Math.pow(num(a), num(b));
        case '&': return num(a) & num(b); case '|': return num(a) | num(b); case '<<': return num(a) << num(b); case '>>': return num(a) >> num(b);
      }
      break;
    }
    case 'isnull': { const v = evalExpr(e.e, env, ctx); const n = v === null || v === undefined || (Array.isArray(v) && v.every(x => x === null)); return e.not ? !(v === null || v === undefined || (Array.isArray(v) && v.some(x => x === null))) : n; }
    case 'istruth': { const t = truth(evalExpr(e.e, env, ctx)); const r = t === e.v; return e.not ? !r : r; }
    case 'isdistinct': { const a = evalExpr(e.l, env, ctx), b = evalExpr(e.r, env, ctx); const an = a === null || a === undefined, bn = b === null || b === undefined;
      const d = an || bn ? an !== bn : compare(a, b) !== 0; return e.not ? !d : d; }
    case 'between': { const v = evalExpr(e.e, env, ctx); let lo = evalExpr(e.lo, env, ctx), hi = evalExpr(e.hi, env, ctx);
      if (e.sym && compare(lo, hi) > 0) [lo, hi] = [hi, lo];
      const r = and3(cmpTruth(compare(v, lo), c => c >= 0), cmpTruth(compare(v, hi), c => c <= 0)); return e.not ? (r === null ? null : !r) : r; }
    case 'like': { const v = evalExpr(e.e, env, ctx), p = evalExpr(e.pat, env, ctx); if (v === null || p === null) return null;
      const esc = e.esc && evalExpr(e.esc, env, ctx); const r = (e.sim ? similarRe(String(p), esc) : likeRe(String(p), e.ci, esc)).test(String(v)); return e.not ? !r : r; }
    case 'regex': { const v = evalExpr(e.e, env, ctx), p = evalExpr(e.pat, env, ctx); if (v === null || p === null) return null; const r = mkRe(String(p), e.ci ? 'i' : '').test(String(v)); return e.not ? !r : r; }
    case 'in': {
      const v = evalExpr(e.e, env, ctx); const w = e.e.k === 'row' ? e.e.items.length : 1;
      const vals = e.list ? e.list.map(x => evalExpr(x, env, ctx)) : subRows(e.q, env, ctx, w).map(r => w > 1 ? r : r[0]);
      if (v === null) return vals.length ? null : !!e.not;
      let r = false; for (const x of vals) { const c = compare(v, x); if (c === 0) { r = true; break; } if (c === null) r = null; }
      return e.not ? (r === null ? null : !r) : r;
    }
    case 'exists': { const r = subRows(e.q, env, ctx, 0, 1).length > 0; return r; }
    case 'sub': { const rows = subRows(e.q, env, ctx, 0, 2); if (rows.length > 1) fail('A subquery used as a value returned more than one row'); if (!rows.length) return null;
      if (rows[0].length > 1) { if (ctx?.wantRow) return rows[0]; fail(`The subquery must return exactly 1 column (it returns ${rows[0].length})`); } return rows[0][0]; }
    case 'quant': {
      const v = evalExpr(e.e, env, ctx); const w = e.e.k === 'row' ? e.e.items.length : 1;
      const vals = e.list ? e.list.map(x => evalExpr(x, env, ctx)) : subRows(e.query, env, ctx, w).map(r => w > 1 ? r : r[0]);
      const test = x => { const c = compare(v, x); if (c === null) return null; return { '=': c === 0, '<>': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 }[e.op]; };
      if (e.q === 'all') { let r = true; for (const x of vals) r = and3(r, test(x)); return r; }
      let r = false; for (const x of vals) r = or3(r, test(x)); return r;
    }
    case 'case': {
      if (e.base) { const b = evalExpr(e.base, env, ctx); for (const [w, t] of e.whens) if (compare(b, evalExpr(w, env, ctx)) === 0) return evalExpr(t, env, ctx); }
      else for (const [w, t] of e.whens) if (truth(evalExpr(w, env, ctx)) === true) return evalExpr(t, env, ctx);
      return e.els ? evalExpr(e.els, env, ctx) : null;
    }
    case 'cast': { const v = evalExpr(e.e, env, ctx); if (v === null || v === undefined) return null;
      try { return castTo(v, e.type, e.enumVals, ctx?.db); } catch (er) { if (e.try) return null; throw er; } }
    case 'interval': { const v = evalExpr(e.e, env, ctx); return v === null ? null : parseInterval(v, e.unit); }
    case 'json': { const v = evalExpr(e.e, env, ctx), k = evalExpr(e.key, env, ctx); if (v === null || k === null) return null;
      let o; try { o = typeof v === 'string' ? JSON.parse(v) : v; } catch (_) { fail(`${lit(v)} is not JSON`); }
      const r = o == null ? undefined : o[typeof k === 'number' && Array.isArray(o) ? (k < 0 ? o.length + k : k) : k];
      if (r === undefined || r === null) return null; return e.op === '->>' ? (typeof r === 'object' ? JSON.stringify(r) : String(r)) : JSON.stringify(r); }
    case 'fn': return callFn(e, env, ctx);
  }
  fail('Cannot evaluate ' + exprStr(e));
}
// 7 / 2 is 3 when both sides are integers written in the query or integer columns
function isIntLit(e, env) { if (e.k === 'num') return Number.isInteger(e.v) && !/[.eE]/.test(e.raw || ''); if (e.k === 'un' && e.op === '-') return isIntLit(e.e, env);
  if (e.k === 'cast') return INT_TYPES.test(e.type); if (e.k === 'col' && env) { const f = findCol(env, e.t, e.n); const ty = f && f.env.cols[f.i].type; return !!ty && INT_TYPES.test(ty); }
  if (e.k === 'fn') return ['COUNT', 'LENGTH', 'CHAR_LENGTH', 'ROW_NUMBER', 'RANK', 'DENSE_RANK', 'NTILE', 'YEAR', 'MONTH', 'DAY'].includes(e.name);
  if (e.k === 'bin' && ['+', '-', '*', '%'].includes(e.op)) return isIntLit(e.l, env) && isIntLit(e.r, env); return false; }
// turn a value into a type: numbers checked and rounded, text cut to nothing (too long is an error), dates checked
export function castTo(v, type, enumVals, db) {
  if (v === null || v === undefined) return null;
  const T = String(type || '').toUpperCase(); if (!T) return v;
  if (v instanceof Interval && !/^INTERVAL/.test(T)) { if (/CHAR|TEXT/.test(T)) return v.toString(); fail(`An interval cannot become ${T}`); }
  const dom = db && db.domains && db.domains.get(T.toLowerCase()); if (dom) return db.domainValue(dom, v);
  const en = enumVals || (db && db.types && db.types.get(T.toLowerCase())); if (en) { const s = String(v); if (!en.includes(s)) fail(`${lit(s)} is not a value of ${T.toLowerCase()} (${en.map(lit).join(', ')})`); return s; }
  if (INT_TYPES.test(T) || /^SERIAL|^(SMALL|BIG)SERIAL/.test(T)) { if (typeof v === 'boolean') return +v; if (typeof v === 'string' && !isNum(v)) fail(`${lit(v)} is not a whole number (type ${T})`); const n = Math.round(Number(v));
    const lim = /^SMALLINT|^INT2/.test(T) ? 32767 : /^BIGINT|^INT8/.test(T) ? Number.MAX_SAFE_INTEGER : /^TINYINT/.test(T) ? 255 : 2147483647; if (Math.abs(n) > lim) fail(`${v} is out of range for ${T}`); return n; }
  if (NUM_TYPES.test(T)) { if (typeof v === 'boolean') return +v; if (typeof v === 'string' && !isNum(v)) fail(`${lit(v)} is not a number (type ${T})`); let n = Number(v);
    const m = /\(\s*(\d+)\s*(?:,\s*(\d+))?\s*\)/.exec(T); if (m && /^(NUMERIC|DECIMAL|DEC|NUMBER)/.test(T)) { const sc = Number(m[2] || 0); n = Math.round(n * 10 ** sc) / 10 ** sc; if (Math.abs(n) >= 10 ** (Number(m[1]) - sc)) fail(`${v} does not fit ${T} (at most ${Number(m[1]) - sc} digits before the point)`); }
    if (/^MONEY/.test(T)) n = Math.round(n * 100) / 100; return n; }
  if (/^BOOL/.test(T)) { const t = truth(v); if (typeof v === 'string' && !/^(t|true|y|yes|on|1|f|false|n|no|off|0)$/i.test(v.trim())) fail(`${lit(v)} is not a boolean`); return t; }
  if (/^DATE$|^DATE\b/.test(T) && !/^DATETIME/.test(T)) return fmtDate(toDate(v));
  if (/^(TIMESTAMP|DATETIME)/.test(T)) return fmtTs(toDate(v));
  if (/^TIME/.test(T)) { const s = String(v).trim(); const m = /(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(s); if (!m) fail(`${lit(v)} is not a time`); return `${pad(m[1])}:${m[2]}:${m[3] ? pad(m[3]) : '00'}`; }
  if (/^INTERVAL/.test(T)) return parseInterval(v);
  if (/^(VARCHAR|CHAR|NVARCHAR|NCHAR|VARCHAR2|CHARACTER|TEXT|STRING|CLOB|BPCHAR|CITEXT)/.test(T)) { let s = typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v); const m = /\((\d+)\)/.exec(T);
    if (m) { const n = Number(m[1]); if (/^(N?CHAR|BPCHAR)\(/.test(T)) { s = s.replace(/\s+$/, ''); if (s.length > n) fail(`${lit(s)} is too long for ${T}`); return s; } if (s.length > n) fail(`${lit(s)} is too long for ${T} (${s.length} characters)`); }
    return s; }
  if (/^JSON/.test(T)) { if (typeof v === 'string') { try { JSON.parse(v); } catch (_) { fail(`${lit(v)} is not valid JSON`); } return v; } return JSON.stringify(v); }
  if (/^UUID/.test(T)) { if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(String(v))) fail(`${lit(v)} is not a UUID`); return String(v).toLowerCase(); }
  return v;
}
const cmpTruth = (c, f) => c === null ? null : f(c);
function subRows(q, env, ctx, width, limit) {
  const r = ctx.db.query(q, env, ctx); if (width && r.cols.length !== width) fail(`The subquery must return exactly ${width} column${width > 1 ? 's' : ''} (it returns ${r.cols.length})`);
  return limit ? r.rows.slice(0, limit) : r.rows;
}
const S = v => v === null || v === undefined ? null : v instanceof Interval ? v.toString() : typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
// TO_CHAR for dates (YYYY, MM, DD, HH24, MI, SS, Mon, Month, Dy, Day...) and numbers (9 and 0 places)
function toChar(v, f) {
  if (isDateStr(v) && f && /Y|D|H|MI|SS|MON/i.test(f)) { const d = toDate(v); const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'], W = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const h = d.getUTCHours(); const T = { YYYY: pad(d.getUTCFullYear(), 4), YY: pad(d.getUTCFullYear() % 100), MONTH: M[d.getUTCMonth()].toUpperCase().padEnd(9), Month: M[d.getUTCMonth()].padEnd(9), month: M[d.getUTCMonth()].toLowerCase().padEnd(9), MON: M[d.getUTCMonth()].slice(0, 3).toUpperCase(), Mon: M[d.getUTCMonth()].slice(0, 3), mon: M[d.getUTCMonth()].slice(0, 3).toLowerCase(),
      MM: pad(d.getUTCMonth() + 1), DDD: pad(Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1, 3), DD: pad(d.getUTCDate()), DAY: W[d.getUTCDay()].toUpperCase().padEnd(9), Day: W[d.getUTCDay()].padEnd(9), day: W[d.getUTCDay()].toLowerCase().padEnd(9), DY: W[d.getUTCDay()].slice(0, 3).toUpperCase(), Dy: W[d.getUTCDay()].slice(0, 3), dy: W[d.getUTCDay()].slice(0, 3).toLowerCase(),
      D: String(d.getUTCDay() + 1), HH24: pad(h), HH12: pad(h % 12 || 12), HH: pad(h % 12 || 12), MI: pad(d.getUTCMinutes()), SS: pad(d.getUTCSeconds()), AM: h < 12 ? 'AM' : 'PM', PM: h < 12 ? 'AM' : 'PM', Q: String(Math.floor(d.getUTCMonth() / 3) + 1) };
    const fm = /FM/.test(f); const out = f.replace(/FM/g, '').replace(/YYYY|YY|MONTH|Month|month|MON|Mon|mon|MM|DDD|DD|DAY|Day|day|DY|Dy|dy|HH24|HH12|HH|MI|SS|AM|PM|Q|D/g, k => T[k]); return fm ? out.replace(/ +/g, ' ').trim() : out; }
  if (isNum(v)) { const n = Number(v); if (!f) return String(n); const dec = (f.split(/[.D]/)[1] || '').replace(/[^09]/g, '').length; let s = Math.abs(n).toFixed(dec);
    if (/[,G]/.test(f)) { const [i, d2] = s.split('.'); s = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d2 ? '.' + d2 : ''); } const w = f.replace(/FM/g, '').length; s = (n < 0 ? '-' : '') + s; return /FM/.test(f) ? s : s.padStart(w + 1); }
  return S(v); }
// a function call; aggregates and window functions get their values from the group / window
function callFn(e, env, ctx) {
  const N = e.name;
  if (e.over) { for (let x = env; x; x = x.outer) if (x.win && x.win.has(e)) return x.win.get(e); fail(`${N}() OVER (...) is a window function: it can only be used in SELECT and ORDER BY`); }
  if (WINFNS.has(N)) fail(`${N}() needs OVER (...), e.g. ${N}() OVER (ORDER BY ...)`);
  if (AGGS.has(N) && !(N === 'MIN' || N === 'MAX') || ((N === 'MIN' || N === 'MAX') && e.args.length === 1)) {
    const g = env && (env.grp || findGrp(env));
    if (!g || !g.aggs) fail(`${N}() is an aggregate: it can only be used in SELECT, HAVING or ORDER BY, not in WHERE or ON (filter groups with HAVING)`);
    if (g.aggs.has(e)) return g.aggs.get(e);
    return aggregate(e, g.rows, g.cols, env, ctx);
  }
  if (N === 'GROUPING') { const g = findGrp(env); if (!g) fail('GROUPING() can only be used with GROUP BY'); let r = 0; for (const a of e.args) r = (r << 1) | (g.absent && g.absent.has(exprStr(a)) ? 1 : 0); return r; }
  if (N === 'RAISE') { const how = e.args[0].v; if (how === 'IGNORE') throw new IgnoreRow(); fail(e.args[1] ? S(evalExpr(e.args[1], env, ctx)) : 'RAISE(' + how + ')'); }
  if (N === 'COALESCE' || N === 'IFNULL' || N === 'NVL' || N === 'ISNULL') { for (const x of e.args) { const v = evalExpr(x, env, ctx); if (v !== null && v !== undefined) return v; } return null; }
  if (N === 'IIF' || N === 'IF') { if (e.args.length !== 3) fail(`${N}(condition, then, else) takes 3 values`); return evalExpr(truth(evalExpr(e.args[0], env, ctx)) === true ? e.args[1] : e.args[2], env, ctx); }
  const db = ctx && ctx.db;
  if (db && db.funcs && db.funcs.has(N.toLowerCase())) return db.callUser(N.toLowerCase(), e.args.map(x => evalExpr(x, env, ctx)), ctx);
  const a = e.args.map(x => evalExpr(x, env, ctx)); const s = a[0];
  const nul = a.some(v => v === null || v === undefined);
  const str = x => S(x), n = (x, w) => num(x, w), need = k => { if (a.length < k) fail(`${N}() needs ${k} value${k > 1 ? 's' : ''}`); };
  switch (N) {
    // text
    case 'UPPER': case 'UCASE': return nul ? null : str(s).toUpperCase();
    case 'LOWER': case 'LCASE': return nul ? null : str(s).toLowerCase();
    case 'LENGTH': case 'LEN': case 'CHAR_LENGTH': case 'CHARACTER_LENGTH': return nul ? null : [...str(s)].length;
    case 'OCTET_LENGTH': return nul ? null : new TextEncoder().encode(str(s)).length;
    case 'BIT_LENGTH': return nul ? null : new TextEncoder().encode(str(s)).length * 8;
    case 'SUBSTR': case 'SUBSTRING': case 'MID': { if (nul) return null; need(2); const t = str(s); const st = n(a[1]); const L = a.length > 2 ? n(a[2]) : Infinity; if (L < 0) fail('SUBSTRING length cannot be negative');
      if (st <= 0 && N !== 'SUBSTR') { const end = st - 1 + L; return end <= 0 ? '' : t.slice(0, end); } const from = st > 0 ? st - 1 : st < 0 ? Math.max(0, t.length + st) : 0; return t.substr(from, L === Infinity ? undefined : L); }
    case 'TRIM': case 'BTRIM': { if (nul) return null; const c = a.length > 1 ? reEsc(str(a[1])) : '\\s'; return str(s).replace(new RegExp(`^[${c}]+|[${c}]+$`, 'g'), ''); }
    case 'LTRIM': { if (nul) return null; const c = a.length > 1 ? reEsc(str(a[1])) : '\\s'; return str(s).replace(new RegExp(`^[${c}]+`), ''); }
    case 'RTRIM': { if (nul) return null; const c = a.length > 1 ? reEsc(str(a[1])) : '\\s'; return str(s).replace(new RegExp(`[${c}]+$`), ''); }
    case 'REPLACE': return nul ? null : str(s).split(str(a[1])).join(str(a[2] ?? ''));
    case 'INSTR': return nul ? null : str(s).indexOf(str(a[1])) + 1;
    case 'STRPOS': return nul ? null : str(s).indexOf(str(a[1])) + 1;
    case 'POSITION': return nul ? null : str(a[1]).indexOf(str(a[0])) + 1;
    case 'LOCATE': case 'CHARINDEX': return nul ? null : str(a[1]).indexOf(str(a[0]), a[2] ? n(a[2]) - 1 : 0) + 1;
    case 'CONCAT': return a.filter(v => v !== null && v !== undefined).map(str).join('');
    case 'CONCAT_WS': return s === null ? null : a.slice(1).filter(v => v !== null && v !== undefined).map(str).join(str(s));
    case 'LEFT': { if (nul) return null; const k = n(a[1]); const t = str(s); return k >= 0 ? t.slice(0, k) : t.slice(0, Math.max(0, t.length + k)); }
    case 'RIGHT': { if (nul) return null; const k = n(a[1]); const t = str(s); return k >= 0 ? (k ? t.slice(-k) : '') : t.slice(-k); }
    case 'REVERSE': return nul ? null : [...str(s)].reverse().join('');
    case 'LPAD': case 'RPAD': { if (nul) return null; const t = str(s), w = n(a[1]), f = a.length > 2 ? str(a[2]) : ' '; if (t.length >= w) return t.slice(0, w); if (!f) return t; return N === 'LPAD' ? t.padStart(w, f) : t.padEnd(w, f); }
    case 'REPEAT': case 'REPLICATE': return nul ? null : str(s).repeat(Math.max(0, n(a[1])));
    case 'SPACE': return nul ? null : ' '.repeat(Math.max(0, n(s)));
    case 'ASCII': case 'UNICODE': return nul ? null : (str(s).codePointAt(0) ?? 0);
    case 'CHR': case 'CHAR': case 'NCHAR': return nul ? null : String.fromCodePoint(n(s));
    case 'INITCAP': return nul ? null : str(s).toLowerCase().replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_, p, c) => p + c.toUpperCase());
    case 'SPLIT_PART': { if (nul) return null; const parts = str(s).split(str(a[1])); const k = n(a[2]); const x = k > 0 ? parts[k - 1] : parts[parts.length + k]; return x ?? ''; }
    case 'SUBSTRING_INDEX': { if (nul) return null; const parts = str(s).split(str(a[1])); const k = n(a[2]); return k > 0 ? parts.slice(0, k).join(str(a[1])) : parts.slice(k).join(str(a[1])); }
    case 'TRANSLATE': { if (nul) return null; const f = [...str(a[1])], t = [...str(a[2])]; return [...str(s)].map(c => { const i = f.indexOf(c); return i < 0 ? c : (t[i] ?? ''); }).join(''); }
    case 'OVERLAY': { if (nul) return null; const t = str(s), r = str(a[1]), st = n(a[2]) - 1, L = a.length > 3 ? n(a[3]) : r.length; return t.slice(0, st) + r + t.slice(st + L); }
    case 'STARTS_WITH': return nul ? null : str(s).startsWith(str(a[1]));
    case 'ENDS_WITH': return nul ? null : str(s).endsWith(str(a[1]));
    case 'FORMAT': { if (s === null) return null; if (isNum(s) && a.length === 2 && isNum(a[1])) return Number(s).toLocaleString('en-US', { minimumFractionDigits: n(a[1]), maximumFractionDigits: n(a[1]) });
      let k = 1; return str(s).replace(/%([sIL%])/g, (_, c) => c === '%' ? '%' : c === 'L' ? lit(a[k++]) : a[k] === null ? (k++, '') : str(a[k++])); }
    case 'QUOTE_LITERAL': return nul ? null : lit(str(s)); case 'QUOTE_IDENT': return nul ? null : /^[a-z_][a-z0-9_]*$/.test(str(s)) ? str(s) : `"${str(s).replace(/"/g, '""')}"`;
    case 'REGEXP_REPLACE': { if (nul) return null; const fl = str(a[3] ?? ''); return str(s).replace(mkRe(str(a[1]), (fl.includes('g') ? 'g' : '') + (fl.includes('i') ? 'i' : '')), str(a[2]).replace(/\\(\d)/g, '$$$1')); }
    case 'REGEXP_LIKE': return nul ? null : mkRe(str(a[1]), str(a[2] ?? '').includes('i') ? 'i' : '').test(str(s));
    case 'REGEXP_SUBSTR': case 'REGEXP_MATCH': case 'SUBSTRING_REGEX': { if (nul) return null; const m = mkRe(str(a[1]), '').exec(str(s)); return m ? (N === 'REGEXP_MATCH' ? '{' + (m.length > 1 ? m.slice(1) : m).join(',') + '}' : m[0]) : null; }
    case 'REGEXP_COUNT': return nul ? null : (str(s).match(mkRe(str(a[1]), 'g')) || []).length;
    case 'MD5': return nul ? null : md5(str(s));
    case 'TO_HEX': case 'HEX': return nul ? null : (isNum(s) ? Number(s).toString(16) : [...new TextEncoder().encode(str(s))].map(b => b.toString(16).padStart(2, '0')).join(''));
    case 'SOUNDEX': return nul ? null : soundex(str(s));
    case 'GEN_RANDOM_UUID': case 'UUID': case 'NEWID': return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
    // numbers
    case 'ROUND': return nul ? null : (() => { const d = a.length > 1 ? n(a[1]) : 0, m = Math.pow(10, d); const x = n(s); return Math.sign(x) * Math.round(Math.abs(x) * m) / m; })();
    case 'TRUNC': case 'TRUNCATE': if (!nul && isDateStr(s) && !isNum(s)) return dateTrunc(a.length > 1 ? str(a[1]) : 'day', s); return nul ? null : (() => { const d = a.length > 1 ? n(a[1]) : 0, m = Math.pow(10, d); return Math.trunc(n(s) * m) / m; })();
    case 'ABS': return nul ? null : Math.abs(n(s)); case 'FLOOR': return nul ? null : Math.floor(n(s)); case 'CEIL': case 'CEILING': return nul ? null : Math.ceil(n(s));
    case 'MOD': { if (nul) return null; if (n(a[1]) === 0) fail('Division by zero'); return n(a[0]) % n(a[1]); }
    case 'DIV': { if (nul) return null; if (n(a[1]) === 0) fail('Division by zero'); return Math.trunc(n(a[0]) / n(a[1])); }
    case 'POWER': case 'POW': return nul ? null : Math.pow(n(a[0]), n(a[1]));
    case 'SQRT': { if (nul) return null; if (n(s) < 0) fail('SQRT of a negative number'); return Math.sqrt(n(s)); }
    case 'CBRT': return nul ? null : Math.cbrt(n(s));
    case 'LN': { if (nul) return null; if (n(s) <= 0) fail('LN of zero or a negative number'); return Math.log(n(s)); }
    case 'LOG': { if (nul) return null; if (a.length > 1) return Math.log(n(a[1])) / Math.log(n(a[0])); if (n(s) <= 0) fail('LOG of zero or a negative number'); return Math.log10(n(s)); }
    case 'LOG10': return nul ? null : Math.log10(n(s)); case 'LOG2': return nul ? null : Math.log2(n(s));
    case 'EXP': return nul ? null : Math.exp(n(s));
    case 'SIGN': return nul ? null : Math.sign(n(s));
    case 'PI': return Math.PI;
    case 'RANDOM': case 'RAND': return Math.random();
    case 'SIN': case 'COS': case 'TAN': case 'ASIN': case 'ACOS': case 'ATAN': case 'SINH': case 'COSH': case 'TANH': return nul ? null : Math[N.toLowerCase()](n(s));
    case 'COT': return nul ? null : 1 / Math.tan(n(s));
    case 'ATAN2': return nul ? null : Math.atan2(n(a[0]), n(a[1]));
    case 'DEGREES': return nul ? null : n(s) * 180 / Math.PI; case 'RADIANS': return nul ? null : n(s) * Math.PI / 180;
    case 'GCD': case 'LCM': { if (nul) return null; let x = Math.abs(n(a[0])), y = Math.abs(n(a[1])); const p = x * y; while (y) [x, y] = [y, x % y]; return N === 'GCD' ? x : (x ? p / x : 0); }
    case 'FACTORIAL': { if (nul) return null; let r = 1; for (let i = 2; i <= n(s); i++) r *= i; return r; }
    case 'WIDTH_BUCKET': { if (nul) return null; const [x, lo, hi, k] = a.map(v => n(v)); if (x < lo) return 0; if (x >= hi) return k + 1; return Math.floor((x - lo) / (hi - lo) * k) + 1; }
    case 'GREATEST': case 'MAX': { const v = a.filter(x => x !== null && x !== undefined); return v.length ? v.reduce((m, x) => compare(x, m) > 0 ? x : m) : null; }
    case 'LEAST': case 'MIN': { const v = a.filter(x => x !== null && x !== undefined); return v.length ? v.reduce((m, x) => compare(x, m) < 0 ? x : m) : null; }
    // nulls and choices
    case 'NULLIF': return compare(a[0], a[1]) === 0 ? null : a[0];
    case 'NVL2': return a[0] !== null && a[0] !== undefined ? a[1] : a[2];
    case 'DECODE': { for (let i = 1; i + 1 < a.length; i += 2) if (compare(s, a[i]) === 0 || (s === null && a[i] === null)) return a[i + 1]; return a.length % 2 === 0 ? a[a.length - 1] : null; }
    case 'CHOOSE': return nul ? null : a[n(s)] ?? null;
    // dates
    case 'CURRENT_DATE': case 'CURDATE': case 'TODAY': return fmtDate(new Date());
    case 'NOW': case 'CURRENT_TIMESTAMP': case 'GETDATE': case 'SYSDATETIME': case 'LOCALTIMESTAMP': case 'STATEMENT_TIMESTAMP': case 'TRANSACTION_TIMESTAMP': case 'CLOCK_TIMESTAMP': return fmtTs(new Date()).slice(0, 19);
    case 'CURRENT_TIME': case 'CURTIME': return fmtTs(new Date()).slice(11, 19);
    case 'YEAR': case 'MONTH': case 'DAY': case 'HOUR': case 'MINUTE': case 'SECOND': case 'QUARTER': case 'WEEK': case 'DOW': case 'ISODOW': case 'DOY': case 'EPOCH': case 'DAYOFWEEK': case 'DAYOFYEAR': case 'DAYOFMONTH': case 'WEEKDAY': case 'MILLISECONDS': case 'DECADE': case 'CENTURY': case 'ISOYEAR':
      return nul ? null : datePart(N, s);
    case 'DATE_PART': case 'DATEPART': return nul ? null : datePart(str(a[0]).toUpperCase(), a[1]);
    case 'DATE_TRUNC': return nul ? null : dateTrunc(str(a[0]), a[1]);
    case 'DATE': return nul ? null : (str(s).toLowerCase() === 'now' ? fmtDate(new Date()) : fmtDate(toDate(s)));
    case 'TIME': return nul ? null : (hasTime(s) ? fmtTs(toDate(s)).slice(11, 19) : castTo(s, 'TIME'));
    case 'DATETIME': return nul ? null : (str(s).toLowerCase() === 'now' ? fmtTs(new Date()).slice(0, 19) : fmtTs(toDate(s)));
    case 'DATE_ADD': case 'ADDDATE': case 'DATE_SUB': case 'SUBDATE': { if (nul) return null; const iv = a[1] instanceof Interval ? a[1] : new Interval(0, n(a[1]), 0); return addInterval(s, iv, N === 'DATE_SUB' || N === 'SUBDATE' ? -1 : 1); }
    case 'DATEADD': { if (nul) return null; const u = str(a[0]).toUpperCase().replace(/S$/, ''); return addInterval(a[2], parseInterval(n(a[1]), { YY: 'YEAR', YYYY: 'YEAR', MM: 'MONTH', M: 'MONTH', DD: 'DAY', D: 'DAY', HH: 'HOUR', MI: 'MINUTE', SS: 'SECOND', WK: 'WEEK', QQ: 'QUARTER' }[u] || u)); }
    case 'ADD_MONTHS': return nul ? null : addInterval(s, new Interval(n(a[1]), 0, 0));
    case 'DATEDIFF': { if (nul) return null; if (a.length === 3) { const u = str(a[0]).toUpperCase(), x = toDate(a[1]), y = toDate(a[2]); const days = Math.round((y - x) / 864e5);
        return { YEAR: y.getUTCFullYear() - x.getUTCFullYear(), MONTH: (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + y.getUTCMonth() - x.getUTCMonth(), WEEK: Math.trunc(days / 7), HOUR: Math.trunc((y - x) / 36e5), MINUTE: Math.trunc((y - x) / 6e4), SECOND: Math.trunc((y - x) / 1e3) }[u.replace(/S$/, '')] ?? days; }
      return Math.round((toDate(fmtDate(toDate(a[0]))) - toDate(fmtDate(toDate(a[1])))) / 864e5); }
    case 'MONTHS_BETWEEN': { if (nul) return null; const x = toDate(a[0]), y = toDate(a[1]); return (x.getUTCFullYear() - y.getUTCFullYear()) * 12 + x.getUTCMonth() - y.getUTCMonth() + (x.getUTCDate() - y.getUTCDate()) / 31; }
    case 'AGE': { if (s === null) return null; const x = toDate(a.length > 1 ? a[0] : fmtDate(new Date())), y = toDate(a.length > 1 ? a[1] : a[0]);
      let m = (x.getUTCFullYear() - y.getUTCFullYear()) * 12 + x.getUTCMonth() - y.getUTCMonth(), d = x.getUTCDate() - y.getUTCDate(); if (d < 0) { m--; d += new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), 0)).getUTCDate(); } return new Interval(m, d, 0); }
    case 'MAKE_DATE': case 'DATEFROMPARTS': return nul ? null : fmtDate(toDate(`${pad(n(a[0]), 4)}-${pad(n(a[1]))}-${pad(n(a[2]))}`));
    case 'MAKE_TIMESTAMP': return nul ? null : fmtTs(toDate(`${pad(n(a[0]), 4)}-${pad(n(a[1]))}-${pad(n(a[2]))} ${pad(n(a[3]))}:${pad(n(a[4]))}:${pad(Math.floor(n(a[5])))}`));
    case 'MAKE_INTERVAL': return new Interval(n(a[0] ?? 0) * 12 + n(a[1] ?? 0), n(a[2] ?? 0) * 7 + n(a[3] ?? 0), n(a[4] ?? 0) * 3600 + n(a[5] ?? 0) * 60 + n(a[6] ?? 0));
    case 'LAST_DAY': case 'EOMONTH': { if (nul) return null; const d = toDate(s); return fmtDate(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); }
    case 'TO_DATE': return nul ? null : fmtDate(parseByFormat(str(s), a[1] ? str(a[1]) : null));
    case 'TO_TIMESTAMP': return nul ? null : (a.length === 1 && isNum(s) ? fmtTs(new Date(n(s) * 1000)) : fmtTs(parseByFormat(str(s), a[1] ? str(a[1]) : null)));
    case 'STR_TO_DATE': return nul ? null : fmtDate(parseByFormat(str(s), str(a[1]).replace(/%Y/g, 'YYYY').replace(/%m/g, 'MM').replace(/%d/g, 'DD')));
    case 'TO_CHAR': case 'DATE_FORMAT': case 'STRFTIME': { if (nul) return null; if (N === 'STRFTIME') { const f = str(a[0]), v = str(a[1]).toLowerCase() === 'now' ? fmtTs(new Date()) : a[1]; const d = toDate(v); return f.replace(/%([YmdHMSjwWs%])/g, (_, c) => ({ Y: pad(d.getUTCFullYear(), 4), m: pad(d.getUTCMonth() + 1), d: pad(d.getUTCDate()), H: pad(d.getUTCHours()), M: pad(d.getUTCMinutes()), S: pad(d.getUTCSeconds()), j: pad(datePart('DOY', v), 3), w: String(d.getUTCDay()), W: pad(datePart('WEEK', v)), s: String(Math.floor(d / 1000)), '%': '%' })[c]); }
      if (N === 'DATE_FORMAT') { const d = toDate(s); return str(a[1]).replace(/%([YymdeHhiIsSpMbDaWjc%])/g, (_, c) => toChar(fmtTs(d), { Y: 'YYYY', y: 'YY', m: 'MM', d: 'DD', e: 'FMDD', H: 'HH24', h: 'HH12', I: 'HH12', i: 'MI', s: 'SS', S: 'SS', p: 'AM', M: 'FMMonth', b: 'Mon', D: 'DD', a: 'Dy', W: 'FMDay', j: 'DDD', c: 'FMMM' }[c] || c).trim()); }
      return toChar(s, a[1] != null ? str(a[1]) : null); }
    case 'TO_NUMBER': return nul ? null : num(str(s).replace(/[^0-9eE.+-]/g, ''));
    case 'EXTRACT': return nul ? null : datePart(str(a[0]).toUpperCase(), a[1]);
    case 'JULIANDAY': return nul ? null : toDate(s) / 864e5 + 2440587.5;
    case 'UNIX_TIMESTAMP': return Math.floor((a.length ? toDate(s) : new Date()) / 1000);
    case 'GENERATE_SERIES': fail('generate_series(...) gives rows: use it in FROM, e.g. SELECT * FROM generate_series(1, 5)');
    // JSON
    case 'JSON_OBJECT': case 'JSON_BUILD_OBJECT': case 'JSONB_BUILD_OBJECT': { const o = {}; for (let i = 0; i + 1 < a.length; i += 2) o[str(a[i])] = jsonVal(a[i + 1]); return JSON.stringify(o); }
    case 'JSON_ARRAY': case 'JSON_BUILD_ARRAY': case 'JSONB_BUILD_ARRAY': return JSON.stringify(a.map(jsonVal));
    case 'JSON_EXTRACT': case 'JSON_VALUE': case 'JSON_QUERY': case 'JSONB_EXTRACT_PATH': case 'JSON_EXTRACT_PATH': case 'JSON_EXTRACT_PATH_TEXT': case 'JSONB_EXTRACT_PATH_TEXT': { if (nul) return null;
      let o; try { o = JSON.parse(str(s)); } catch (_) { fail(`${lit(s)} is not JSON`); }
      const path = a.length === 2 && /^\$/.test(str(a[1])) ? [...str(a[1]).matchAll(/\.([A-Za-z_]\w*)|\[(\d+)\]|\["([^"]+)"\]/g)].map(m => m[1] ?? (m[2] != null ? Number(m[2]) : m[3])) : a.slice(1).map(x => isNum(x) ? Number(x) : str(x));
      for (const k of path) { if (o == null) return null; o = o[k]; } if (o === undefined || o === null) return null;
      return /TEXT$|VALUE$/.test(N) ? (typeof o === 'object' ? JSON.stringify(o) : String(o)) : JSON.stringify(o); }
    case 'JSON_TYPEOF': case 'JSONB_TYPEOF': case 'JSON_TYPE': { if (nul) return null; const o = JSON.parse(str(s)); return o === null ? 'null' : Array.isArray(o) ? 'array' : typeof o; }
    case 'JSON_ARRAY_LENGTH': case 'JSONB_ARRAY_LENGTH': case 'JSON_LENGTH': { if (nul) return null; const o = JSON.parse(str(s)); return Array.isArray(o) ? o.length : Object.keys(o).length; }
    case 'TO_JSON': case 'TO_JSONB': return nul ? 'null' : JSON.stringify(jsonVal(s));
    case 'JSON_VALID': case 'ISJSON': { if (nul) return null; try { JSON.parse(str(s)); return true; } catch (_) { return false; } }
    // sequences, the session
    case 'NEXTVAL': case 'CURRVAL': case 'SETVAL': case 'LASTVAL': if (!db) fail(`${N}() needs a database`); return db.seqCall(N, ...a);
    case 'CURRENT_USER': case 'USER': case 'SESSION_USER': case 'SYSTEM_USER': return 'student';
    case 'CURRENT_SCHEMA': case 'CURRENT_DATABASE': case 'DATABASE': case 'SCHEMA': case 'DB_NAME': return 'public';
    case 'VERSION': return 'Algorithm Bench SQL (PostgreSQL-flavoured, in your browser)';
    case 'TYPEOF': case 'PG_TYPEOF': return s === null ? 'null' : typeof s === 'number' ? (Number.isInteger(s) ? 'integer' : 'real') : typeof s === 'boolean' ? 'boolean' : s instanceof Interval ? 'interval' : isDateStr(s) ? (hasTime(s) ? 'timestamp' : 'date') : 'text';
    case 'ROW_COUNT': case 'CHANGES': case 'FOUND_ROWS': return db ? db.lastCount || 0 : 0;
    case 'LAST_INSERT_ID': case 'LAST_INSERT_ROWID': case 'SCOPE_IDENTITY': return db ? db.lastId ?? null : null;
    case 'SLEEP': case 'PG_SLEEP': return null;
  }
  fail(`Unknown function ${N}()` + (db && db.funcs && db.funcs.size ? ` (your functions: ${[...db.funcs.values()].map(f => f.name).join(', ')})` : ''));
}
export class IgnoreRow extends Error {}
const jsonVal = v => { if (typeof v === 'string') { const t = v.trim(); if (/^[[{]/.test(t)) { try { return JSON.parse(t); } catch (_) {} } } return v instanceof Interval ? v.toString() : v ?? null; };
function datePart(F, v) {
  if (v instanceof Interval) { const map = { YEAR: Math.trunc(v.m / 12), MONTH: v.m % 12, DAY: v.d, HOUR: Math.floor(v.s / 3600), MINUTE: Math.floor(v.s % 3600 / 60), SECOND: v.s % 60, EPOCH: v.total() }; if (F in map) return map[F]; fail(`EXTRACT(${F}) of an interval`); }
  const d = toDate(v); const day0 = Date.UTC(d.getUTCFullYear(), 0, 1);
  switch (F) {
    case 'YEAR': case 'YEARS': return d.getUTCFullYear(); case 'MONTH': case 'MONTHS': return d.getUTCMonth() + 1; case 'DAY': case 'DAYS': case 'DAYOFMONTH': return d.getUTCDate();
    case 'HOUR': case 'HOURS': return d.getUTCHours(); case 'MINUTE': case 'MINUTES': return d.getUTCMinutes(); case 'SECOND': case 'SECONDS': return d.getUTCSeconds() + d.getUTCMilliseconds() / 1000;
    case 'MILLISECONDS': return d.getUTCSeconds() * 1000 + d.getUTCMilliseconds();
    case 'QUARTER': return Math.floor(d.getUTCMonth() / 3) + 1; case 'DOW': return d.getUTCDay(); case 'ISODOW': return d.getUTCDay() || 7; case 'DAYOFWEEK': return d.getUTCDay() + 1; case 'WEEKDAY': return (d.getUTCDay() + 6) % 7;
    case 'DOY': case 'DAYOFYEAR': return Math.floor((d - day0) / 864e5) + 1;
    case 'WEEK': case 'ISOYEAR': { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const dn = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - dn); if (F === 'ISOYEAR') return t.getUTCFullYear(); return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); }
    case 'EPOCH': return d / 1000; case 'DECADE': return Math.floor(d.getUTCFullYear() / 10); case 'CENTURY': return Math.ceil(d.getUTCFullYear() / 100);
  }
  fail(`Unknown date part ${F} (YEAR, MONTH, DAY, HOUR, MINUTE, SECOND, QUARTER, WEEK, DOW, DOY, EPOCH)`);
}
function dateTrunc(unit, v) { const d = toDate(v); const u = String(unit).toUpperCase().replace(/S$/, ''); const Y = d.getUTCFullYear(), M = d.getUTCMonth();
  const r = { YEAR: Date.UTC(Y, 0, 1), QUARTER: Date.UTC(Y, M - M % 3, 1), MONTH: Date.UTC(Y, M, 1), WEEK: Date.UTC(Y, M, d.getUTCDate() - ((d.getUTCDay() + 6) % 7)), DAY: Date.UTC(Y, M, d.getUTCDate()), DD: Date.UTC(Y, M, d.getUTCDate()), MM: Date.UTC(Y, M, 1), YYYY: Date.UTC(Y, 0, 1),
    HOUR: Date.UTC(Y, M, d.getUTCDate(), d.getUTCHours()), MINUTE: Date.UTC(Y, M, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()), SECOND: Date.UTC(Y, M, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()), DECADE: Date.UTC(Y - Y % 10, 0, 1), CENTURY: Date.UTC(Y - (Y - 1) % 100, 0, 1) }[u];
  if (r === undefined) fail(`DATE_TRUNC: unknown unit '${unit}'`); return /HOUR|MINUTE|SECOND/.test(u) || hasTime(v) ? fmtTs(new Date(r)) : fmtDate(new Date(r)); }
function parseByFormat(s, f) {
  if (!f) return toDate(s);
  const pos = {}; let re = ''; const parts = f.match(/YYYY|YY|MM|DD|HH24|HH12|HH|MI|SS|MON|Mon|[^A-Za-z]+|[A-Za-z]/g) || [];
  for (const p of parts) { if (/^(YYYY|YY|MM|DD|HH24|HH12|HH|MI|SS)$/.test(p)) { pos[p] = Object.keys(pos).length + 1; re += p === 'YYYY' ? '(\\d{4})' : '(\\d{1,2})'; } else if (/^mon$/i.test(p)) { pos.MON = Object.keys(pos).length + 1; re += '([A-Za-z]{3})'; } else re += reEsc(p); }
  const m = new RegExp('^\\s*' + re + '\\s*$').exec(s); if (!m) fail(`'${s}' does not match the format '${f}'`);
  const g = k => pos[k] ? m[pos[k]] : null; const mon = g('MON') ? ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(g('MON').toLowerCase()) + 1 : null;
  const y = g('YYYY') ? +g('YYYY') : g('YY') ? 2000 + +g('YY') : 1970;
  return toDate(`${pad(y, 4)}-${pad(mon || +(g('MM') || 1))}-${pad(+(g('DD') || 1))} ${pad(+(g('HH24') || g('HH12') || g('HH') || 0))}:${pad(+(g('MI') || 0))}:${pad(+(g('SS') || 0))}`); }
function soundex(s) { const t = s.toUpperCase().replace(/[^A-Z]/g, ''); if (!t) return ''; const c = { B: 1, F: 1, P: 1, V: 1, C: 2, G: 2, J: 2, K: 2, Q: 2, S: 2, X: 2, Z: 2, D: 3, T: 3, L: 4, M: 5, N: 5, R: 6 };
  let r = t[0], last = c[t[0]] || 0; for (const ch of t.slice(1)) { const d = c[ch] || 0; if (d && d !== last) r += d; if (ch !== 'H' && ch !== 'W') last = d; } return (r + '000').slice(0, 4); }
function md5(str) { const k = [], s = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]; for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  const b = [...new TextEncoder().encode(str)]; const L = b.length * 8; b.push(0x80); while (b.length % 64 !== 56) b.push(0); for (let i = 0; i < 8; i++) b.push(i < 4 ? (L >>> (8 * i)) & 255 : 0);
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let o = 0; o < b.length; o += 64) { const M = []; for (let i = 0; i < 16; i++) M[i] = b[o + i * 4] | b[o + i * 4 + 1] << 8 | b[o + i * 4 + 2] << 16 | b[o + i * 4 + 3] << 24; let [A, B, C, D] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) { let F, g; if (i < 16) { F = (B & C) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; } else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; } else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + k[i] + M[g]) >>> 0; A = D; D = C; C = B; const r = s[(i >> 4) * 4 + (i & 3)]; B = (B + ((F << r) | (F >>> (32 - r)))) >>> 0; }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0; }
  return [a0, b0, c0, d0].map(x => [0, 1, 2, 3].map(i => ((x >>> (8 * i)) & 255).toString(16).padStart(2, '0')).join('')).join(''); }
function findGrp(env) { for (let e = env; e; e = e.outer) if (e.grp) return e.grp; return null; }
// an aggregate over rows: each row gives a value (and, with ORDER BY inside, sort keys); FILTER drops rows first
function aggregate(e, rows, cols, env, ctx) {
  const sub = { inAgg: true, db: ctx.db, outerCtx: ctx }; const items = [];
  const valExpr = e.within && ['PERCENTILE_CONT', 'PERCENTILE_DISC', 'MODE'].includes(e.name) ? e.order[0].e : e.args[0];
  for (const r of rows) { const renv = { cols, row: r, outer: env.outer };
    if (e.filter && truth(evalExpr(e.filter, renv, sub)) !== true) continue;
    items.push({ v: e.star ? 1 : valExpr ? evalExpr(valExpr, renv, sub) : 1, w: e.args[1] && ['CORR', 'COVAR_POP', 'COVAR_SAMP', 'REGR_SLOPE', 'REGR_INTERCEPT', 'REGR_COUNT', 'REGR_R2', 'JSON_OBJECT_AGG', 'JSON_OBJECTAGG'].includes(e.name) ? evalExpr(e.args[1], renv, sub) : undefined,
      ord: e.order ? e.order.map(o => evalExpr(o.e, renv, sub)) : null }); }
  return aggFinish(e, items, env, ctx);
}
function sortItems(items, order) { return items.map((it, n) => ({ it, n })).sort((x, y) => { for (let j = 0; j < order.length; j++) { const { desc, nulls } = order[j]; const a = x.it.ord[j], b = y.it.ord[j];
  const an = a === null || a === undefined, bn = b === null || b === undefined; if (an || bn) { if (an && bn) continue; const nf = nulls ? nulls === 'FIRST' : desc; return (an ? -1 : 1) * (nf ? 1 : -1); }
  const c = compare(a, b); if (c) return desc ? -c : c; } return x.n - y.n; }).map(o => o.it); }
export function aggFinish(e, items, env, ctx) {
  const N = e.name;
  if (e.order) items = sortItems(items, e.order);
  if (N === 'COUNT' && e.star) return items.length;
  const nn = items.filter(i => i.v !== null && i.v !== undefined);
  let vals = nn.map(i => i.v);
  if (e.distinct) { const seen = new Set(); vals = vals.filter(v => { const k = JSON.stringify(v); if (seen.has(k)) return false; seen.add(k); return true; }); }
  const nums = () => vals.map(v => num(v, N));
  const mean = x => x.reduce((s, v) => s + v, 0) / x.length;
  const varc = (x, samp) => { if (x.length < (samp ? 2 : 1)) return null; const m = mean(x); return x.reduce((s, v) => s + (v - m) ** 2, 0) / (x.length - (samp ? 1 : 0)); };
  const pair = () => items.filter(i => i.v !== null && i.v !== undefined && i.w !== null && i.w !== undefined).map(i => [num(i.v), num(i.w)]);
  switch (N) {
    case 'COUNT': return vals.length;
    case 'COUNT_IF': return vals.filter(v => truth(v) === true).length;
    case 'SUM': { if (!vals.length) return null; if (vals[0] instanceof Interval) return vals.reduce((s, v) => s.plus(v), new Interval()); return nums().reduce((s, v) => s + v, 0); }
    case 'AVG': return vals.length ? mean(nums()) : null;
    case 'PRODUCT': return vals.length ? nums().reduce((s, v) => s * v, 1) : null;
    case 'MIN': return vals.length ? vals.reduce((m, v) => compare(v, m) < 0 ? v : m) : null;
    case 'MAX': return vals.length ? vals.reduce((m, v) => compare(v, m) > 0 ? v : m) : null;
    case 'BOOL_AND': case 'EVERY': return vals.length ? vals.every(v => truth(v) === true) : null;
    case 'BOOL_OR': return vals.length ? vals.some(v => truth(v) === true) : null;
    case 'BIT_AND': return vals.length ? nums().reduce((s, v) => s & v) : null; case 'BIT_OR': return vals.length ? nums().reduce((s, v) => s | v) : null; case 'BIT_XOR': return vals.length ? nums().reduce((s, v) => s ^ v) : null;
    case 'ANY_VALUE': return vals.length ? vals[0] : null;
    case 'STDDEV': case 'STDDEV_SAMP': { const v = varc(nums(), true); return v === null ? null : Math.sqrt(v); }
    case 'STDDEV_POP': { const v = varc(nums(), false); return v === null ? null : Math.sqrt(v); }
    case 'VARIANCE': case 'VAR_SAMP': return varc(nums(), true);
    case 'VAR_POP': return varc(nums(), false);
    case 'MEDIAN': case 'PERCENTILE_CONT': case 'PERCENTILE_DISC': {
      const f = N === 'MEDIAN' ? 0.5 : num(evalExpr(e.args[0], env, ctx)); if (f < 0 || f > 1) fail(`${N}: the fraction must be between 0 and 1`);
      let x = N === 'MEDIAN' ? nums().sort((p, q) => p - q) : vals.slice(); if (!x.length) return null;
      if (N === 'PERCENTILE_DISC') { const i = Math.max(0, Math.ceil(f * x.length) - 1); return x[i]; }
      x = x.map(Number); const p = f * (x.length - 1), lo = Math.floor(p), hi = Math.ceil(p); return x[lo] + (x[hi] - x[lo]) * (p - lo); }
    case 'MODE': { const c = new Map(); let best = null, bn = 0; for (const v of vals) { const k = JSON.stringify(v); const n = (c.get(k) || 0) + 1; c.set(k, n); if (n > bn) { bn = n; best = v; } } return best; }
    case 'CORR': case 'COVAR_POP': case 'COVAR_SAMP': case 'REGR_SLOPE': case 'REGR_INTERCEPT': case 'REGR_COUNT': case 'REGR_R2': {   // (y, x)
      const P = pair(); if (N === 'REGR_COUNT') return P.length; if (P.length < (N === 'COVAR_SAMP' ? 2 : 1)) return null;
      const my = mean(P.map(p => p[0])), mx = mean(P.map(p => p[1])); const sxy = P.reduce((s, [y, x]) => s + (x - mx) * (y - my), 0), sxx = P.reduce((s, [, x]) => s + (x - mx) ** 2, 0), syy = P.reduce((s, [y]) => s + (y - my) ** 2, 0);
      if (N === 'COVAR_POP') return sxy / P.length; if (N === 'COVAR_SAMP') return sxy / (P.length - 1);
      if (N === 'REGR_SLOPE') return sxx ? sxy / sxx : null; if (N === 'REGR_INTERCEPT') return sxx ? my - sxy / sxx * mx : null;
      const r = sxx && syy ? sxy / Math.sqrt(sxx * syy) : null; return N === 'REGR_R2' ? (r === null ? null : r * r) : r; }
    case 'ARRAY_AGG': { const all = (e.distinct ? vals : items.map(i => i.v)); return items.length ? '{' + all.map(v => v === null || v === undefined ? 'NULL' : /[,{}"\s]/.test(S(v)) ? `"${S(v).replace(/"/g, '\\"')}"` : S(v)).join(',') + '}' : null; }
    case 'JSON_AGG': case 'JSONB_AGG': case 'JSON_ARRAYAGG': return items.length ? JSON.stringify((e.distinct ? vals : items.map(i => i.v)).map(jsonVal)) : null;
    case 'JSON_OBJECT_AGG': case 'JSON_OBJECTAGG': { if (!items.length) return null; const o = {}; for (const i of items) if (i.v !== null) o[S(i.v)] = jsonVal(i.w); return JSON.stringify(o); }
    default: { const sep = e.args[1] ? S(evalExpr(e.args[1], env, ctx)) : (N === 'GROUP_CONCAT' ? ',' : ''); return vals.length ? vals.map(S).join(sep) : null; }   // GROUP_CONCAT, STRING_AGG, LISTAGG
  }
}
// the aggregates an expression needs from its group; a window function is not one, but its arguments may hold some
function collectAggs(e, out) {
  if (!e || typeof e !== 'object') return out;
  if (e.k === 'fn' && e.over) { e.args.forEach(a => collectAggs(a, out)); (e.over.partition || []).forEach(p => collectAggs(p, out)); (e.over.order || []).forEach(o => collectAggs(o.e, out)); return out; }
  if (e.k === 'fn' && AGGS.has(e.name) && !((e.name === 'MIN' || e.name === 'MAX') && e.args.length > 1)) { out.push(e); return out; }
  if (e.k === 'sub' || e.k === 'exists' || e.q) return out;   // aggregates inside a subquery belong to it
  for (const v of Object.values(e)) { if (Array.isArray(v)) v.forEach(x => Array.isArray(x) ? x.forEach(y => collectAggs(y, out)) : collectAggs(x, out)); else if (v && typeof v === 'object' && v.k) collectAggs(v, out); }
  return out;
}
function collectWins(e, out) {
  if (!e || typeof e !== 'object') return out;
  if (e.k === 'fn' && e.over) { out.push(e); return out; }
  if (e.k === 'sub' || e.k === 'exists' || e.q) return out;
  for (const v of Object.values(e)) { if (Array.isArray(v)) v.forEach(x => Array.isArray(x) ? x.forEach(y => collectWins(y, out)) : collectWins(x, out)); else if (v && typeof v === 'object' && v.k) collectWins(v, out); }
  return out;
}
const hasSub = e => !!e && typeof e === 'object' && (e.k === 'sub' || e.k === 'exists' || (e.k === 'quant' && e.query) || (e.k === 'in' && e.q) || Object.values(e).some(v => Array.isArray(v) ? v.some(x => Array.isArray(x) ? x.some(hasSub) : hasSub(x)) : (v && typeof v === 'object' && v.k && hasSub(v))));
const colRefs = (e, out = []) => { if (!e || typeof e !== 'object') return out; if (e.k === 'col') { out.push(e); return out; } if (e.q || e.query) return out;
  for (const v of Object.values(e)) { if (Array.isArray(v)) v.forEach(x => Array.isArray(x) ? x.forEach(y => colRefs(y, out)) : colRefs(x, out)); else if (v && typeof v === 'object' && v.k) colRefs(v, out); } return out; };
export const conjuncts = e => !e ? [] : (e.k === 'bin' && e.op === 'AND') ? [...conjuncts(e.l), ...conjuncts(e.r)] : [e];
export const andAll = list => list.reduce((a, b) => a ? { k: 'bin', op: 'AND', l: a, r: b } : b, null);
/* ---------------- database ---------------- */
const DEF = { default: true };   // DEFAULT written where a value goes
const MODIFYING = new Set(['insert', 'update', 'delete', 'merge', 'truncate', 'call', 'alter']);
const STRUCTURAL = new Set(['createTable', 'createIndex', 'createView', 'drop', 'alter', 'alterSequence', 'renameObject', 'createSequence', 'createDomain', 'createType', 'createFunction', 'createTrigger', 'createAssertion', 'refresh']);
const selectStar = from => ({ type: 'select', distinct: false, items: [{ star: true }], from, where: null, groupBy: null, having: null, orderBy: null, limit: null, offset: null });
const newTable = (name, cols) => ({ name, cols, pk: [], pkName: null, uniques: [], uniqueNames: [], fks: [], checks: [], checkNames: [], rows: [] });
const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function cloneTable(t) { return { ...t, cols: t.cols.map(c => ({ ...c, auto: c.auto && { ...c.auto } })), pk: t.pk.slice(), uniques: t.uniques.map(u => u.slice()), uniqueNames: t.uniqueNames.slice(), fks: t.fks.map(f => ({ ...f })), checks: t.checks.slice(), checkNames: t.checkNames.slice(), rows: t.rows.map(r => r.slice()) }; }
function cmpOrd(a, b, order) { for (let j = 0; j < order.length; j++) { const { desc, nulls } = order[j]; const x = a[j], y = b[j];
  const xn = x === null || x === undefined, yn = y === null || y === undefined; if (xn || yn) { if (xn && yn) continue; const nf = nulls ? nulls === 'FIRST' : desc; return (xn ? -1 : 1) * (nf ? 1 : -1); }
  const c = compare(x, y); if (c) return desc ? -c : c; } return 0; }
// a column's type from the values a query gave it (CREATE TABLE ... AS)
function inferType(rows, i) { const v = rows.map(r => r[i]).filter(x => x !== null && x !== undefined); if (!v.length) return 'TEXT';
  if (v.every(x => typeof x === 'boolean')) return 'BOOLEAN'; if (v.every(x => typeof x === 'number')) return v.every(Number.isInteger) ? 'INTEGER' : 'NUMERIC';
  if (v.every(x => x instanceof Interval)) return 'INTERVAL'; if (v.every(isDateStr)) return v.some(hasTime) ? 'TIMESTAMP' : 'DATE'; return 'TEXT'; }

export class Database {
  constructor() { this.tables = new Map(); this.views = new Map(); this.indexes = []; this.seqs = new Map(); this.types = new Map(); this.domains = new Map(); this.funcs = new Map(); this.triggers = []; this.assertions = []; this.journal = null; this.outerEnv = null; }
  table(name, need = true) { const t = this.tables.get(String(name).toLowerCase());
    if (!t && need) { if (this.views.has(String(name).toLowerCase())) fail(`${name} is a view: change the table it reads from instead`);
      fail(`There is no table "${name}"${this.tables.size ? ' (tables: ' + [...this.tables.values()].map(t => t.name).join(', ') + ')' : ''}`); }
    return t; }
  // everything a transaction or a failed statement must be able to put back
  snapshot() { return { tables: new Map([...this.tables].map(([k, t]) => [k, cloneTable(t)])), views: new Map(this.views), indexes: this.indexes.slice(), seqs: new Map([...this.seqs].map(([k, s]) => [k, { ...s }])),
    types: new Map(this.types), domains: new Map(this.domains), funcs: new Map(this.funcs), triggers: this.triggers.slice(), assertions: this.assertions.slice() }; }
  restore(s) { const c = { ...s, tables: new Map([...s.tables].map(([k, t]) => [k, cloneTable(t)])), seqs: new Map([...s.seqs].map(([k, x]) => [k, { ...x }])) };
    for (const k of ['tables', 'views', 'indexes', 'seqs', 'types', 'domains', 'funcs', 'triggers', 'assertions']) this[k] = c[k]; this.planCache = null; }
  clone() { const d = new Database(); d.restore(this.snapshot()); return d; }

  // run a whole script; every statement gives one result, the first error stops the rest
  run(src, opts = {}) {
    let stmts; try { stmts = parseScript(src); } catch (e) { return [{ kind: 'error', msg: e.message }]; }
    const out = [];
    for (const st of stmts) {
      try { out.push({ ...this.execTop(st, opts), text: st.text }); }
      catch (e) { if (!(e instanceof SqlError)) console.error(e); out.push({ kind: 'error', msg: e instanceof RangeError ? 'The query went too deep (a recursion with no end?)' : e.message, text: st.text }); break; }
    }
    return out;
  }
  // one statement, all or nothing: a failure puts back every change it made
  execTop(st, opts) {
    this.journal = []; this.dmlCtes = st.withs ? this.cteMap(st.withs, st.recursive, new Map()) : null;
    const snap = STRUCTURAL.has(st.type) ? this.snapshot() : null;
    try { const r = this.exec(st, opts); if (this.assertions.length && (MODIFYING.has(st.type) || st.type === 'query' && false)) this.checkAssertions(); return r; }
    catch (e) { const j = this.journal || []; this.journal = null; for (let i = j.length - 1; i >= 0; i--) j[i](); if (snap) this.restore(snap); throw e; }
    finally { this.journal = null; this.dmlCtes = null; this.outerEnv = null; }
  }
  log(undo) { if (this.journal) this.journal.push(undo); }
  addRow(t, row) { t.rows.push(row); this.log(() => { const i = t.rows.lastIndexOf(row); if (i >= 0) t.rows.splice(i, 1); }); }
  setRow(t, r, nr) { const old = r.slice(); r.splice(0, r.length, ...nr); this.log(() => r.splice(0, r.length, ...old)); }
  setRows(t, rows) { const old = t.rows; t.rows = rows; this.log(() => { t.rows = old; }); }
  cteMap(withs, recursive, base) { const ctes = new Map(base); for (const w of withs) ctes.set(w.name.toLowerCase(), { name: w.name, cols: w.cols, q: w.q, recursive, rel: null, scope: ctes }); return ctes; }
  execInner(st) { if (st.type === 'query') return this.query(st.q, this.outerEnv, { db: this }); return this.exec(st); }
  exec(st, opts = {}) {
    switch (st.type) {
      case 'noop': return { kind: 'ok', msg: st.msg };
      case 'tx': return this.txn(st);
      case 'createTable': return this.createTable(st);
      case 'createIndex': return this.createIndex(st);
      case 'createView': return this.createView(st);
      case 'refresh': { const t = this.table(st.name); if (!t.mview) fail(`${st.name} is not a materialized view`); const r = this.query(t.mview, null, { db: this }); this.setRows(t, r.rows.map(x => x.slice())); return { kind: 'ok', msg: `Materialized view ${t.name} refreshed: ${pl(r.rows.length, 'row')}` }; }
      case 'drop': return this.drop(st);
      case 'alter': return this.alter(st);
      case 'renameObject': return this.renameObject(st);
      case 'insert': return this.insert(st);
      case 'update': return this.update(st);
      case 'delete': return this.del(st);
      case 'merge': return this.merge(st);
      case 'truncate': return this.truncate(st);
      case 'createSequence': return this.createSequence(st);
      case 'alterSequence': return this.alterSequence(st);
      case 'createDomain': { const k = st.name.toLowerCase(); if (this.domains.has(k) || this.types.has(k)) fail(`Type ${st.name} already exists`); this.domains.set(k, { name: st.name, base: st.base, enumVals: st.enumVals, notNull: st.notNull, def: st.def, checks: st.checks }); return { kind: 'ok', msg: `Domain ${st.name} created (${st.base}${st.checks.length ? ' with ' + pl(st.checks.length, 'check') : ''})` }; }
      case 'createType': { const k = st.name.toLowerCase(); if (this.domains.has(k) || this.types.has(k)) fail(`Type ${st.name} already exists`); this.types.set(k, st.vals); return { kind: 'ok', msg: `Type ${st.name} created: ${st.vals.map(lit).join(', ')}` }; }
      case 'createFunction': return this.createFunction(st);
      case 'call': { const k = st.f.name.toLowerCase(); const f = this.funcs.get(k); if (!f) fail(`There is no procedure ${st.f.name}`); const r = this.runUser(k, st.f.args.map(a => evalExpr(a, this.outerEnv, { db: this }))); return { kind: 'ok', msg: `${f.name}() done`, rel: r.rel && r.rel.cols.length ? r.rel : undefined }; }
      case 'createTrigger': return this.createTrigger(st);
      case 'createAssertion': { if (this.assertions.some(a => a.name.toLowerCase() === st.name.toLowerCase())) fail(`Assertion ${st.name} already exists`); const a = { name: st.name, e: st.e }; this.assertions.push(a); try { this.checkAssertions([a]); } catch (e) { this.assertions.pop(); throw e; } return { kind: 'ok', msg: `Assertion ${st.name} created: it is checked after every change` }; }
      case 'show': return this.show(st);
      case 'describe': return this.describe(st);
      case 'explain': case 'query': {
        const trace = { steps: [] }; const ctx = { db: this, trace, ctes: new Map() };
        const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
        const plan = this.plan(st.q, ctx, true);
        const canon = this.plan(st.q, { db: this, ctes: new Map(), noCte: true }, false);
        let rel = null;
        if (st.type === 'query' || st.analyze) rel = this.runPlan(plan, this.outerEnv, ctx);
        const ms = (typeof performance !== 'undefined' ? performance : Date).now() - t0;
        const into = st.q.into || (st.q.wrap && st.q.wrap.into);
        if (into && st.type === 'query') { this.makeTable(into, rel); return { kind: 'ok', msg: `Table ${into} created with ${pl(rel.rows.length, 'row')} (SELECT ... INTO)` }; }
        return { kind: 'rows', rel, plan, steps: trace.steps, ra: raOf(plan), raCanon: raOf(canon), explain: st.type === 'explain', analyze: !!st.analyze, ms, q: st.q };
      }
    }
    fail('Unsupported statement');
  }

  /* ---------- transactions ---------- */
  txn(st) {
    switch (st.op) {
      case 'begin': if (this.txSnap) fail('A transaction is already open: COMMIT or ROLLBACK it first'); this.txSnap = this.snapshot(); this.savepoints = []; return { kind: 'ok', msg: 'Transaction started: ROLLBACK puts everything back, COMMIT keeps it' };
      case 'commit': if (!this.txSnap) return { kind: 'ok', msg: 'No transaction is open: every statement has been committed already' }; this.txSnap = null; this.savepoints = []; return { kind: 'ok', msg: 'Committed' };
      case 'rollback': if (!this.txSnap) return { kind: 'ok', msg: 'No transaction is open, so there is nothing to roll back (outside BEGIN ... COMMIT every statement commits at once)' };
        this.restore(this.txSnap); this.txSnap = null; this.savepoints = []; return { kind: 'ok', msg: 'Rolled back: the database is as it was at BEGIN' };
      case 'savepoint': if (!this.txSnap) fail('SAVEPOINT only works inside a transaction (BEGIN first)'); this.savepoints.push({ name: st.name.toLowerCase(), snap: this.snapshot() }); return { kind: 'ok', msg: `Savepoint ${st.name} set` };
      case 'rollbackTo': case 'release': { if (!this.txSnap) fail(`${st.op === 'release' ? 'RELEASE' : 'ROLLBACK TO'} only works inside a transaction`);
        let i = -1; for (let j = this.savepoints.length - 1; j >= 0; j--) if (this.savepoints[j].name === st.name.toLowerCase()) { i = j; break; }
        if (i < 0) fail(`There is no savepoint ${st.name}${this.savepoints.length ? ' (there are: ' + this.savepoints.map(s => s.name).join(', ') + ')' : ''}`);
        if (st.op === 'release') { this.savepoints.length = i; return { kind: 'ok', msg: `Savepoint ${st.name} released` }; }
        this.restore(this.savepoints[i].snap); this.savepoints.length = i + 1; return { kind: 'ok', msg: `Rolled back to savepoint ${st.name}` }; }
    }
  }

  /* ---------- schema ---------- */
  createTable(st) {
    const k = st.name.toLowerCase();
    if (this.tables.has(k) || this.views.has(k)) { if (st.ifNot) return { kind: 'ok', msg: `Table ${st.name} already exists` }; fail(`Table ${st.name} already exists (DROP TABLE ${st.name} first)`); }
    if (st.asQuery) { const r = this.query(st.asQuery, null, { db: this }); this.makeTable(st.name, r, st.data); return { kind: 'ok', msg: `Table ${st.name} created with ${pl(st.data ? r.rows.length : 0, 'row')}` }; }
    const seen = new Set(); for (const c of st.cols) { if (seen.has(c.k)) fail(`Column ${c.name} is listed twice`); seen.add(c.k); }
    const t = newTable(st.name, st.cols);
    const named = kind => st.cnames.filter(c => c.kind === kind);
    if (named('pk').length > 1) fail(`${st.name} can have only one PRIMARY KEY (for a key of several columns write PRIMARY KEY (a, b))`);
    t.pk = st.pk.map(c => c.toLowerCase()); t.pkName = t.pk.length ? named('pk')[0]?.name || `${st.name}_pkey` : null;
    for (const c of t.pk) { const i = colIndex(t, c); t.cols[i].notNull = true; t.cols[i].pk = true; }
    st.uniques.forEach((u, i) => { t.uniques.push(u.map(c => c.toLowerCase())); t.uniqueNames.push(named('unique')[i]?.name || `${st.name}_${u.join('_')}_key`); });
    for (const c of t.uniques.flat()) colIndex(t, c);
    st.fks.forEach((f, i) => t.fks.push(this.resolveFk(t, f, named('fk')[i]?.name)));
    st.checks.forEach((e, i) => { t.checks.push(e); t.checkNames.push(named('check')[i]?.name || this.checkName(t, e)); });
    for (const c of t.cols) { if (c.type && /CHAR\((\d+)\)/.test(c.type) && Number(/\((\d+)\)/.exec(c.type)[1]) < 1) fail(`${c.name}: a length must be at least 1`); }
    this.tables.set(k, t);
    return { kind: 'ok', msg: `Table ${st.name} created` };
  }
  checkName(t, e) { const c = colRefs(e)[0]; let n = `${t.name}_${c ? c.n : 'check'}_check`, k = 1; while (t.checkNames.includes(n)) n = `${t.name}_${c ? c.n : 'check'}_check${k++}`; return n; }
  resolveFk(t, f, name) {
    const rt = f.table.toLowerCase() === t.name.toLowerCase() ? t : this.table(f.table);
    const refCols = (f.refCols || rt.pk).map(c => c.toLowerCase()); if (!refCols.length) fail(`${f.table} has no primary key to reference (name the columns: REFERENCES ${f.table}(col))`);
    if (refCols.length !== f.cols.length) fail(`The foreign key has ${pl(f.cols.length, 'column')} but REFERENCES ${f.table} names ${refCols.length}`);
    for (const c of refCols) colIndex(rt, c); for (const c of f.cols) colIndex(t, c);
    const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
    if (!same(refCols, rt.pk) && !rt.uniques.some(u => same(u, refCols))) fail(`${rt.name}(${refCols.join(', ')}) is not a primary key or UNIQUE, so a foreign key cannot reference it`);
    return { cols: f.cols.map(c => c.toLowerCase()), table: rt.name, refCols, onDelete: f.onDelete || 'restrict', onUpdate: f.onUpdate || 'restrict', name: name || `${t.name}_${f.cols.join('_')}_fkey` };
  }
  makeTable(name, rel, data = true) {
    const k = name.toLowerCase(); if (this.tables.has(k) || this.views.has(k)) fail(`Table ${name} already exists`);
    const used = new Set(); const cols = rel.cols.map((c, i) => { let n = c.n, j = 2; while (used.has(n.toLowerCase())) n = `${c.n}_${j++}`; used.add(n.toLowerCase()); return { name: n, k: n.toLowerCase(), type: inferType(rel.rows, i), notNull: false, def: null }; });
    const t = newTable(name, cols); t.rows = data ? rel.rows.map(r => r.slice()) : []; this.tables.set(k, t); return t;
  }
  createIndex(st) {
    const t = this.table(st.table); if (this.indexes.some(i => i.name.toLowerCase() === st.name.toLowerCase())) { if (st.ifNot) return { kind: 'ok', msg: `Index ${st.name} already exists` }; fail(`Index ${st.name} already exists`); }
    const plain = st.cols.every(c => typeof c === 'string'); const cols = st.cols.map(c => typeof c === 'string' ? t.cols[colIndex(t, c)].name : exprStr(c.e));
    this.indexes.push({ name: st.name, table: t.name, cols, unique: st.unique, using: st.using, where: st.where });
    if (st.unique && plain && !st.where) { const u = cols.map(c => c.toLowerCase()); const ix = u.map(c => colIndex(t, c)); const seen = new Map();
      for (const r of t.rows) { if (ix.some(i => r[i] === null)) continue; const key = keyOf(ix.map(i => r[i])); if (seen.has(key)) fail(`Cannot create the unique index ${st.name}: (${cols.join(', ')}) = (${ix.map(i => lit(r[i])).join(', ')}) appears twice`); seen.set(key, 1); }
      t.uniques.push(u); t.uniqueNames.push(st.name); }
    return { kind: 'ok', msg: `${st.unique ? 'Unique index' : 'Index'} ${st.name} created on ${t.name}(${cols.join(', ')})${st.using !== 'btree' ? ' using ' + st.using : ''}` };
  }
  createView(st) {
    const k = st.name.toLowerCase();
    if (st.materialized) { if (this.tables.has(k)) { if (st.ifNot) return { kind: 'ok', msg: `${st.name} already exists` }; fail(`${st.name} already exists`); }
      const r = this.query(st.q, null, { db: this }); if (st.cols) { if (st.cols.length !== r.cols.length) fail(`${st.name}(${st.cols.join(', ')}) names ${st.cols.length} columns but the query gives ${r.cols.length}`); r.cols = st.cols.map(n => ({ n })); }
      const t = this.makeTable(st.name, r, st.data); t.mview = st.q; return { kind: 'ok', msg: `Materialized view ${st.name} created with ${pl(t.rows.length, 'row')} (REFRESH MATERIALIZED VIEW ${st.name} reads it again)` }; }
    if (this.tables.has(k)) fail(`${st.name} is already a table`);
    if (this.views.has(k) && !st.orReplace) { if (st.ifNot) return { kind: 'ok', msg: `View ${st.name} already exists` }; fail(`View ${st.name} already exists (CREATE OR REPLACE VIEW replaces it)`); }
    const r = this.query(st.q, null, { db: this });   // check that it runs
    if (st.cols && st.cols.length !== r.cols.length) fail(`${st.name}(${st.cols.join(', ')}) names ${st.cols.length} columns but the query gives ${r.cols.length}`);
    this.views.set(k, { name: st.name, q: st.q, cols: st.cols, text: st.text, check: st.check });
    return { kind: 'ok', msg: `View ${st.name} ${this.views.has(k) && st.orReplace ? 'created or replaced' : 'created'}` };
  }
  drop(st) {
    const msgs = [];
    for (const name of st.names) { const k = name.toLowerCase().replace(/^public\./, '');
      const gone = what => { if (st.ifExists) { msgs.push(`${what} ${name} does not exist, skipped`); return true; } return false; };
      switch (st.what) {
        case 'TABLE': { const t = this.tables.get(k); if (!t || t.mview) { if (gone('Table')) break; this.table(name); }
          const refs = [...this.tables.values()].filter(x => x !== t && x.fks.some(f => f.table.toLowerCase() === k));
          if (refs.length && !st.cascade) fail(`Cannot drop ${t.name}: ${refs.map(x => x.name).join(', ')} ${refs.length > 1 ? 'have foreign keys' : 'has a foreign key'} to it (DROP TABLE ${t.name} CASCADE removes those keys)`);
          for (const x of refs) x.fks = x.fks.filter(f => f.table.toLowerCase() !== k);
          this.tables.delete(k); this.indexes = this.indexes.filter(i => i.table.toLowerCase() !== k); this.triggers = this.triggers.filter(g => g.table !== k);
          msgs.push(`Table ${t.name} dropped` + (refs.length ? ` (and the foreign keys to it in ${refs.map(x => x.name).join(', ')})` : '')); break; }
        case 'MVIEW': { const t = this.tables.get(k); if (!t || !t.mview) { if (gone('Materialized view')) break; fail(`There is no materialized view ${name}`); } this.tables.delete(k); msgs.push(`Materialized view ${t.name} dropped`); break; }
        case 'VIEW': if (!this.views.has(k)) { if (gone('View')) break; fail(`There is no view ${name}`); } this.views.delete(k); msgs.push(`View ${name} dropped`); break;
        case 'INDEX': { const ix = this.indexes.find(i => i.name.toLowerCase() === k); if (!ix) { if (gone('Index')) break; fail(`There is no index ${name}`); }
          this.indexes = this.indexes.filter(i => i !== ix); const t = this.table(ix.table, false); if (t) { const j = t.uniqueNames.findIndex(n => n && n.toLowerCase() === k); if (j >= 0) { t.uniques.splice(j, 1); t.uniqueNames.splice(j, 1); } }
          msgs.push(`Index ${ix.name} dropped`); break; }
        case 'SEQUENCE': if (!this.seqs.has(k)) { if (gone('Sequence')) break; fail(`There is no sequence ${name}`); } this.seqs.delete(k); msgs.push(`Sequence ${name} dropped`); break;
        case 'DOMAIN': case 'TYPE': { const map = this.domains.has(k) ? this.domains : this.types; if (!map.has(k)) { if (gone('Type')) break; fail(`There is no type ${name}`); }
          const users = [...this.tables.values()].flatMap(t => t.cols.filter(c => String(c.type).toLowerCase() === k).map(c => `${t.name}.${c.name}`)); if (users.length && !st.cascade) fail(`Cannot drop ${name}: ${users.join(', ')} ${users.length > 1 ? 'use' : 'uses'} it`);
          map.delete(k); msgs.push(`Type ${name} dropped`); break; }
        case 'FUNCTION': case 'PROCEDURE': if (!this.funcs.has(k)) { if (gone('Function')) break; fail(`There is no function ${name}`); } this.funcs.delete(k); msgs.push(`${st.what === 'FUNCTION' ? 'Function' : 'Procedure'} ${name} dropped`); break;
        case 'TRIGGER': { const n = this.triggers.length; this.triggers = this.triggers.filter(g => g.name.toLowerCase() !== k); if (n === this.triggers.length) { if (gone('Trigger')) break; fail(`There is no trigger ${name}`); } msgs.push(`Trigger ${name} dropped`); break; }
        case 'ASSERTION': { const n = this.assertions.length; this.assertions = this.assertions.filter(a => a.name.toLowerCase() !== k); if (n === this.assertions.length) { if (gone('Assertion')) break; fail(`There is no assertion ${name}`); } msgs.push(`Assertion ${name} dropped`); break; }
        default: msgs.push(`DROP ${st.what} noted (there is one database and no users here)`);
      } }
    return { kind: 'ok', msg: msgs.join('; ') };
  }
  renameObject(st) { const k = st.name.toLowerCase();
    if (st.kind === 'VIEW') { const v = this.views.get(k); if (v) { this.views.delete(k); v.name = st.to; this.views.set(st.to.toLowerCase(), v); return { kind: 'ok', msg: `View ${st.name} renamed to ${st.to}` }; }
      const t = this.tables.get(k); if (t && t.mview) { this.tables.delete(k); t.name = st.to; this.tables.set(st.to.toLowerCase(), t); return { kind: 'ok', msg: `Materialized view ${st.name} renamed to ${st.to}` }; }
      if (st.ifExists) return { kind: 'ok', msg: `View ${st.name} does not exist, skipped` }; fail(`There is no view ${st.name}`); }
    const ix = this.indexes.find(i => i.name.toLowerCase() === k); if (!ix) { if (st.ifExists) return { kind: 'ok', msg: `Index ${st.name} does not exist, skipped` }; fail(`There is no index ${st.name}`); }
    const t = this.table(ix.table, false); if (t) { const j = t.uniqueNames.findIndex(n => n && n.toLowerCase() === k); if (j >= 0) t.uniqueNames[j] = st.to; }
    ix.name = st.to; return { kind: 'ok', msg: `Index ${st.name} renamed to ${st.to}` }; }
  alter(st) {
    const t = this.table(st.table, !st.ifExists); if (!t) return { kind: 'ok', msg: `Table ${st.table} does not exist, skipped` };
    const msgs = [];
    for (const a of st.acts) msgs.push(this.alterOne(t, a));
    return { kind: 'ok', msg: msgs.join('; '), changed: t.name };
  }
  // rename a column inside an expression (checks, defaults): a new tree, the old one may still be in a snapshot
  renameIn(e, from, to, tname) { if (!e || typeof e !== 'object') return e; if (Array.isArray(e)) return e.map(x => this.renameIn(x, from, to, tname));
    if (e.k === 'col' && e.n.toLowerCase() === from && (!e.t || e.t.toLowerCase() === tname)) return { ...e, n: to };
    const o = {}; for (const [k, v] of Object.entries(e)) o[k] = v && typeof v === 'object' ? this.renameIn(v, from, to, tname) : v; return o; }
  alterOne(t, a) {
    const tn = t.name, K = c => c.toLowerCase();
    const validate = () => { for (const r of t.rows) this.check(t, r, r); };
    switch (a.op) {
      case 'addColumn': { if (t.cols.some(c => c.k === a.col.k)) { if (a.ifNot) return `Column ${a.col.name} already exists, skipped`; fail(`${tn} already has a column ${a.col.name}`); }
        t.cols.push(a.col); const i = t.cols.length - 1;
        for (const r of t.rows) { let v; if (a.col.auto) { v = a.col.auto.next; a.col.auto.next += a.col.auto.step; } else v = this.coerce(t, i, this.defaultFor(t, i)); r.push(v); }
        this.computeGenAll(t);
        this.mergeConstraints(t, a.T); validate();
        return `Column ${a.col.name} added to ${tn}${t.rows.length ? ` (${pl(t.rows.length, 'row')} got ${a.col.def ? 'its default' : 'NULL'})` : ''}`; }
      case 'addConstraint': { this.mergeConstraints(t, a.T); validate(); const n = a.T.cnames[0]; return `Constraint ${n && n.name ? n.name + ' ' : ''}added to ${tn}`; }
      case 'dropColumn': { const j = t.cols.findIndex(c => c.k === K(a.name)); if (j < 0) { if (a.ifExists) return `Column ${a.name} does not exist, skipped`; colIndex(t, a.name); }
        if (t.cols.length === 1) fail(`${tn} would have no columns left`);
        const k = t.cols[j].k; const refs = this.refsTo(t).filter(({ f }) => f.refCols.includes(k));
        if (refs.length && !a.cascade) fail(`Cannot drop ${tn}.${a.name}: a foreign key in ${refs.map(x => x.rt.name).join(', ')} references it (add CASCADE)`);
        for (const { rt, f } of refs) rt.fks = rt.fks.filter(x => x !== f);
        if (t.pk.includes(k)) { t.pk = []; t.pkName = null; }
        for (let u = t.uniques.length - 1; u >= 0; u--) if (t.uniques[u].includes(k)) { t.uniques.splice(u, 1); t.uniqueNames.splice(u, 1); }
        t.fks = t.fks.filter(f => !f.cols.includes(k));
        for (let c = t.checks.length - 1; c >= 0; c--) if (colRefs(t.checks[c]).some(x => x.n.toLowerCase() === k)) { t.checks.splice(c, 1); t.checkNames.splice(c, 1); }
        this.indexes = this.indexes.filter(ix => !(ix.table === tn && ix.cols.some(c => c.toLowerCase() === k)));
        t.cols.splice(j, 1); for (const r of t.rows) r.splice(j, 1);
        return `Column ${a.name} dropped from ${tn}`; }
      case 'renameColumn': { const j = colIndex(t, a.from); const from = t.cols[j].k, to = a.to.toLowerCase(); if (t.cols.some(c => c.k === to)) fail(`${tn} already has a column ${a.to}`);
        t.cols[j] = { ...t.cols[j], name: a.to, k: to }; const ren = c => c === from ? to : c;
        t.pk = t.pk.map(ren); t.uniques = t.uniques.map(u => u.map(ren)); t.fks = t.fks.map(f => ({ ...f, cols: f.cols.map(ren) }));
        for (const x of this.tables.values()) x.fks = x.fks.map(f => f.table === tn ? { ...f, refCols: f.refCols.map(ren) } : f);
        t.checks = t.checks.map(e => this.renameIn(e, from, a.to, tn.toLowerCase())); t.cols = t.cols.map(c => c.gen ? { ...c, gen: this.renameIn(c.gen, from, a.to, tn.toLowerCase()) } : c);
        this.indexes = this.indexes.map(ix => ix.table === tn ? { ...ix, cols: ix.cols.map(c => c.toLowerCase() === from ? a.to : c) } : ix);
        return `Column ${a.from} of ${tn} renamed to ${a.to}`; }
      case 'renameTable': { const to = a.name.toLowerCase(); if (this.tables.has(to) || this.views.has(to)) fail(`${a.name} already exists`);
        this.tables.delete(tn.toLowerCase()); const old = tn; t.name = a.name; this.tables.set(to, t);
        for (const x of this.tables.values()) x.fks = x.fks.map(f => f.table === old ? { ...f, table: a.name } : f);
        this.indexes = this.indexes.map(ix => ix.table === old ? { ...ix, table: a.name } : ix); this.triggers = this.triggers.map(g => g.table === old.toLowerCase() ? { ...g, table: to } : g);
        return `Table ${old} renamed to ${a.name}`; }
      case 'renameConstraint': { const f = K(a.from); let hit = false;
        if (t.pkName && K(t.pkName) === f) { t.pkName = a.to; hit = true; }
        t.uniqueNames = t.uniqueNames.map(n => n && K(n) === f ? (hit = true, a.to) : n); t.checkNames = t.checkNames.map(n => n && K(n) === f ? (hit = true, a.to) : n); t.fks = t.fks.map(x => x.name && K(x.name) === f ? (hit = true, { ...x, name: a.to }) : x);
        if (!hit) fail(`${tn} has no constraint ${a.from}${this.constraintList(t)}`); return `Constraint ${a.from} renamed to ${a.to}`; }
      case 'dropConstraint': { const f = K(a.name);
        if (t.pkName && K(t.pkName) === f) { const refs = this.refsTo(t).filter(({ f: fk }) => fk.refCols.every(c => t.pk.includes(c)) && fk.refCols.length === t.pk.length && !t.uniques.some(u => u.length === fk.refCols.length && u.every(c => fk.refCols.includes(c))));
          if (refs.length) fail(`Cannot drop the primary key of ${tn}: ${refs.map(x => x.rt.name).join(', ')} still reference${refs.length > 1 ? '' : 's'} it`); t.pk = []; t.pkName = null; return `Primary key ${a.name} dropped`; }
        let j = t.uniqueNames.findIndex(n => n && K(n) === f); if (j >= 0) { t.uniques.splice(j, 1); t.uniqueNames.splice(j, 1); return `Unique constraint ${a.name} dropped`; }
        j = t.checkNames.findIndex(n => n && K(n) === f); if (j >= 0) { t.checks.splice(j, 1); t.checkNames.splice(j, 1); return `Check ${a.name} dropped`; }
        j = t.fks.findIndex(x => x.name && K(x.name) === f); if (j >= 0) { t.fks.splice(j, 1); return `Foreign key ${a.name} dropped`; }
        if (a.ifExists) return `Constraint ${a.name} does not exist, skipped`; fail(`${tn} has no constraint ${a.name}${this.constraintList(t)}`); }
      case 'dropPk': if (!t.pk.length) fail(`${tn} has no primary key`); return this.alterOne(t, { op: 'dropConstraint', name: t.pkName });
      case 'dropIndex': return this.drop({ what: 'INDEX', names: [a.name], ifExists: false }).msg;
      case 'setDefault': { const j = colIndex(t, a.name); t.cols[j] = { ...t.cols[j], def: a.e }; return a.e ? `Default of ${tn}.${a.name} is now ${exprStr(a.e)}` : `Default of ${tn}.${a.name} dropped`; }
      case 'dropIdentity': { const j = colIndex(t, a.name); t.cols[j] = { ...t.cols[j], auto: null }; return `${tn}.${a.name} is no longer an identity column`; }
      case 'notNull': { const j = colIndex(t, a.name); if (a.v) { const bad = t.rows.filter(r => r[j] === null).length; if (bad) fail(`Cannot make ${tn}.${a.name} NOT NULL: ${pl(bad, 'row')} ${bad > 1 ? 'have' : 'has'} NULL there`); }
        else if (t.pk.includes(t.cols[j].k)) fail(`${tn}.${a.name} is in the primary key, so it stays NOT NULL`);
        t.cols[j] = { ...t.cols[j], notNull: a.v }; return `${tn}.${a.name} is now ${a.v ? 'NOT NULL' : 'nullable'}`; }
      case 'type': { const j = colIndex(t, a.name); const c = { ...t.cols[j], type: a.type, enumVals: a.enumVals || undefined }; const tc = t.cols.map(x => ({ t: tn, n: x.name, type: x.type }));
        const vals = t.rows.map(r => { try { return castTo(a.using ? evalExpr(a.using, { cols: tc, row: r, outer: null }, { db: this }) : r[j], a.type, a.enumVals, this); } catch (e) { fail(`Cannot change ${tn}.${a.name} to ${a.type}: ${e.message}${a.using ? '' : ' (add USING expression to convert)'}`); } });
        t.cols[j] = c; t.rows.forEach((r, i) => r[j] = vals[i]); return `${tn}.${a.name} is now ${a.type}`; }
      case 'change': { const j = colIndex(t, a.from); const old = t.cols[j]; let msg = '';
        if (old.k !== a.col.k) msg = this.alterOne(t, { op: 'renameColumn', from: a.from, to: a.col.name }) + '; ';
        msg += this.alterOne(t, { op: 'type', name: a.col.name, type: a.col.type, enumVals: a.col.enumVals });
        const jj = colIndex(t, a.col.name); t.cols[jj] = { ...t.cols[jj], def: a.col.def, notNull: a.col.notNull || t.pk.includes(t.cols[jj].k), auto: a.col.auto || old.auto };
        if (a.col.notNull && t.rows.some(r => r[jj] === null)) fail(`${tn}.${a.col.name} has NULLs, so it cannot be NOT NULL`);
        this.mergeConstraints(t, a.T); validate(); return msg; }
    }
    fail('Unknown ALTER TABLE action');
  }
  constraintList(t) { const n = [t.pkName, ...t.uniqueNames, ...t.checkNames, ...t.fks.map(f => f.name)].filter(Boolean); return n.length ? ` (it has: ${n.join(', ')})` : ''; }
  mergeConstraints(t, T) {
    const named = kind => T.cnames.filter(c => c.kind === kind);
    if (T.pk.length) { if (t.pk.length) fail(`${t.name} already has a primary key (${t.pk.join(', ')})`); t.pk = T.pk.map(c => c.toLowerCase()); t.pkName = named('pk')[0]?.name || `${t.name}_pkey`;
      for (const c of t.pk) { const i = colIndex(t, c); if (t.rows.some(r => r[i] === null)) fail(`Cannot make ${c} part of the primary key: some rows have NULL there`); t.cols[i] = { ...t.cols[i], notNull: true, pk: true }; } }
    T.uniques.forEach((u, i) => { for (const c of u) colIndex(t, c); t.uniques.push(u.map(c => c.toLowerCase())); t.uniqueNames.push(named('unique')[i]?.name || `${t.name}_${u.join('_')}_key`); });
    T.fks.forEach((f, i) => t.fks.push(this.resolveFk(t, f, named('fk')[i]?.name)));
    T.checks.forEach((e, i) => { t.checks.push(e); t.checkNames.push(named('check')[i]?.name || this.checkName(t, e)); });
  }
  createSequence(st) { const k = st.name.toLowerCase(); if (this.seqs.has(k)) { if (st.ifNot) return { kind: 'ok', msg: `Sequence ${st.name} already exists` }; fail(`Sequence ${st.name} already exists`); }
    const inc = st.inc ?? 1; if (!inc) fail('INCREMENT cannot be 0'); const min = st.min ?? (inc > 0 ? 1 : -(2 ** 53)), max = st.max ?? (inc > 0 ? 2 ** 53 : -1);
    const start = st.start ?? (inc > 0 ? min : max); if (start < min || start > max) fail(`START ${start} is outside ${min} … ${max}`);
    this.seqs.set(k, { name: st.name, start, inc, min, max, cycle: !!st.cycle, last: start, called: false, used: false });
    return { kind: 'ok', msg: `Sequence ${st.name} created: starts at ${start}, step ${inc}` }; }
  alterSequence(st) { const s = this.seq(st.name, !st.ifExists); if (!s) return { kind: 'ok', msg: `Sequence ${st.name} does not exist, skipped` };
    if (st.inc != null) s.inc = st.inc; if (st.min !== undefined) s.min = st.min ?? (s.inc > 0 ? 1 : -(2 ** 53)); if (st.max !== undefined) s.max = st.max ?? (s.inc > 0 ? 2 ** 53 : -1); if (st.cycle != null) s.cycle = st.cycle; if (st.start != null) s.start = st.start;
    if (st.restart) { s.last = st.restartWith ?? s.start; s.called = false; } return { kind: 'ok', msg: `Sequence ${s.name} changed` + (st.restart ? `: the next value is ${s.last}` : '') }; }
  seq(name, need = true) { const k = String(name).toLowerCase().replace(/^public\./, ''); const s = this.seqs.get(k); if (!s && need) fail(`There is no sequence "${name}"${this.seqs.size ? ' (sequences: ' + [...this.seqs.values()].map(x => x.name).join(', ') + ')' : ''}`); return s; }
  seqCall(N, name, v, isCalled) {
    if (N === 'LASTVAL') { if (this.lastSeq == null) fail('LASTVAL: no NEXTVAL has run yet'); return this.lastSeq; }
    const s = this.seq(name);
    if (N === 'NEXTVAL') { let x = s.called ? s.last + s.inc : s.last;
      if (x > s.max || x < s.min) { if (!s.cycle) fail(`Sequence ${s.name} has reached its ${s.inc > 0 ? 'maximum' : 'minimum'} (${s.inc > 0 ? s.max : s.min})`); x = s.inc > 0 ? s.min : s.max; }
      s.last = x; s.called = true; s.used = true; this.lastSeq = x; return x; }
    if (N === 'CURRVAL') { if (!s.used) fail(`CURRVAL of ${s.name} is not known yet: call NEXTVAL('${s.name}') first`); return s.last; }
    s.last = num(v); s.called = isCalled === undefined ? true : truth(isCalled) === true; return s.last;   // SETVAL
  }
  domainValue(dom, v) { const x = castTo(v, dom.base, dom.enumVals, this); if (x === null) return null;
    for (const ch of dom.checks) if (truth(evalExpr(ch, { cols: [{ n: 'VALUE' }], row: [x], outer: null }, { db: this })) === false) fail(`${lit(x)} is not allowed by the domain ${dom.name}: CHECK (${exprStr(ch)})`);
    return x; }
  createFunction(st) {
    const k = st.name.toLowerCase();
    if (!['sql', 'sqlscript', 'standard'].includes(st.lang)) fail(`LANGUAGE ${st.lang} is not supported here: write the function in SQL (a SELECT, or RETURN expression, with LANGUAGE SQL)`);
    if (this.funcs.has(k) && !st.orReplace) fail(`Function ${st.name} already exists (CREATE OR REPLACE FUNCTION replaces it)`);
    let stmts = st.bodyStmts || []; if (st.body != null) { try { stmts = parseScript(st.body); } catch (e) { fail(`In the body of ${st.name}: ${e.message}`); } }
    if (!stmts.length && !st.bodyExpr) fail(`${st.name} has an empty body`);
    this.funcs.set(k, { name: st.name, params: st.params, returns: st.returns, table: st.table, setof: st.setof, stmts, expr: st.bodyExpr, proc: st.proc });
    return { kind: 'ok', msg: `${st.proc ? 'Procedure' : 'Function'} ${st.name}(${st.params.map(p => (p.name ? p.name + ' ' : '') + p.type).join(', ')})${st.returns ? ' returns ' + (st.setof ? 'SETOF ' : '') + st.returns : st.table ? ' returns a table' : ''} created` };
  }
  // run a user function: its statements with the arguments as parameters (by name and as $1, $2...)
  runUser(name, args) {
    const f = this.funcs.get(name); const need = f.params.filter(p => !p.def).length;
    if (args.length < need || args.length > f.params.length) fail(`${f.name}() takes ${need === f.params.length ? need : need + ' to ' + f.params.length} value${f.params.length === 1 ? '' : 's'}, got ${args.length}`);
    const vals = f.params.map((p, i) => i < args.length ? castTo(args[i], p.type, null, this) : evalExpr(p.def, null, { db: this }));
    const cols = [], row = []; f.params.forEach((p, i) => { if (p.name) { cols.push({ n: p.name, t: f.name }); row.push(vals[i]); } cols.push({ n: '$' + (i + 1), t: f.name }); row.push(vals[i]); });
    const env = { cols, row, outer: null };
    this.fnDepth = (this.fnDepth || 0) + 1; const saved = this.outerEnv; this.outerEnv = env;
    try { if (this.fnDepth > 150) fail(`${f.name}() calls itself too deeply (more than 150 levels)`);
      let last = null; for (const s of f.stmts) { const r = s.type === 'query' ? this.query(s.q, env, { db: this }) : this.exec(s); last = r && r.rows ? r : r && r.rel ? r.rel : null; }
      if (f.expr) return { scalar: evalExpr(f.expr, env, { db: this }) };
      return { rel: last || { cols: [], rows: [] } };
    } finally { this.outerEnv = saved; this.fnDepth--; }
  }
  callUser(name, args) { const f = this.funcs.get(name); if (f.proc) fail(`${f.name} is a procedure: run it with CALL ${f.name}(...)`); const r = this.runUser(name, args);
    if ('scalar' in r) return castTo(r.scalar, f.returns, null, this); const row = r.rel.rows[0]; return row ? castTo(row[0], f.returns, null, this) : null; }
  createTrigger(st) {
    const t = this.table(st.table); const k = st.name.toLowerCase();
    if (st.fn) fail(`EXECUTE FUNCTION needs a PL/pgSQL trigger function, which is not supported here: write the actions in the trigger itself, CREATE TRIGGER ${st.name} ${st.when.toUpperCase()} ${st.events.join(' OR ')} ON ${st.table} FOR EACH ROW BEGIN ... ; END`);
    if (st.when === 'instead') fail('INSTEAD OF triggers (for views) are not supported here');
    if (this.triggers.some(g => g.name.toLowerCase() === k)) { if (!st.orReplace) fail(`Trigger ${st.name} already exists`); this.triggers = this.triggers.filter(g => g.name.toLowerCase() !== k); }
    this.triggers.push({ name: st.name, when: st.when, events: st.events, ofCols: st.ofCols, table: t.name.toLowerCase(), each: st.each, cond: st.cond, body: st.body });
    return { kind: 'ok', msg: `Trigger ${st.name} created: ${st.when} ${st.events.join(' or ')} on ${t.name}, for each ${st.each.toLowerCase()}` };
  }
  // row triggers; false when one said RAISE(IGNORE) (skip this row)
  fireRow(t, when, ev, oldRow, newRow) {
    const list = this.triggers.filter(g => g.each === 'ROW' && g.when === when && g.table === t.name.toLowerCase() && g.events.includes(ev)); if (!list.length) return true;
    const cols = [], row = [];
    if (newRow) t.cols.forEach((c, i) => { cols.push({ t: 'NEW', n: c.name, type: c.type }); row.push(newRow[i]); });
    if (oldRow) t.cols.forEach((c, i) => { cols.push({ t: 'OLD', n: c.name, type: c.type }); row.push(oldRow[i]); });
    const env = { cols, row, outer: null };
    for (const g of list) {
      if (ev === 'UPDATE' && g.ofCols && !g.ofCols.some(c => { const i = colIndex(t, c); return compare(oldRow[i], newRow[i]) !== 0 || (oldRow[i] === null) !== (newRow[i] === null); })) continue;
      if (g.cond && truth(evalExpr(g.cond, env, { db: this })) !== true) continue;
      if (!this.runBody(g, env)) return false; }
    return true; }
  fireStmt(t, when, ev) { for (const g of this.triggers) if (g.each === 'STATEMENT' && g.when === when && g.table === t.name.toLowerCase() && g.events.includes(ev)) this.runBody(g, null); }
  runBody(g, env) { if ((this.trigDepth || 0) >= 16) fail(`Trigger ${g.name} keeps firing itself (more than 16 levels deep)`);
    const saved = this.outerEnv; this.outerEnv = env; this.trigDepth = (this.trigDepth || 0) + 1;
    try { for (const s of g.body) this.execInner(s); return true; }
    catch (e) { if (e instanceof IgnoreRow) return false; if (e instanceof SqlError && !/^Trigger /.test(e.message)) throw new SqlError(`Trigger ${g.name}: ${e.message}`); throw e; }
    finally { this.outerEnv = saved; this.trigDepth--; } }
  checkAssertions(list = this.assertions) { for (const a of list) if (truth(evalExpr(a.e, null, { db: this })) === false) fail(`Assertion ${a.name} fails: CHECK (${exprStr(a.e)})`); }
  show(st) {
    if (st.what === 'tables') return { kind: 'ok', msg: pl(this.tables.size + this.views.size, 'table'), rel: { cols: [{ n: 'name' }, { n: 'type' }, { n: 'rows' }], rows: [...[...this.tables.values()].map(t => [t.name, t.mview ? 'materialized view' : 'table', t.rows.length]), ...[...this.views.values()].map(v => [v.name, 'view', null])] } };
    const t = this.table(st.table);
    if (st.what === 'indexes') { const rows = []; if (t.pk.length) rows.push([t.pkName, t.pk.join(', '), 'primary key']); t.uniques.forEach((u, i) => rows.push([t.uniqueNames[i], u.join(', '), 'unique']));
      for (const ix of this.indexes) if (ix.table === t.name && !(ix.unique && t.uniqueNames.includes(ix.name))) rows.push([ix.name, ix.cols.join(', '), ix.using]); return { kind: 'ok', msg: `Indexes of ${t.name}`, rel: { cols: [{ n: 'name' }, { n: 'columns' }, { n: 'kind' }], rows } }; }
    return { kind: 'ok', msg: this.ddl(t) };
  }
  ddl(t) { const L = t.cols.map(c => `  ${c.name} ${c.type || ''}${c.enumVals ? `ENUM(${c.enumVals.map(lit).join(', ')})` : ''}${c.auto ? (c.auto.onNull ? ' AUTO_INCREMENT' : ` GENERATED ${c.auto.always ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`) : ''}${c.notNull && !t.pk.includes(c.k) && !c.auto ? ' NOT NULL' : ''}${c.def ? ' DEFAULT ' + exprStr(c.def) : ''}${c.gen ? ` GENERATED ALWAYS AS (${exprStr(c.gen)}) STORED` : ''}`.replace(/ +$/, ''));
    if (t.pk.length) L.push(`  CONSTRAINT ${t.pkName} PRIMARY KEY (${t.pk.join(', ')})`);
    t.uniques.forEach((u, i) => { if (!this.indexes.some(ix => ix.name === t.uniqueNames[i])) L.push(`  CONSTRAINT ${t.uniqueNames[i]} UNIQUE (${u.join(', ')})`); });
    for (const f of t.fks) L.push(`  CONSTRAINT ${f.name} FOREIGN KEY (${f.cols.join(', ')}) REFERENCES ${f.table} (${f.refCols.join(', ')})${f.onDelete !== 'restrict' ? ' ON DELETE ' + f.onDelete.toUpperCase() : ''}${f.onUpdate !== 'restrict' ? ' ON UPDATE ' + f.onUpdate.toUpperCase() : ''}`);
    t.checks.forEach((e, i) => L.push(`  CONSTRAINT ${t.checkNames[i]} CHECK (${exprStr(e)})`));
    return `CREATE TABLE ${t.name} (\n${L.join(',\n')}\n);` + this.indexes.filter(ix => ix.table === t.name && !(ix.unique && t.uniqueNames.includes(ix.name) && false)).map(ix => `\nCREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${ix.name} ON ${t.name} (${ix.cols.join(', ')});`).join(''); }
  describe(st) { const t = this.table(st.table);
    const key = c => t.pk.includes(c.k) ? 'PRI' : t.uniques.some(u => u.length === 1 && u[0] === c.k) ? 'UNI' : t.fks.some(f => f.cols.includes(c.k)) ? 'FK' : '';
    return { kind: 'ok', msg: `${t.name}: ${pl(t.cols.length, 'column')}, ${pl(t.rows.length, 'row')}`, rel: { cols: ['column', 'type', 'null', 'key', 'default', 'extra'].map(n => ({ n })),
      rows: t.cols.map(c => [c.name, (c.type || '').toLowerCase() + (c.enumVals ? `enum(${c.enumVals.map(lit).join(',')})` : ''), c.notNull ? 'NO' : 'YES', key(c), c.def ? exprStr(c.def) : null, c.auto ? (c.auto.onNull ? 'auto_increment' : 'identity') : c.gen ? 'generated: ' + exprStr(c.gen) : '']) } }; }
  // information_schema.* and sqlite_master, built from the catalog when read
  virtualRel(name) {
    const R = (cols, rows) => ({ cols: cols.map(n => ({ n })), rows }); const T = [...this.tables.values()];
    switch (name) {
      case 'information_schema.tables': return R(['table_schema', 'table_name', 'table_type'], [...T.map(t => ['public', t.name, t.mview ? 'MATERIALIZED VIEW' : 'BASE TABLE']), ...[...this.views.values()].map(v => ['public', v.name, 'VIEW'])]);
      case 'information_schema.columns': return R(['table_schema', 'table_name', 'column_name', 'ordinal_position', 'column_default', 'is_nullable', 'data_type'], T.flatMap(t => t.cols.map((c, i) => ['public', t.name, c.name, i + 1, c.def ? exprStr(c.def) : null, c.notNull ? 'NO' : 'YES', (c.type || 'text').toLowerCase()])));
      case 'information_schema.views': return R(['table_schema', 'table_name', 'view_definition'], [...this.views.values()].map(v => ['public', v.name, v.text || null]));
      case 'information_schema.table_constraints': return R(['constraint_name', 'table_name', 'constraint_type'], T.flatMap(t => [...(t.pk.length ? [[t.pkName, t.name, 'PRIMARY KEY']] : []), ...t.uniqueNames.map(n => [n, t.name, 'UNIQUE']), ...t.fks.map(f => [f.name, t.name, 'FOREIGN KEY']), ...t.checkNames.map(n => [n, t.name, 'CHECK'])]));
      case 'information_schema.key_column_usage': return R(['constraint_name', 'table_name', 'column_name', 'ordinal_position', 'referenced_table_name', 'referenced_column_name'], T.flatMap(t => [...t.pk.map((c, i) => [t.pkName, t.name, c, i + 1, null, null]), ...t.uniques.flatMap((u, j) => u.map((c, i) => [t.uniqueNames[j], t.name, c, i + 1, null, null])), ...t.fks.flatMap(f => f.cols.map((c, i) => [f.name, t.name, c, i + 1, f.table, f.refCols[i]]))]));
      case 'information_schema.sequences': return R(['sequence_name', 'start_value', 'increment', 'minimum_value', 'maximum_value', 'cycle_option'], [...this.seqs.values()].map(s => [s.name, s.start, s.inc, s.min, s.max, s.cycle ? 'YES' : 'NO']));
      case 'information_schema.routines': return R(['routine_name', 'routine_type', 'data_type'], [...this.funcs.values()].map(f => [f.name, f.proc ? 'PROCEDURE' : 'FUNCTION', f.table ? 'TABLE' : (f.returns || '').toLowerCase()]));
      case 'information_schema.triggers': return R(['trigger_name', 'event_manipulation', 'event_object_table', 'action_timing', 'action_orientation'], this.triggers.flatMap(g => g.events.map(ev => [g.name, ev, g.table, g.when.toUpperCase(), g.each])));
      case 'sqlite_master': return R(['type', 'name', 'tbl_name', 'sql'], [...T.map(t => ['table', t.name, t.name, this.ddl(t).split('\n\nCREATE')[0]]), ...this.indexes.map(i => ['index', i.name, i.table, `CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${i.name} ON ${i.table} (${i.cols.join(', ')})`]), ...[...this.views.values()].map(v => ['view', v.name, v.name, v.text || null]), ...this.triggers.map(g => ['trigger', g.name, g.table, null])]);
    }
    fail(`There is no ${name} (there are information_schema.tables, columns, views, table_constraints, key_column_usage, sequences, routines and triggers)`);
  }

  /* ---------- changing data ---------- */
  coerce(t, i, v) { return castTo(v, t.cols[i].type, t.cols[i].enumVals, this); }
  defaultFor(t, i) { const c = t.cols[i]; if (c.def) return evalExpr(c.def, null, { db: this }); const d = this.domains.get(String(c.type).toLowerCase()); return d && d.def ? evalExpr(d.def, null, { db: this }) : null; }
  computeGen(t, row) { if (!t.cols.some(c => c.gen)) return; const cols = t.cols.map(x => ({ n: x.name, t: t.name, type: x.type })); t.cols.forEach((c, i) => { if (c.gen) row[i] = this.coerce(t, i, evalExpr(c.gen, { cols, row, outer: null }, { db: this })); }); }
  computeGenAll(t) { for (const r of t.rows) this.computeGen(t, r); }
  // a new row: given values (undefined = not given), then identity, defaults, generated columns and types
  fillRow(t, row, overriding) {
    const out = row.slice();
    t.cols.forEach((c, i) => { let v = out[i]; const given = v !== undefined && v !== DEF;
      if (c.gen) { if (given && v !== null) fail(`${t.name}.${c.name} is a generated column: it cannot be given a value`); out[i] = null; return; }
      if (c.auto) { if (given && c.auto.always && !overriding) fail(`${t.name}.${c.name} is GENERATED ALWAYS AS IDENTITY: leave it out of the INSERT (or write OVERRIDING SYSTEM VALUE)`);
        if (!given || (v === null && c.auto.onNull)) { v = c.auto.next; const a = c.auto; a.next += a.step; this.log(() => { a.next -= a.step; }); this.lastId = v; out[i] = v; return; }
        out[i] = this.coerce(t, i, v); if (c.auto.onNull && isNum(out[i]) && out[i] >= c.auto.next) { const a = c.auto, was = a.next; a.next = out[i] + a.step; this.log(() => { a.next = was; }); } return; }
      out[i] = this.coerce(t, i, given ? v : this.defaultFor(t, i)); });
    this.computeGen(t, out); return out;
  }
  check(t, row, skip) {
    t.cols.forEach((c, i) => { const d = this.domains.get(String(c.type).toLowerCase()); if ((c.notNull || d?.notNull) && (row[i] === null || row[i] === undefined)) fail(`${t.name}.${c.name} cannot be NULL`); });
    const keys = []; if (t.pk.length) keys.push(['primary key', t.pk, t.pkName]); t.uniques.forEach((u, i) => keys.push(['unique', u, t.uniqueNames[i]]));
    for (const [what, ks, name] of keys) { const ix = ks.map(c => colIndex(t, c)); if (ix.some(i => row[i] === null)) continue;
      const clash = t.rows.find(r => r !== skip && ix.every(i => compare(r[i], row[i]) === 0));
      if (clash) fail(`Duplicate ${what} in ${t.name}${name ? ' (' + name + ')' : ''}: (${ks.join(', ')}) = (${ix.map(i => lit(row[i])).join(', ')}) already exists`); }
    for (const f of t.fks) { const ix = f.cols.map(c => colIndex(t, c)); if (ix.some(i => row[i] === null)) continue;
      const rt = this.table(f.table); const rix = f.refCols.map(c => colIndex(rt, c));
      const rows = rt === t ? [...t.rows.filter(r => r !== skip), row] : rt.rows;
      if (!rows.some(r => rix.every((j, n) => compare(r[j], row[ix[n]]) === 0))) fail(`Foreign key ${f.name ? f.name + ' ' : ''}fails: ${t.name}(${f.cols.join(', ')}) = (${ix.map(i => lit(row[i])).join(', ')}) has no matching row in ${rt.name}(${f.refCols.join(', ')})`); }
    const env = { cols: t.cols.map(c => ({ t: t.name, n: c.name, type: c.type })), row, outer: null };
    t.checks.forEach((ch, i) => { if (truth(evalExpr(ch, env, { db: this })) === false) fail(`CHECK ${t.checkNames[i] ? t.checkNames[i] + ' ' : ''}(${exprStr(ch)}) fails for this ${t.name} row: (${row.map(lit).join(', ')})`); });
  }
  // the rows that would clash with this one on the primary key or a unique key (only target's key when given)
  clashes(t, row, target) {
    const keys = []; if (t.pk.length) keys.push({ cols: t.pk, name: t.pkName }); t.uniques.forEach((u, i) => keys.push({ cols: u, name: t.uniqueNames[i] }));
    const same = (a, b) => a.length === b.length && a.every(x => b.includes(x.toLowerCase()));
    const pick = target ? keys.filter(k => target.cols ? same(k.cols, target.cols.map(c => c.toLowerCase())) : k.name && k.name.toLowerCase() === target.name.toLowerCase()) : keys;
    if (target && !pick.length) fail(target.cols ? `ON CONFLICT (${target.cols.join(', ')}) needs a primary key or UNIQUE constraint on exactly those columns` : `${t.name} has no constraint ${target.name}`);
    const out = []; for (const k of pick) { const ix = k.cols.map(c => colIndex(t, c)); if (ix.some(i => row[i] === null)) continue; for (const r of t.rows) if (ix.every(i => compare(r[i], row[i]) === 0) && !out.includes(r)) out.push(r); }
    return out;
  }
  tcols(t, alias) { return t.cols.map(c => ({ t: alias, n: c.name, type: c.type })); }
  returningRel(items, t, alias, rows, outer) { if (!items) return undefined; const cols = this.tcols(t, alias); const oc = [], gets = [];
    for (const it of items) { if (it.star) { t.cols.forEach((c, i) => { oc.push({ n: c.name }); gets.push(r => r[i]); }); continue; }
      oc.push({ n: it.alias || (it.e.k === 'col' ? it.e.n : exprStr(it.e)) }); gets.push(r => evalExpr(it.e, { cols, row: r, outer }, { db: this })); }
    return { cols: oc, rows: rows.map(r => gets.map(g => g(r))) }; }
  assign(t, nr, s, env, ctx) {
    if (s.cols) { const v = evalExpr(s.e, env, { ...ctx, wantRow: true }); const vals = Array.isArray(v) ? v : [v];
      if (vals.length !== s.cols.length) fail(`SET (${s.cols.join(', ')}) needs ${s.cols.length} values, got ${vals.length}`); s.cols.forEach((c, k) => this.setCol(t, nr, colIndex(t, c), vals[k])); return; }
    const i = colIndex(t, s.col); this.setCol(t, nr, i, s.e.k === 'default' ? (t.cols[i].auto ? nr[i] : this.defaultFor(t, i)) : evalExpr(s.e, env, ctx)); }
  setCol(t, nr, i, v) { const c = t.cols[i]; if (c.gen) fail(`${t.name}.${c.name} is a generated column: it cannot be set`); if (c.auto && c.auto.always && v !== nr[i]) fail(`${t.name}.${c.name} is GENERATED ALWAYS AS IDENTITY: it cannot be set`); nr[i] = this.coerce(t, i, v); }
  orderLimit(list, st, envOf, ctx) { if (st.orderBy) { const keys = new Map(list.map(x => [x, st.orderBy.map(o => evalExpr(o.e, envOf(x), ctx))])); list = list.slice().sort((a, b) => cmpOrd(keys.get(a), keys.get(b), st.orderBy)); }
    if (st.limit) list = list.slice(0, num(evalExpr(st.limit, null, ctx))); return list; }
  // one new row (sparse: undefined where nothing was given) through defaults, triggers, conflicts and checks
  insertOne(t, given, st, ctx, outer, acc) {
    const full = this.fillRow(t, given, st.overriding);
    if (!this.fireRow(t, 'before', 'INSERT', null, full)) { acc.skipped++; return; }
    const target = st.conflict && (st.conflict.target ? { cols: st.conflict.target } : st.conflict.constraint ? { name: st.conflict.constraint } : null);
    const hit = st.conflict || st.mode ? this.clashes(t, full, target) : [];
    if (hit.length) {
      if (st.mode === 'ignore' || (st.conflict && st.conflict.action === 'nothing')) { acc.skipped++; return; }
      if (st.mode === 'replace') { this.removeRows(t, hit, acc.notes); acc.replaced += hit.length; }
      else { const r = hit[0]; const alias = st.alias || t.name; const env = { cols: [...this.tcols(t, alias), ...this.tcols(t, 'excluded')], row: r.concat(full), outer };
        if (st.conflict.where && truth(evalExpr(st.conflict.where, env, ctx)) !== true) { acc.skipped++; return; }
        const nr = r.slice(); for (const s of st.conflict.sets) this.assign(t, nr, s, env, ctx); this.computeGen(t, nr);
        if (!this.fireRow(t, 'before', 'UPDATE', r, nr)) { acc.skipped++; return; }
        this.check(t, nr, r); this.fkOnUpdate(t, r, nr); const old = r.slice(); this.setRow(t, r, nr); acc.updated++; acc.ret.push(r); this.fireRow(t, 'after', 'UPDATE', old, r); return; }
    }
    this.check(t, full); this.addRow(t, full); acc.n++; acc.ret.push(full); this.fireRow(t, 'after', 'INSERT', null, full);
  }
  insert(st) {
    const t = this.table(st.table); const outer = this.outerEnv; const ctx = { db: this };
    const ix = st.cols ? st.cols.map(c => colIndex(t, c)) : t.cols.map((_, i) => i);
    if (new Set(ix).size !== ix.length) fail('A column is listed twice in the INSERT');
    let rows;
    if (st.defaults) rows = [[]];
    else if (st.rows) rows = st.rows.map(r => { if (r.length !== ix.length) fail(`INSERT gives ${pl(r.length, 'value')} for ${pl(ix.length, 'column')}${st.cols ? '' : ` (${t.name} has ${t.cols.map(c => c.name).join(', ')}; name the columns you give: INSERT INTO ${t.name} (a, b) VALUES ...)`}`); return r.map(e => e.k === 'default' ? DEF : evalExpr(e, outer, ctx)); });
    else { const r = this.query(st.q, outer, ctx); if (r.cols.length !== ix.length) fail(`INSERT ... SELECT returns ${pl(r.cols.length, 'column')}, ${ix.length} expected`); rows = r.rows; }
    const acc = { n: 0, skipped: 0, updated: 0, replaced: 0, ret: [], notes: [] };
    this.fireStmt(t, 'before', 'INSERT');
    for (const vals of rows) { const given = new Array(t.cols.length).fill(undefined); if (!st.defaults) ix.forEach((i, k) => given[i] = vals[k]); this.insertOne(t, given, st, ctx, outer, acc); }
    this.fireStmt(t, 'after', 'INSERT');
    this.lastCount = acc.n + acc.updated;
    const msg = `${pl(acc.n, 'row')} inserted into ${t.name}` + (acc.updated ? `, ${acc.updated} updated instead (conflict)` : '') + (acc.replaced ? `, ${acc.replaced} replaced` : '') + (acc.skipped ? `, ${acc.skipped} skipped` : '') + (acc.notes.length ? '; ' + acc.notes.join('; ') : '');
    return { kind: 'ok', msg, changed: t.name, rel: this.returningRel(st.returning, t, st.alias || t.name, acc.ret, outer) };
  }
  // the target rows of UPDATE / DELETE, each with the environment its expressions see (with FROM / USING: the first matching row of those)
  targets(t, alias, from, where, outer, ctx) {
    const tcols = this.tcols(t, alias); const out = [];
    const rel = from ? this.query(selectStar(from), outer, ctx) : null;
    const cols = rel ? [...tcols, ...rel.cols] : tcols;
    for (const r of t.rows) {
      if (!rel) { const env = { cols, row: r, outer }; if (!where || truth(evalExpr(where, env, ctx)) === true) out.push([r, env]); continue; }
      for (const fr of rel.rows) { const env = { cols, row: r.concat(fr), outer }; if (!where || truth(evalExpr(where, env, ctx)) === true) { out.push([r, env]); break; } } }
    return out;
  }
  update(st) {
    const t = this.table(st.table); const alias = st.alias || t.name; const outer = this.outerEnv; const ctx = { db: this };
    let list = this.targets(t, alias, st.from, st.where, outer, ctx); const envs = new Map(list); list = this.orderLimit(list.map(x => x[0]), st, r => envs.get(r), ctx);
    this.fireStmt(t, 'before', 'UPDATE');
    // every new row is computed from the old values first, then they are written
    const plan = []; for (const r of list) { const env = envs.get(r); const nr = r.slice(); for (const s of st.sets) this.assign(t, nr, s, env, ctx); this.computeGen(t, nr); plan.push([r, nr]); }
    const done = []; const notes = [];
    for (const [r, nr] of plan) { if (!this.fireRow(t, 'before', 'UPDATE', r, nr)) continue;
      this.check(t, nr, r); this.fkOnUpdate(t, r, nr, notes); const old = r.slice(); this.setRow(t, r, nr); done.push(r); this.fireRow(t, 'after', 'UPDATE', old, r); }
    this.fireStmt(t, 'after', 'UPDATE'); this.lastCount = done.length;
    return { kind: 'ok', msg: `${pl(done.length, 'row')} updated in ${t.name}` + (notes.length ? '; ' + notes.join('; ') : ''), changed: t.name, rel: this.returningRel(st.returning, t, alias, done, outer) };
  }
  fkOnUpdate(t, r, nr, notes = []) {
    for (const { rt, f } of this.refsTo(t)) { const rix = f.refCols.map(c => colIndex(t, c)); if (rix.every(i => compare(r[i], nr[i]) === 0)) continue;
      const fix = f.cols.map(c => colIndex(rt, c)); const hits = rt.rows.filter(x => x !== r && fix.every((j, k) => compare(x[j], r[rix[k]]) === 0)); if (!hits.length) continue;
      if (f.onUpdate === 'cascade') { for (const x of hits) { const y = x.slice(); fix.forEach((j, k) => y[j] = nr[rix[k]]); this.fkOnUpdate(rt, x, y, notes); this.setRow(rt, x, y); } notes.push(`ON UPDATE CASCADE changed ${pl(hits.length, 'row')} in ${rt.name}`); }
      else if (f.onUpdate === 'set null' || f.onUpdate === 'set default') { for (const x of hits) { const y = x.slice(); fix.forEach(j => y[j] = f.onUpdate === 'set null' ? null : this.defaultFor(rt, j)); this.check(rt, y, x); this.setRow(rt, x, y); } notes.push(`ON UPDATE ${f.onUpdate.toUpperCase()} changed ${pl(hits.length, 'row')} in ${rt.name}`); }
      else fail(`Cannot change ${t.name}(${f.refCols.join(', ')}) from (${rix.map(i => lit(r[i])).join(', ')}): ${pl(hits.length, 'row')} in ${rt.name} still reference${hits.length > 1 ? '' : 's'} it (add ON UPDATE CASCADE to the foreign key)`); }
  }
  refsTo(t) { const out = []; for (const rt of this.tables.values()) for (const f of rt.fks) if (f.table.toLowerCase() === t.name.toLowerCase()) out.push({ rt, f }); return out; }
  del(st) {
    const t = this.table(st.table); const alias = st.alias || t.name; const outer = this.outerEnv; const ctx = { db: this };
    let list = this.targets(t, alias, st.using, st.where, outer, ctx); const envs = new Map(list); list = this.orderLimit(list.map(x => x[0]), st, r => envs.get(r), ctx);
    this.fireStmt(t, 'before', 'DELETE'); const gone = list.filter(r => this.fireRow(t, 'before', 'DELETE', r, null));
    const notes = []; this.removeRows(t, gone, notes);
    for (const r of gone) this.fireRow(t, 'after', 'DELETE', r, null); this.fireStmt(t, 'after', 'DELETE'); this.lastCount = gone.length;
    return { kind: 'ok', msg: `${pl(gone.length, 'row')} deleted from ${t.name}` + (notes.length ? '; ' + notes.join('; ') : ''), changed: t.name, rel: this.returningRel(st.returning, t, alias, gone, outer) };
  }
  removeRows(t, gone, notes) {
    if (!gone.length) return; const set = new Set(gone);
    for (const { rt, f } of this.refsTo(t)) {
      const rix = f.refCols.map(c => colIndex(t, c)), fix = f.cols.map(c => colIndex(rt, c));
      const hits = rt.rows.filter(x => !(rt === t && set.has(x)) && gone.some(g => fix.every((j, k) => compare(x[j], g[rix[k]]) === 0)));
      if (!hits.length) continue;
      if (f.onDelete === 'cascade') { notes.push(`ON DELETE CASCADE removed ${hits.length} from ${rt.name}`); this.removeRows(rt, hits, notes); }
      else if (f.onDelete === 'set null' || f.onDelete === 'set default') { for (const x of hits) { const y = x.slice(); fix.forEach(j => y[j] = f.onDelete === 'set null' ? null : this.defaultFor(rt, j)); this.setRow(rt, x, y); } notes.push(`ON DELETE ${f.onDelete.toUpperCase()} changed ${hits.length} in ${rt.name}`); }
      else fail(`Cannot delete from ${t.name}: ${hits.length} row${hits.length > 1 ? 's' : ''} in ${rt.name} still reference ${hits.length > 1 ? 'them' : 'it'} (add ON DELETE CASCADE to the foreign key, or delete those first)`);
    }
    this.setRows(t, t.rows.filter(r => !set.has(r)));
  }
  truncate(st) {
    const ts = st.tables.map(n => this.table(n)); const names = new Set(ts.map(t => t.name.toLowerCase()));
    for (const t of [...ts]) for (const { rt } of this.refsTo(t)) if (!names.has(rt.name.toLowerCase())) { if (!st.cascade) { if (rt.rows.length) fail(`Cannot truncate ${t.name}: ${rt.name} has a foreign key to it (TRUNCATE ${t.name} CASCADE empties both)`); } else { ts.push(rt); names.add(rt.name.toLowerCase()); } }
    for (const t of ts) { this.setRows(t, []); if (st.restart) for (const c of t.cols) if (c.auto) c.auto.next = 1; }
    return { kind: 'ok', msg: `Emptied ${ts.map(t => t.name).join(', ')}${st.restart ? ' (identity counters restarted)' : ''}` };
  }
  merge(st) {
    const t = this.table(st.table); const alias = st.alias; const outer = this.outerEnv; const ctx = { db: this };
    const src = this.query(selectStar(st.src), outer, ctx); const tc = this.tcols(t, alias); const cols = [...tc, ...src.cols];
    const nullT = t.cols.map(() => null), nullS = src.cols.map(() => null); const before = t.rows.slice(); const matched = new Set();
    const acc = { n: 0, skipped: 0, updated: 0, replaced: 0, ret: [], notes: [] }; let upd = 0, del = 0;
    const pick = (list, env) => list.find(w => !w.cond || truth(evalExpr(w.cond, env, ctx)) === true);
    const act = (w, r, env) => {
      if (w.act === 'nothing') return;
      if (w.act === 'delete') { this.removeRows(t, [r], acc.notes); del++; acc.ret.push(r); return; }
      if (w.act === 'update') { const nr = r.slice(); for (const s of w.sets) this.assign(t, nr, s, env, ctx); this.computeGen(t, nr); this.check(t, nr, r); this.fkOnUpdate(t, r, nr, acc.notes); this.setRow(t, r, nr); upd++; acc.ret.push(r); return; }
      const ix = w.cols ? w.cols.map(c => colIndex(t, c)) : t.cols.map((_, i) => i); const given = new Array(t.cols.length).fill(undefined);
      if (w.values) { if (w.values.length !== ix.length) fail(`MERGE INSERT gives ${pl(w.values.length, 'value')} for ${pl(ix.length, 'column')}`); ix.forEach((i, k) => given[i] = w.values[k].k === 'default' ? DEF : evalExpr(w.values[k], env, ctx)); }
      this.insertOne(t, given, {}, ctx, outer, acc); };
    for (const sr of src.rows) {
      const hits = before.filter(r => truth(evalExpr(st.on, { cols, row: r.concat(sr), outer }, ctx)) === true);
      if (hits.length > 1) fail('MERGE: a source row matches more than one target row');
      if (hits.length) { const r = hits[0]; if (matched.has(r)) fail('MERGE: a target row is matched by more than one source row'); matched.add(r);
        const env = { cols, row: r.concat(sr), outer }; const w = pick(st.whens.filter(w => w.matched), env); if (w) act(w, r, env); }
      else { const env = { cols, row: nullT.concat(sr), outer }; const w = pick(st.whens.filter(w => !w.matched && !w.bySource), env); if (w) act(w, null, env); } }
    const bySrc = st.whens.filter(w => !w.matched && w.bySource);
    if (bySrc.length) for (const r of before) if (!matched.has(r) && t.rows.includes(r)) { const env = { cols, row: r.concat(nullS), outer }; const w = pick(bySrc, env); if (w) act(w, r, env); }
    this.lastCount = acc.n + upd + del;
    return { kind: 'ok', msg: `MERGE into ${t.name}: ${acc.n} inserted, ${upd} updated, ${del} deleted` + (acc.notes.length ? '; ' + acc.notes.join('; ') : ''), changed: t.name, rel: this.returningRel(st.returning, t, alias, acc.ret, outer) };
  }

  /* ---------- queries ---------- */
  // run a query without recording steps (subqueries, INSERT ... SELECT, views)
  query(q, outer, ctx) {
    const sub = { db: this, ctes: ctx?.ctes || this.dmlCtes || new Map(), outerCtx: ctx };
    // a correlated subquery runs once per outer row: plan it once
    this.planCache = this.planCache || new WeakMap(); let c = this.planCache.get(q);
    if (!c || c.ctes !== sub.ctes) { c = { ctes: sub.ctes, plan: this.plan(q, sub, true) }; this.planCache.set(q, c); }
    return this.runPlan(c.plan, outer, sub);
  }
  // turn a parsed query into a tree of operators. push: move WHERE conditions down to the tables / joins they need
  plan(q, ctx, push) {
    if (q.withs) {
      const ctes = this.cteMap(q.withs, q.recursive, ctx.ctes || new Map()); ctx = { ...ctx, ctes };
      const node = this.plan({ ...q, withs: null }, ctx, push); node.ctes = q.withs.map(w => w.name); return node;
    }
    if (q.wrap) { const node = this.plan(q.wrap, ctx, push); return this.finish(node, q, ctx); }
    if (q.type === 'setop') {
      const node = { op: 'setop', kind: q.op, all: q.all, kids: [this.plan(q.left, ctx, push), this.plan(q.right, ctx, push)] };
      return this.finish(node, q, ctx);
    }
    if (q.type === 'values') { const w = q.rows[0].length; for (const r of q.rows) if (r.length !== w) fail('Every VALUES row needs the same number of values'); return this.finish({ op: 'values', rows: q.rows }, q, ctx); }
    let node = q.from ? this.fromNode(q.from, ctx) : { op: 'one' };
    // GROUP BY 2, or GROUP BY an alias from the select list
    let groupBy = q.groupBy && q.groupBy.map(b => {
      if (b.k === 'num' && Number.isInteger(b.v)) { const it = q.items[b.v - 1]; if (!it || it.star) fail(`GROUP BY ${b.v}: there is no column ${b.v} in the select list`); return it.e; }
      if (b.k === 'col' && !b.t) { const it = q.items.find(i => i.alias && i.alias.toLowerCase() === b.n.toLowerCase()); const known = this.colNames(node); if (it && known && !known.some(n => n.toLowerCase() === b.n.toLowerCase())) return it.e; }
      return b; });
    if (q.where && collectWins(q.where, []).length) fail('Window functions are not allowed in WHERE: compute them in a subquery and filter outside, e.g. SELECT * FROM (SELECT ..., ROW_NUMBER() OVER (...) AS rn FROM ...) t WHERE rn = 1');
    let rest = conjuncts(q.where);
    if (push && rest.length) rest = this.pushDown(node, rest);
    if (rest.length) node = { op: 'filter', cond: andAll(rest), kids: [node] };
    const aggs = []; q.items.forEach(it => it.e && collectAggs(it.e, aggs)); collectAggs(q.having, aggs); (q.orderBy || []).forEach(o => collectAggs(o.e, aggs));
    if (groupBy || aggs.length) {
      node = { op: 'group', by: groupBy || [], sets: q.gsets || null, aggs, kids: [node] };
      if (q.having) node = { op: 'having', cond: q.having, kids: [node] };
    } else if (q.having) fail('HAVING needs GROUP BY or an aggregate');
    const wins = []; q.items.forEach(it => it.e && collectWins(it.e, wins)); (q.orderBy || []).forEach(o => collectWins(o.e, wins));
    if (wins.length) { for (const w of wins) w.over = this.resolveWindow(w.over, q.windows); node = { op: 'window', fns: wins, kids: [node] }; }
    node = { op: 'project', items: q.items, kids: [node] };
    if (q.distinct) node = { op: 'distinct', kids: [node] };
    return this.finish(node, q, ctx);
  }
  resolveWindow(w, defs) { if (!w.base) return w; const b = defs && defs[w.base]; if (!b) fail(`There is no window named ${w.base} (define it after HAVING: WINDOW ${w.base} AS (...))`);
    const base = this.resolveWindow(b, defs); return { base: null, name: w.base, partition: w.partition || base.partition, order: w.order || base.order, frame: w.frame || base.frame }; }
  finish(node, q, ctx) {
    if (q.orderBy) node = { op: 'sort', keys: q.orderBy, kids: [node] };
    if (q.distinctOn) node = { op: 'distinct', on: q.distinctOn, items: q.items, kids: [node] };
    if (q.limit != null || q.offset != null) {
      const n = q.limit ? evalExpr(q.limit, null, { db: this }) : null, off = q.offset ? evalExpr(q.offset, null, { db: this }) : 0;
      if (n !== null && (!isNum(n) || Number(n) < 0)) fail('LIMIT must be a number, 0 or more'); if (!isNum(off) || Number(off) < 0) fail('OFFSET must be a number, 0 or more');
      if (q.ties && !q.orderBy) fail('WITH TIES needs ORDER BY');
      node = { op: 'limit', n, off, ties: !!q.ties, percent: !!q.percent, kids: [node] };
    }
    return node;
  }
  fromNode(f, ctx) {
    if (f.kind === 'table') {
      const k = f.name.toLowerCase(); const sch = f.schema && f.schema.toLowerCase();
      if (sch === 'information_schema' || (!sch && (k === 'sqlite_master' || k === 'sqlite_schema'))) { const vname = sch ? 'information_schema.' + k : 'sqlite_master'; const v = this.virtualRel(vname);
        return { op: 'scan', src: 'virtual', vname, name: f.name, alias: f.alias, filter: null, cols: v.cols.map((c, i) => f.colAlias?.[i] ?? c.n), colAlias: f.colAlias }; }
      if (!sch && ctx.ctes && ctx.ctes.has(k)) return { op: 'scan', src: 'cte', name: ctx.ctes.get(k).name, alias: f.alias, cte: ctx.ctes.get(k), filter: null, colAlias: f.colAlias };
      if (this.views.has(k)) { const v = this.views.get(k); return { op: 'subquery', alias: f.alias, view: v.name, colNames: f.colAlias || v.cols, kids: [this.plan(v.q, { db: this, ctes: new Map() }, true)] }; }
      const t = this.table(f.name); if (f.colAlias && f.colAlias.length > t.cols.length) fail(`${f.alias}(${f.colAlias.join(', ')}) names more columns than ${t.name} has`);
      return { op: 'scan', src: 'table', name: t.name, alias: f.alias, filter: null, cols: t.cols.map((c, i) => f.colAlias?.[i] ?? c.name), colAlias: f.colAlias };
    }
    if (f.kind === 'sub') return { op: 'subquery', alias: f.alias, colNames: f.cols, lateral: !!f.lateral, kids: [this.plan(f.q, ctx, true)] };
    if (f.kind === 'fn') return { op: 'fnscan', call: f.call, alias: f.alias, ord: f.ord, lateral: true, cols: this.fnCols(f) };
    const l = this.fromNode(f.left, ctx), r = this.fromNode(f.right, ctx);
    const j = { op: 'join', jtype: f.jtype, cond: f.on || null, using: f.using || null, natural: !!f.natural, comma: !!f.comma, kids: [l, r] };
    if (r.lateral && (f.jtype === 'right' || f.jtype === 'full')) fail('A LATERAL subquery can only be on the right of an inner, left or cross join');
    if (f.natural || f.using) {
      const ln = this.colNames(l), rn = this.colNames(r);
      const names = f.using ? f.using : (ln && rn ? ln.filter(n => rn.some(m => m.toLowerCase() === n.toLowerCase())) : null);
      if (!names) fail('NATURAL JOIN needs to know the columns of both sides');
      j.using = names; j.cond = andAll(names.map(n => ({ k: 'bin', op: '=', l: { k: 'col', t: aliasFor(l, n, this), n }, r: { k: 'col', t: aliasFor(r, n, this), n } })));
      if (!names.length) j.jtype = j.jtype === 'inner' ? 'cross' : j.jtype;
    }
    return j;
  }
  // the columns a function in FROM gives
  fnCols(f) { const N = f.call.name, u = this.funcs.get(N.toLowerCase()); let names;
    if (u && u.table) names = u.table.map(c => c.name);
    else if (['JSON_EACH', 'JSONB_EACH', 'JSON_EACH_TEXT', 'JSONB_EACH_TEXT'].includes(N)) names = ['key', 'value'];
    else if (['JSON_ARRAY_ELEMENTS', 'JSONB_ARRAY_ELEMENTS', 'JSON_ARRAY_ELEMENTS_TEXT', 'JSONB_ARRAY_ELEMENTS_TEXT'].includes(N)) names = ['value'];
    else if (u && u.setof && !u.returns) names = null;
    else names = [f.alias];
    if (f.cols) names = f.cols.slice(0, (names || f.cols).length).concat((names || []).slice(f.cols.length));
    if (!names) fail(`${N}() returns rows without known columns: name them, FROM ${N.toLowerCase()}(...) AS t(a, b)`);
    return f.ord ? [...names, 'ordinality'] : names; }
  // a function in FROM: the rows it gives
  tableFn(call, outer, ctx) {
    const N = call.name; const env = { cols: [], row: [], outer }; const a = call.args.map(x => evalExpr(x, env, ctx));
    const u = this.funcs.get(N.toLowerCase());
    if (u) { if (u.setof || u.table) { const r = this.runUser(N.toLowerCase(), a); return 'scalar' in r ? [[r.scalar]] : r.rel.rows; } return [[this.callUser(N.toLowerCase(), a)]]; }
    switch (N) {
      case 'GENERATE_SERIES': { if (a.length < 2) fail('generate_series(start, stop[, step])'); if (a.some(v => v === null)) return [];
        const out = [];
        if (isDateStr(a[0]) && !isNum(a[0])) { const step = a[2] != null ? parseInterval(a[2]) : new Interval(0, 1, 0); if (!step.total()) fail('generate_series: the step cannot be zero'); let v = a[0]; const end = a[1];
          for (let i = 0; i < 100000 && (step.total() > 0 ? compare(v, end) <= 0 : compare(v, end) >= 0); i++) { out.push([v]); v = addInterval(v, step); } return out; }
        const s = num(a[0]), e = num(a[1]), st = a[2] != null ? num(a[2]) : 1; if (!st) fail('generate_series: the step cannot be zero');
        if (Math.abs((e - s) / st) > 1e6) fail('generate_series would give more than a million rows');
        for (let v = s; st > 0 ? v <= e : v >= e; v = +(v + st).toFixed(10)) out.push([v]); return out; }
      case 'UNNEST': { if (a[0] === null) return []; const s = String(a[0]).trim(); const body = s.startsWith('{') ? s.slice(1, -1) : s; if (!body) return [];
        return body.match(/"(?:[^"\\]|\\.)*"|[^,]+/g).map(x => { x = x.trim(); if (x === 'NULL') return [null]; if (x.startsWith('"')) return [x.slice(1, -1).replace(/\\(.)/g, '$1')]; return [isNum(x) ? Number(x) : x]; }); }
      case 'REGEXP_SPLIT_TO_TABLE': case 'STRING_TO_TABLE': case 'STRING_SPLIT': { if (a[0] === null) return []; const sep = N === 'REGEXP_SPLIT_TO_TABLE' ? mkRe(String(a[1]), '') : String(a[1]); return String(a[0]).split(sep).map(x => [x]); }
      case 'JSON_EACH': case 'JSONB_EACH': case 'JSON_EACH_TEXT': case 'JSONB_EACH_TEXT': { if (a[0] === null) return []; const o = JSON.parse(String(a[0])); return Object.entries(o).map(([k, v]) => [k, /TEXT/.test(N) && typeof v !== 'object' ? (v === null ? null : String(v)) : JSON.stringify(v)]); }
      case 'JSON_ARRAY_ELEMENTS': case 'JSONB_ARRAY_ELEMENTS': case 'JSON_ARRAY_ELEMENTS_TEXT': case 'JSONB_ARRAY_ELEMENTS_TEXT': { if (a[0] === null) return []; const o = JSON.parse(String(a[0])); if (!Array.isArray(o)) fail(`${N}: not a JSON array`); return o.map(v => [/TEXT/.test(N) && typeof v !== 'object' ? (v === null ? null : String(v)) : JSON.stringify(v)]); }
    }
    return [[evalExpr(call, env, ctx)]];   // a plain function: one row
  }
  // the column names a plan node produces, when they can be known before running it
  colNames(node) {
    if (node.op === 'scan') { if (node.src === 'table' || node.src === 'virtual') return node.cols; if (node.cte) { const n = node.cte.cols || itemNames(node.cte.q, this); return n && node.colAlias ? n.map((x, i) => node.colAlias[i] ?? x) : n; } return null; }
    if (node.op === 'subquery') return node.colNames || outNames(node.kids[0], this);
    if (node.op === 'fnscan') return node.cols;
    if (node.op === 'join') { const a = this.colNames(node.kids[0]), b = this.colNames(node.kids[1]); return a && b ? [...a, ...b.filter(n => !(node.using || []).some(u => u.toLowerCase() === n.toLowerCase()))] : null; }
    return null;
  }
  aliases(node) { if (node.op === 'scan' || node.op === 'subquery' || node.op === 'fnscan') return [node.alias]; if (node.op === 'join') return [...this.aliases(node.kids[0]), ...this.aliases(node.kids[1])]; return []; }
  // which aliases of this FROM tree an expression uses; null when a column can't be placed
  refsOf(e, node) {
    const out = new Set(); const leaves = [];
    (function walk(n) { if (n.op === 'join') n.kids.forEach(walk); else leaves.push(n); })(node);
    for (const c of colRefs(e)) {
      if (c.t) { const hit = leaves.find(l => l.alias.toLowerCase() === c.t.toLowerCase()); if (!hit) continue; out.add(hit.alias); continue; }
      const owners = leaves.filter(l => { const ns = this.colNames(l); return ns && ns.some(n => n.toLowerCase() === c.n.toLowerCase()); });
      if (owners.length === 1) out.add(owners[0].alias);
      else if (owners.length > 1) return null;
      else if (leaves.some(l => !this.colNames(l))) return null;   // can't tell: keep it on top
    }
    return out;
  }
  pushDown(root, conds) {
    let outer = false; (function walk(n) { if (n.op === 'join') { if (!['inner', 'cross'].includes(n.jtype)) outer = true; n.kids.forEach(walk); } })(root);
    if (outer) return conds;
    const rest = [];
    for (const c of conds) {
      if (hasSub(c)) { rest.push(c); continue; }
      const refs = this.refsOf(c, root); if (!refs || !refs.size) { rest.push(c); continue; }
      let n = root;
      for (;;) {
        if (n.op !== 'join') { if (n.op === 'scan') { n.filter = n.filter ? { k: 'bin', op: 'AND', l: n.filter, r: c } : c; n.pushed = (n.pushed || 0) + 1; } else rest.push(c); break; }
        const [l, r] = n.kids; const la = new Set(this.aliases(l)), ra = new Set(this.aliases(r));
        if ([...refs].every(a => la.has(a))) n = l; else if ([...refs].every(a => ra.has(a)) && !r.lateral) n = r;
        else { n.cond = n.cond ? { k: 'bin', op: 'AND', l: n.cond, r: c } : c; if (n.jtype === 'cross') { n.jtype = 'inner'; n.fromWhere = true; } n.pushed = (n.pushed || 0) + 1; break; }
      }
    }
    return rest;
  }

  // run a plan; with ctx.trace every operator's output is recorded as a step
  runPlan(node, outer, ctx) {
    if (node.op === 'join' && node.kids[1].lateral) return this.runLateral(node, outer, ctx);
    const kids = (node.op === 'subquery' || node.op === 'scan' || node.op === 'fnscan') ? [] : (node.kids || []).map(k => this.runPlan(k, outer, ctx));
    const t0 = Date.now();
    const out = this.runOp(node, kids, outer, ctx);
    if (ctx.trace) { node.rows = out.rows.length; node.ms = Date.now() - t0; ctx.trace.steps.push({ node, out, ins: kids }); }
    return out;
  }
  // LATERAL: the right side runs once per left row and may use its columns
  runLateral(node, outer, ctx) {
    const L = this.runPlan(node.kids[0], outer, ctx); const t0 = Date.now(); const right = node.kids[1]; const quiet = { ...ctx, trace: null };
    const rows = []; let rcols = null;
    for (const lr of L.rows) { const R = this.runPlan(right, { cols: L.cols, row: lr, outer }, quiet); rcols = rcols || R.cols; const cols = [...L.cols, ...R.cols]; let any = false;
      for (const rr of R.rows) { const row = lr.concat(rr); if (!node.cond || truth(evalExpr(node.cond, { cols, row, outer }, ctx)) === true) { rows.push(row); any = true; } }
      if (!any && node.jtype === 'left') rows.push(lr.concat(R.cols.map(() => null))); }
    if (!rcols) rcols = (this.colNames(right) || []).map(n => ({ t: right.alias, n }));
    const out = { cols: [...L.cols, ...rcols], rows };
    if (ctx.trace) { node.rows = rows.length; node.ms = Date.now() - t0; ctx.trace.steps.push({ node, out, ins: [L] }); }
    return out;
  }
  runOp(node, kids, outer, ctx) {
    const env = (cols, row) => ({ cols, row, outer });
    switch (node.op) {
      case 'one': return { cols: [], rows: [[]] };
      case 'values': { const e0 = { cols: [], row: [], outer }; return { cols: node.rows[0].map((_, i) => ({ n: 'column' + (i + 1) })), rows: node.rows.map(r => r.map(x => evalExpr(x, e0, ctx))) }; }
      case 'scan': {
        let base;
        if (node.src === 'cte') base = this.cteRel(node.cte, ctx);
        else if (node.src === 'virtual') base = this.virtualRel(node.vname);
        else { const t = this.table(node.name); base = { cols: t.cols.map(c => ({ n: c.name, type: c.type })), rows: t.rows }; }
        const cols = base.cols.map((c, i) => ({ t: node.alias, n: node.colAlias?.[i] ?? c.n, type: c.type }));
        node.read = base.rows.length;
        let rows = base.rows;
        if (node.filter) rows = rows.filter(r => truth(evalExpr(node.filter, env(cols, r), ctx)) === true);
        return { cols, rows };
      }
      case 'fnscan': { let rows = this.tableFn(node.call, outer, ctx); if (node.ord) rows = rows.map((r, i) => [...r, i + 1]);
        const w = node.cols.length; rows = rows.map(r => r.length === w ? r : r.length > w ? r.slice(0, w) : [...r, ...new Array(w - r.length).fill(null)]);
        return { cols: node.cols.map(n => ({ t: node.alias, n })), rows }; }
      case 'subquery': {
        const sctx = { ...ctx, trace: ctx.trace };
        const r = this.runPlan(node.kids[0], node.lateral ? outer : null, sctx);
        if (node.colNames && node.colNames.length > r.cols.length) fail(`${node.alias}(${node.colNames.join(', ')}) names ${node.colNames.length} columns but the subquery returns ${r.cols.length}`);
        return { cols: r.cols.map((c, i) => ({ t: node.alias, n: node.colNames?.[i] ?? c.n, type: c.type })), rows: r.rows };
      }
      case 'join': {
        const [L, R] = kids; const cols = [...L.cols, ...R.cols.map(c => ({ ...c }))];
        if (node.using) for (const u of node.using) { const i = R.cols.findIndex(c => c.n.toLowerCase() === u.toLowerCase()); if (i >= 0) cols[L.cols.length + i].hidden = true; }
        const rows = []; const nl = L.cols.length; let compared = 0;
        const nullL = L.cols.map(() => null), nullR = R.cols.map(() => null);
        const matchedR = new Set();
        if (L.rows.length * R.rows.length > 4e6) fail(`This join would compare ${L.rows.length} × ${R.rows.length} rows; add a join condition or less data`);
        for (const lr of L.rows) {
          let any = false;
          for (let j = 0; j < R.rows.length; j++) { const rr = R.rows[j]; const row = lr.concat(rr); compared++;
            if (!node.cond || truth(evalExpr(node.cond, env(cols, row), ctx)) === true) { rows.push(row); any = true; matchedR.add(j); } }
          if (!any && (node.jtype === 'left' || node.jtype === 'full')) rows.push(lr.concat(nullR));
        }
        if (node.jtype === 'right' || node.jtype === 'full') R.rows.forEach((rr, j) => { if (!matchedR.has(j)) rows.push(nullL.concat(rr)); });
        // USING / NATURAL: the shared column shows the value from whichever side has it
        if (node.using && (node.jtype === 'right' || node.jtype === 'full')) for (const u of node.using) { const li = L.cols.findIndex(c => c.n.toLowerCase() === u.toLowerCase()), ri = R.cols.findIndex(c => c.n.toLowerCase() === u.toLowerCase());
          if (li >= 0 && ri >= 0) rows.forEach(r => { if (r[li] === null) r[li] = r[nl + ri]; }); }
        node.compared = compared;
        return { cols, rows };
      }
      case 'filter': { const [I] = kids; return { cols: I.cols, rows: I.rows.filter(r => truth(evalExpr(node.cond, env(I.cols, r), ctx)) === true) }; }
      case 'group': {
        const [I] = kids; const by = node.by; const sets = node.sets || [by.map((_, i) => i)];
        // which columns of the input the GROUP BY names, so SELECT can use them
        const gcolIdx = by.map(b => { if (b.k !== 'col') return -1; const f = findCol({ cols: I.cols, row: [], outer: null }, b.t, b.n); return f ? f.i : -1; });
        const gs = [];
        for (const set of sets) { const inSet = new Set(set); const groups = new Map();
          for (const r of I.rows) { const e = env(I.cols, r); const kv = by.map((b, i) => inSet.has(i) ? evalExpr(b, e, ctx) : null); const k = keyOf(kv);
            if (!groups.has(k)) groups.set(k, { key: kv, rows: [], inSet }); groups.get(k).rows.push(r); }
          if (!set.length && !groups.size) groups.set('[]', { key: by.map(() => null), rows: [], inSet });
          gs.push(...groups.values()); }
        for (const g of gs) {
          const grp = { rows: g.rows, cols: I.cols, aggs: null, gcols: new Map(), gexprs: new Map(), absent: new Set() };
          by.forEach((b, n) => { if (!g.inSet.has(n)) grp.absent.add(exprStr(b)); if (gcolIdx[n] >= 0) grp.gcols.set(gcolIdx[n], g.key[n]); else grp.gexprs.set(exprStr(b), g.key[n]); });
          const genv = { cols: I.cols, row: g.rows[0] || I.cols.map(() => null), outer, grp };
          grp.aggs = new Map(); for (const a of node.aggs) grp.aggs.set(a, aggregate(a, g.rows, I.cols, genv, ctx));
          g.env = genv;
        }
        const aggNames = []; const shown = node.aggs.filter(a => { const s = exprStr(a); if (aggNames.includes(s)) return false; aggNames.push(s); return true; });
        return { cols: [...by.map(b => ({ n: exprStr(b) })), ...shown.map(a => ({ n: exprStr(a) }))], rows: gs.map(g => [...g.key, ...shown.map(a => g.env.grp.aggs.get(a))]),
          groups: gs.map(g => g.env), groupRows: gs.map(g => g.rows.length), inCols: I.cols };
      }
      case 'having': { const [I] = kids; const keep = I.groups.map(g => truth(evalExpr(node.cond, g, ctx)) === true);
        return { ...I, rows: I.rows.filter((_, i) => keep[i]), groups: I.groups.filter((_, i) => keep[i]), groupRows: I.groupRows.filter((_, i) => keep[i]) }; }
      case 'window': {
        const [I] = kids; const envs = I.groups || I.rows.map(r => env(I.cols, r));
        for (const f of node.fns) { const vals = this.windowValues(f, envs, ctx); envs.forEach((e, i) => (e.win || (e.win = new Map())).set(f, vals[i])); }
        const names = []; const shown = node.fns.filter(f => { const s = exprStr(f); if (names.includes(s)) return false; names.push(s); return true; });
        return { ...I, cols: [...I.cols, ...shown.map(f => ({ n: exprStr(f) }))], rows: I.rows.map((r, i) => [...r, ...shown.map(f => envs[i].win.get(f))]), envs, baseCols: I.baseCols || I.cols };
      }
      case 'project': {
        const [I] = kids; const envs = I.envs || I.groups || I.rows.map(r => env(I.cols, r));
        const inCols = I.groups ? I.inCols : (I.baseCols || I.cols);
        const cols = [], getters = [];
        for (const it of node.items) {
          if (it.star) {
            if (I.groups) fail('SELECT * cannot be used with GROUP BY: list the grouped columns');
            const hit = inCols.map((c, i) => [c, i]).filter(([c]) => !c.hidden && (!it.table || (c.t && c.t.toLowerCase() === it.table.toLowerCase())));
            if (it.table && !hit.length) fail(`Unknown table ${it.table} in ${it.table}.*`);
            for (const [c, i] of hit) { cols.push({ n: c.n, t: c.t, type: c.type }); getters.push(e => e.row[i]); }
            continue;
          }
          cols.push({ n: it.alias || (it.e.k === 'col' ? it.e.n : exprStr(it.e)) }); getters.push(e => evalExpr(it.e, e, ctx));
        }
        return { cols, rows: envs.map(e => getters.map(g => g(e))), src: envs };
      }
      case 'distinct': { const [I] = kids; const seen = new Set(); const rows = [], src = [], keys = [];
        const keyFn = node.on ? this.distinctOnKey(node, I, ctx) : r => keyOf(r);
        I.rows.forEach((r, i) => { const k = keyFn(r, i); if (seen.has(k)) return; seen.add(k); rows.push(r); src.push(I.src?.[i]); if (I.keys) keys.push(I.keys[i]); }); return { cols: I.cols, rows, src, keys: I.keys && keys }; }
      case 'sort': {
        const [I] = kids; const proj = (node.kids[0].op === 'project' || node.kids[0].op === 'distinct');
        const keyFns = node.keys.map(k => {
          const e = k.e;
          if (e.k === 'num' && Number.isInteger(e.v)) { if (e.v < 1 || e.v > I.cols.length) fail(`ORDER BY ${e.v}: there are only ${I.cols.length} columns`); return (r) => r[e.v - 1]; }
          if (e.k === 'col' && !e.t) { const i = I.cols.findIndex(c => c.n.toLowerCase() === e.n.toLowerCase()); if (i >= 0 && I.cols.filter(c => c.n.toLowerCase() === e.n.toLowerCase()).length === 1) return r => r[i]; }
          if (proj && I.src) { const s = exprStr(e); const i = node.kids[0].op === 'project' ? node.kids[0].items.findIndex(it => it.e && exprStr(it.e) === s) : -1; if (i >= 0) return r => r[i]; return (r, n) => evalExpr(e, I.src[n], ctx); }
          return r => evalExpr(e, env(I.cols, r), ctx);
        });
        const idx = I.rows.map((r, n) => ({ n, k: keyFns.map(f => f(r, n)) }));
        idx.sort((a, b) => cmpOrd(a.k, b.k, node.keys) || a.n - b.n);
        return { cols: I.cols, rows: idx.map(o => I.rows[o.n]), src: I.src && idx.map(o => I.src[o.n]), keys: idx.map(o => o.k) };
      }
      case 'limit': { const [I] = kids; const off = Number(node.off) || 0; let n = node.n == null ? null : Number(node.n); if (node.percent && n != null) n = Math.ceil(I.rows.length * n / 100);
        let end = n == null ? I.rows.length : off + n;
        if (node.ties && I.keys && end > off && end < I.rows.length) { const last = keyOf(I.keys[end - 1]); while (end < I.rows.length && keyOf(I.keys[end]) === last) end++; }
        return { cols: I.cols, rows: I.rows.slice(off, end), src: I.src && I.src.slice(off, end) }; }
      case 'setop': {
        const [A, B] = kids; if (A.cols.length !== B.cols.length) fail(`${node.kind} needs the same number of columns on both sides (${A.cols.length} vs ${B.cols.length})`);
        const cols = A.cols.map(c => ({ n: c.n }));
        if (node.kind === 'UNION') { if (node.all) return { cols, rows: [...A.rows, ...B.rows] }; const seen = new Set(); return { cols, rows: [...A.rows, ...B.rows].filter(r => { const k = keyOf(r); if (seen.has(k)) return false; seen.add(k); return true; }) }; }
        const count = new Map(); for (const r of B.rows) { const k = keyOf(r); count.set(k, (count.get(k) || 0) + 1); }
        const rows = []; const seen = new Set();
        for (const r of A.rows) { const k = keyOf(r); const c = count.get(k) || 0;
          if (node.kind === 'INTERSECT') { if (!c) continue; if (node.all) { count.set(k, c - 1); rows.push(r); } else if (!seen.has(k)) { seen.add(k); rows.push(r); } }
          else { if (node.all) { if (c) { count.set(k, c - 1); continue; } rows.push(r); } else if (!c && !seen.has(k)) { seen.add(k); rows.push(r); } } }
        return { cols, rows };
      }
    }
    fail('Unknown operator ' + node.op);
  }
  distinctOnKey(node, I, ctx) {
    const fns = node.on.map(e => {
      if (e.k === 'num' && Number.isInteger(e.v)) return r => r[e.v - 1];
      const s = exprStr(e); const i = node.items.findIndex(it => it.e && exprStr(it.e) === s); if (i >= 0 && !node.items.slice(0, i).some(it => it.star)) return r => r[i];
      if (e.k === 'col' && !e.t) { const j = I.cols.findIndex(c => c.n.toLowerCase() === e.n.toLowerCase()); if (j >= 0) return r => r[j]; }
      return (r, n) => evalExpr(e, I.src[n], ctx); });
    return (r, n) => keyOf(fns.map(f => f(r, n))); }
  // a window function's value for every row: partitions, ORDER BY peers, and the frame
  windowValues(f, envs, ctx) {
    const w = f.over, N = f.name, out = new Array(envs.length); const ord = w.order || [];
    const parts = new Map(); envs.forEach((e, i) => { const k = w.partition ? keyOf(w.partition.map(p => evalExpr(p, e, ctx))) : ''; if (!parts.has(k)) parts.set(k, []); parts.get(k).push(i); });
    const fr = w.frame; if (fr && fr.unit === 'RANGE' && (fr.start.e || fr.end.e) && ord.length !== 1) fail('RANGE with an offset needs exactly one ORDER BY column');
    for (const idx0 of parts.values()) {
      const keys = new Map(idx0.map(i => [i, ord.map(o => evalExpr(o.e, envs[i], ctx))]));
      const idx = ord.length ? idx0.slice().sort((a, b) => cmpOrd(keys.get(a), keys.get(b), ord) || a - b) : idx0;
      const P = idx.length; const peer = []; let g = 0; idx.forEach((i, p) => { if (p && cmpOrd(keys.get(idx[p - 1]), keys.get(i), ord) !== 0) g++; peer.push(g); });
      const gStart = [], gEnd = []; peer.forEach((x, p) => { if (gStart[x] === undefined) gStart[x] = p; gEnd[x] = p; });
      const at = (k, p) => evalExpr(f.args[k], envs[idx[p]], ctx);
      const off = (b, p) => { const v = evalExpr(b.e, envs[idx[p]], ctx); if (v === null || (!(v instanceof Interval) && num(v) < 0)) fail('A frame offset must be 0 or more'); return v; };
      const shift = (v, d, s) => isDateStr(v) && !isNum(v) ? addInterval(v, d instanceof Interval ? d : new Interval(0, num(d), 0), s) : num(v) + s * num(d instanceof Interval ? d.total() : d);
      // the frame of position p as [first, last]; list when rows are excluded
      const frame = p => {
        let s, e;
        if (!fr) { if (!ord.length) { s = 0; e = P - 1; } else { s = 0; e = gEnd[peer[p]]; } }
        else if (fr.unit === 'ROWS') { const b = (x, st) => x.k === 'up' ? 0 : x.k === 'uf' ? P - 1 : x.k === 'cur' ? p : x.k === 'p' ? p - num(off(x, p)) : p + num(off(x, p)); s = Math.max(0, b(fr.start, true)); e = Math.min(P - 1, b(fr.end, false)); }
        else if (fr.unit === 'GROUPS') { const G = peer[P - 1]; const b = (x, st) => { if (x.k === 'up') return 0; if (x.k === 'uf') return P - 1; const gg = x.k === 'cur' ? peer[p] : x.k === 'p' ? peer[p] - num(off(x, p)) : peer[p] + num(off(x, p)); if (gg < 0) return st ? 0 : -1; if (gg > G) return st ? P : P - 1; return st ? gStart[gg] : gEnd[gg]; }; s = b(fr.start, true); e = b(fr.end, false); }
        else { const me = keys.get(idx[p])[0]; const desc = ord[0]?.desc;
          const lo = x => { if (x.k === 'up') return 0; if (x.k === 'uf') return P; if (x.k === 'cur' || me === null) return gStart[peer[p]];
            const d = off(x, p); const lim = shift(me, d, (x.k === 'p') !== !!desc ? -1 : 1); let q = 0; while (q < P && (keys.get(idx[q])[0] === null || (desc ? compare(keys.get(idx[q])[0], lim) > 0 : compare(keys.get(idx[q])[0], lim) < 0))) q++; return q; };
          const hi = x => { if (x.k === 'uf') return P - 1; if (x.k === 'up') return -1; if (x.k === 'cur' || me === null) return gEnd[peer[p]];
            const d = off(x, p); const lim = shift(me, d, (x.k === 'p') !== !!desc ? -1 : 1); let q = P - 1; while (q >= 0 && (keys.get(idx[q])[0] === null || (desc ? compare(keys.get(idx[q])[0], lim) < 0 : compare(keys.get(idx[q])[0], lim) > 0))) q--; return q; };
          s = lo(fr.start); e = hi(fr.end); }
        if (fr && fr.exclude) { const list = []; for (let q = s; q <= e; q++) { if (fr.exclude === 'cur' && q === p) continue; if (fr.exclude === 'group' && peer[q] === peer[p]) continue; if (fr.exclude === 'ties' && peer[q] === peer[p] && q !== p) continue; list.push(q); } return { s, e, list }; }
        return { s, e };
      };
      const positions = fm => fm.list || (fm.e < fm.s ? [] : Array.from({ length: fm.e - fm.s + 1 }, (_, k) => fm.s + k));
      // aggregates: the same frame gives the same value; a frame from the start grows one row at a time
      let lastKey = null, lastVal; const run = { n: 0, sum: 0, cnt: 0, min: null, max: null, upTo: -1, bad: false };
      const fast = ['SUM', 'COUNT', 'AVG', 'MIN', 'MAX'].includes(N) && !f.distinct && !f.filter && !f.order;
      for (let p = 0; p < P; p++) { const i = idx[p]; let v;
        switch (N) {
          case 'ROW_NUMBER': v = p + 1; break;
          case 'RANK': v = gStart[peer[p]] + 1; break;
          case 'DENSE_RANK': v = peer[p] + 1; break;
          case 'PERCENT_RANK': v = P > 1 ? gStart[peer[p]] / (P - 1) : 0; break;
          case 'CUME_DIST': v = (gEnd[peer[p]] + 1) / P; break;
          case 'NTILE': { const k = num(evalExpr(f.args[0], envs[i], ctx)); if (!(k > 0)) fail('NTILE needs a number above 0'); const base = Math.floor(P / k), extra = P % k, big = extra * (base + 1);
            v = p < big ? Math.floor(p / (base + 1)) + 1 : extra + Math.floor((p - big) / Math.max(1, base)) + 1; break; }
          case 'LAG': case 'LEAD': { if (!f.args.length) fail(`${N}(value[, offset[, default]])`); const k = f.args[1] ? num(evalExpr(f.args[1], envs[i], ctx)) : 1; const dir = N === 'LAG' ? -1 : 1; let q = p;
            if (f.ignoreNulls) { let left = k; while (left > 0) { q += dir; if (q < 0 || q >= P) break; if (at(0, q) !== null) left--; } } else q = p + dir * k;
            v = q >= 0 && q < P ? at(0, q) : (f.args[2] ? evalExpr(f.args[2], envs[i], ctx) : null); break; }
          case 'FIRST_VALUE': case 'LAST_VALUE': case 'NTH_VALUE': { let list = positions(frame(p)); if (f.ignoreNulls) list = list.filter(q => at(0, q) !== null);
            const q = N === 'FIRST_VALUE' ? list[0] : N === 'LAST_VALUE' ? list[list.length - 1] : list[num(evalExpr(f.args[1], envs[i], ctx)) - 1]; v = q === undefined ? null : at(0, q); break; }
          default: {
            if (!AGGS.has(N)) fail(`${N}() cannot be used with OVER`);
            const fm = frame(p); const key = fm.list ? null : fm.s + ':' + fm.e;
            if (key && key === lastKey) { v = lastVal; break; }
            if (fast && !fm.list && fm.s === 0 && fm.e >= run.upTo && !run.bad) {
              for (let q = run.upTo + 1; q <= fm.e; q++) { const x = f.star ? 1 : at(0, q); run.n++; if (x === null || x === undefined) continue; if (x instanceof Interval || (N !== 'COUNT' && N !== 'MIN' && N !== 'MAX' && !isNum(x))) { run.bad = true; break; }
                run.cnt++; if (N === 'SUM' || N === 'AVG') run.sum += Number(x); if (run.min === null || compare(x, run.min) < 0) run.min = x; if (run.max === null || compare(x, run.max) > 0) run.max = x; }
              if (!run.bad) { run.upTo = fm.e; v = N === 'COUNT' ? (f.star ? run.n : run.cnt) : N === 'SUM' ? (run.cnt ? run.sum : null) : N === 'AVG' ? (run.cnt ? run.sum / run.cnt : null) : N === 'MIN' ? run.min : run.max; lastKey = key; lastVal = v; break; } }
            const items = []; for (const q of positions(fm)) { const e2 = envs[idx[q]]; if (f.filter && truth(evalExpr(f.filter, e2, ctx)) !== true) continue;
              items.push({ v: f.star ? 1 : f.args[0] ? evalExpr(f.args[0], e2, ctx) : 1, w: f.args[1] ? evalExpr(f.args[1], e2, ctx) : undefined, ord: f.order ? f.order.map(o => evalExpr(o.e, e2, ctx)) : null }); }
            v = aggFinish(f, items, envs[i], ctx); lastKey = key; lastVal = v; }
        }
        out[i] = v; }
    }
    return out;
  }
  // a WITH query, materialized once; WITH RECURSIVE repeats the recursive part until nothing new comes out
  cteRel(cte, ctx) {
    if (cte.rel) return cte.rel;
    if (cte.busy) fail(`${cte.name} refers to itself: write WITH RECURSIVE`);
    const run = (q, extra) => { const c = { db: this, ctes: new Map(cte.scope || ctx.ctes) }; if (extra) c.ctes.set(cte.name.toLowerCase(), { ...cte, rel: extra }); return this.query(q, null, c); };
    const named = rel => { if (cte.cols && cte.cols.length !== rel.cols.length) fail(`${cte.name}(${cte.cols.join(', ')}) names ${cte.cols.length} columns but its query gives ${rel.cols.length}`); return { cols: rel.cols.map((c, i) => ({ n: cte.cols ? cte.cols[i] : c.n })), rows: rel.rows }; };
    const q = cte.q;
    const selfRef = JSON.stringify(q).toLowerCase().includes(`"name":"${cte.name.toLowerCase()}"`);
    cte.busy = true;
    try {
      if (cte.recursive && q.type === 'setop' && q.op === 'UNION' && selfRef) {
        let all = named(run(q.left)); let work = all; const seen = new Set(all.rows.map(keyOf));
        for (let it = 0; it < 10000 && work.rows.length; it++) {
          const next = named(run(q.right, work)); const fresh = q.all ? next.rows : next.rows.filter(r => { const k = keyOf(r); if (seen.has(k)) return false; seen.add(k); return true; });
          if (!fresh.length) break; all = { cols: all.cols, rows: [...all.rows, ...fresh] }; work = { cols: all.cols, rows: fresh };
          if (all.rows.length > 100000) fail(`WITH RECURSIVE ${cte.name} grew past 100000 rows: is the stop condition right?`);
        }
        cte.rel = all; return all;
      }
      cte.rel = named(run(q)); return cte.rel;
    } finally { cte.busy = false; }
  }
}
function colIndex(t, name) { const i = t.cols.findIndex(c => c.k === String(name).toLowerCase()); if (i < 0) fail(`Table ${t.name} has no column ${name} (columns: ${t.cols.map(c => c.name).join(', ')})`); return i; }
function aliasFor(node, n, db) { if (node.op === 'join') { for (const k of node.kids) { const ns = db.colNames(k); if (ns && ns.some(x => x.toLowerCase() === n.toLowerCase())) return aliasFor(k, n, db); } return null; } return node.alias; }
function itemNames(q, db) { if (q.type === 'setop') return itemNames(q.left, db); if (q.wrap) return itemNames(q.wrap, db); if (q.items.some(i => i.star)) return null; return q.items.map(i => i.alias || (i.e.k === 'col' ? i.e.n : exprStr(i.e))); }
function outNames(node, db) { while (node && ['sort', 'limit', 'distinct'].includes(node.op)) node = node.kids[0];
  if (!node) return null; if (node.op === 'setop') return outNames(node.kids[0], db);
  if (node.op === 'project') { if (node.items.some(i => i.star)) return null; return node.items.map(i => i.alias || (i.e.k === 'col' ? i.e.n : exprStr(i.e))); } return null; }

/* ---------------- labels and relational algebra for plan nodes ---------------- */
export function opLabel(n) {
  switch (n.op) {
    case 'one': return 'One empty row (no FROM)';
    case 'values': return `VALUES: ${n.rows.length} row${n.rows.length === 1 ? '' : 's'} written in the query`;
    case 'fnscan': return `Rows from ${exprStr(n.call)}${n.ord ? ' WITH ORDINALITY' : ''} AS ${n.alias}`;
    case 'window': return 'Window functions ' + [...new Set(n.fns.map(exprStr))].join(', ');
    case 'scan': return `Scan ${n.name}${n.alias && n.alias.toLowerCase() !== n.name.toLowerCase() ? ' AS ' + n.alias : ''}${n.filter ? ' WHERE ' + exprStr(n.filter) : ''}`;
    case 'subquery': return n.view ? `View ${n.view}${n.alias !== n.view ? ' AS ' + n.alias : ''}` : `${n.lateral ? 'LATERAL subquery' : 'Subquery'} AS ${n.alias}`;
    case 'join': return `${{ inner: 'Inner join', left: 'Left outer join', right: 'Right outer join', full: 'Full outer join', cross: 'Cross join (every pair)' }[n.jtype]}${n.cond ? ' ON ' + exprStr(n.cond) : ''}`;
    case 'filter': return 'Filter WHERE ' + exprStr(n.cond);
    case 'group': return n.by.length ? `Group by ${n.by.map(exprStr).join(', ')}${n.aggs.length ? ', compute ' + [...new Set(n.aggs.map(exprStr))].join(', ') : ''}` : `Aggregate the whole input: ${[...new Set(n.aggs.map(exprStr))].join(', ')}`;
    case 'having': return 'Keep groups HAVING ' + exprStr(n.cond);
    case 'project': return 'Project ' + n.items.map(i => i.star ? (i.table ? i.table + '.*' : '*') : exprStr(i.e) + (i.alias ? ' AS ' + i.alias : '')).join(', ');
    case 'distinct': return n.on ? `Keep the first row of each (${n.on.map(exprStr).join(', ')}) (DISTINCT ON)` : 'Remove duplicates (DISTINCT)';
    case 'sort': return 'Sort by ' + n.keys.map(k => exprStr(k.e) + (k.desc ? ' DESC' : '')).join(', ');
    case 'limit': return `Limit ${n.n ?? 'all'}${n.percent ? ' percent' : ''}${n.ties ? ' with ties' : ''}${n.off ? ' offset ' + n.off : ''}`;
    case 'setop': return n.kind + (n.all ? ' ALL' : '');
  }
  return n.op;
}
export function raOf(n) {
  const k = n.kids || [];
  switch (n.op) {
    case 'one': return '{()}';
    case 'values': return `{${n.rows.map(r => '(' + r.map(exprStr).join(', ') + ')').join(', ')}}`;
    case 'fnscan': return `ρ[${n.alias}](${exprStr(n.call)})`;
    case 'window': return `ω[${[...new Set(n.fns.map(exprStr))].join(', ')}](${raOf(k[0])})`;
    case 'scan': { let s = n.name; if (n.alias && n.alias.toLowerCase() !== n.name.toLowerCase()) s = `ρ[${n.alias}](${s})`; return n.filter ? `σ[${raExpr(n.filter)}](${s})` : s; }
    case 'subquery': return `ρ[${n.alias}](${raOf(k[0])})`;
    case 'join': { const sym = { inner: n.cond ? '⋈' : '×', left: '⟕', right: '⟖', full: '⟗', cross: '×' }[n.jtype];
      const cond = n.natural ? '' : n.cond && n.jtype !== 'cross' ? `[${raExpr(n.cond)}]` : ''; return `(${raOf(k[0])} ${sym}${cond} ${raOf(k[1])})`; }
    case 'filter': case 'having': return `σ[${raExpr(n.cond)}](${raOf(k[0])})`;
    case 'group': return `γ[${[...n.by.map(exprStr), ...[...new Set(n.aggs.map(exprStr))]].join(', ')}](${raOf(k[0])})`;
    case 'project': return `π[${n.items.map(i => i.star ? (i.table ? i.table + '.*' : '*') : exprStr(i.e) + (i.alias ? '→' + i.alias : '')).join(', ')}](${raOf(k[0])})`;
    case 'distinct': return n.on ? `δ[${n.on.map(exprStr).join(', ')}](${raOf(k[0])})` : `δ(${raOf(k[0])})`;
    case 'sort': return `τ[${n.keys.map(x => exprStr(x.e) + (x.desc ? '↓' : '')).join(', ')}](${raOf(k[0])})`;
    case 'limit': return `limit[${n.n ?? '∞'}${n.off ? ', offset ' + n.off : ''}](${raOf(k[0])})`;
    case 'setop': return `(${raOf(k[0])} ${{ UNION: '∪', INTERSECT: '∩', EXCEPT: '−' }[n.kind]} ${raOf(k[1])})`;
  }
  return n.op;
}

/* ---------------- statistics from data, for the cost tab ---------------- */
export function statsText(db, scale = 1) {
  const lines = ['-- statistics measured from the SQL tab' + (scale !== 1 ? `, every table × ${scale}` : ''), 'block 4096', 'memory 12', 'seek 4', 'transfer 0.1', ''];
  for (const t of db.tables.values()) {
    const n = t.rows.length * scale;
    const width = Math.max(8, Math.round(t.cols.reduce((s, c, i) => s + avgWidth(t.rows.map(r => r[i]), c.type), 0)));
    lines.push(`table ${t.name} rows ${n} width ${width}`);
    t.cols.forEach((c, i) => {
      const vals = t.rows.map(r => r[i]).filter(v => v !== null);
      const V = Math.max(1, new Set(vals.map(String)).size * (t.pk.length === 1 && t.pk[0] === c.k ? scale : 1));
      const nums = vals.every(isNum) && vals.length ? vals.map(Number) : null;
      const idx = db.indexes.find(x => x.table === t.name && x.cols[0].toLowerCase() === c.k);
      let s = `  ${c.name} distinct ${V}`;
      if (nums) s += ` min ${Math.min(...nums)} max ${Math.max(...nums)}`;
      s += ` width ${Math.round(avgWidth(t.rows.map(r => r[i]), c.type))}`;
      if (t.pk.length === 1 && t.pk[0] === c.k) s += ' key index btree clustered';
      else if (idx) s += ` index ${idx.using === 'hash' ? 'hash' : 'btree'}`;
      lines.push(s);
    });
    lines.push('');
  }
  return lines.join('\n');
}
function avgWidth(vals, type) { if (NUM_TYPES.test(type || '')) return /BIGINT|DOUBLE|FLOAT|REAL|DECIMAL|NUMERIC/.test(type) ? 8 : 4;
  const v = vals.filter(x => x !== null); if (!v.length) return 4; return v.reduce((s, x) => s + String(x).length, 0) / v.length + 2; }
