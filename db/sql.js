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
const OPS = ['<=', '>=', '<>', '!=', '||', '=', '<', '>', '+', '-', '*', '/', '%', '(', ')', ',', '.', ';'];
export function tokenize(src) {
  const out = []; let i = 0; const n = src.length;
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && src[i + 1] === '-') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    const pos = i;
    if (c === "'") { let s = ''; i++;
      for (;;) { if (i >= n) fail('A text value is missing its closing quote \''); if (src[i] === "'") { if (src[i + 1] === "'") { s += "'"; i += 2; continue; } i++; break; } s += src[i++]; }
      out.push({ t: 'str', v: s, pos }); continue; }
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
  'IN IS NULL LIKE BETWEEN CASE WHEN THEN ELSE END EXISTS ALL ANY SOME DISTINCT ASC DESC INTO VALUES SET WITH RECURSIVE NULLS FIRST LAST WINDOW OVER RETURNING').split(' '));
export const AGGS = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'GROUP_CONCAT', 'STRING_AGG', 'LISTAGG']);

/* ---------------- parser ---------------- */
class Parser {
  constructor(src) { this.src = src; this.t = tokenize(src); this.i = 0; }
  peek(k = 0) { return this.t[this.i + k]; }
  next() { return this.t[this.i++]; }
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
  statement() {
    if (this.isKw('SELECT', 'WITH') || this.isOp('(')) return { type: 'query', q: this.query() };
    if (this.eatKw('EXPLAIN')) { this.eatKw('PLAN'); this.eatKw('FOR'); return { type: 'explain', q: this.query() }; }
    if (this.eatKw('CREATE')) {
      this.eatKw('OR') && this.kw('REPLACE');
      const unique = !!this.eatKw('UNIQUE');
      if (this.eatKw('TABLE')) return this.createTable();
      if (this.eatKw('INDEX')) { const name = this.ident(); this.kw('ON'); const table = this.ident('a table'); let using = null;
        if (this.eatKw('USING')) using = this.ident().toLowerCase();
        this.op('('); const cols = [this.ident('a column')]; this.eatKw('ASC', 'DESC'); while (this.eatOp(',')) { cols.push(this.ident('a column')); this.eatKw('ASC', 'DESC'); } this.op(')');
        if (!using && this.eatKw('USING')) using = this.ident().toLowerCase();
        return { type: 'createIndex', name, table, cols, unique, using: using || 'btree' }; }
      if (this.eatKw('VIEW')) { const name = this.ident(); this.kw('AS'); return { type: 'createView', name, q: this.query() }; }
      this.err('expected TABLE, INDEX or VIEW');
    }
    if (this.eatKw('DROP')) { const what = this.eatKw('TABLE', 'VIEW', 'INDEX') || this.err('expected TABLE, VIEW or INDEX'); let ifExists = false;
      if (this.eatKw('IF')) { this.kw('EXISTS'); ifExists = true; } const name = this.ident(); this.eatKw('CASCADE'); return { type: 'drop', what, name, ifExists }; }
    if (this.eatKw('INSERT')) { this.kw('INTO'); const table = this.ident('a table'); let cols = null;
      if (this.isOp('(') && !this.isKwAt(1, 'SELECT', 'WITH')) { this.op('('); cols = [this.ident('a column')]; while (this.eatOp(',')) cols.push(this.ident('a column')); this.op(')'); }
      if (this.eatKw('VALUES')) { const rows = []; do { this.op('('); const r = [this.expr()]; while (this.eatOp(',')) r.push(this.expr()); this.op(')'); rows.push(r); } while (this.eatOp(','));
        return { type: 'insert', table, cols, rows }; }
      return { type: 'insert', table, cols, q: this.query() }; }
    if (this.eatKw('UPDATE')) { const table = this.ident('a table'); const alias = this.alias(); this.kw('SET'); const sets = [];
      do { const col = this.ident('a column'); this.op('='); sets.push({ col, e: this.expr() }); } while (this.eatOp(','));
      const where = this.eatKw('WHERE') ? this.expr() : null; return { type: 'update', table, alias, sets, where }; }
    if (this.eatKw('DELETE')) { this.kw('FROM'); const table = this.ident('a table'); const alias = this.alias(); const where = this.eatKw('WHERE') ? this.expr() : null; return { type: 'delete', table, alias, where }; }
    if (this.isKw('ALTER', 'TRUNCATE', 'GRANT', 'COMMIT', 'BEGIN', 'ROLLBACK')) { const w = this.next().u;
      if (w === 'COMMIT' || w === 'BEGIN' || w === 'ROLLBACK') { while (!this.isOp(';') && this.peek().t !== 'eof') this.next(); return { type: 'noop', msg: w + ' (nothing to do: every statement here commits at once)' }; }
      if (w === 'TRUNCATE') { this.eatKw('TABLE'); return { type: 'delete', table: this.ident('a table'), where: null }; }
      this.err(w + ' is not supported here'); }
    this.err('expected a statement (SELECT, INSERT, CREATE TABLE...)');
  }
  createTable() {
    let ifNot = false; if (this.eatKw('IF')) { this.kw('NOT'); this.kw('EXISTS'); ifNot = true; }
    const name = this.ident('a table name'); this.op('(');
    const cols = [], pk = [], uniques = [], fks = [], checks = [];
    do {
      if (this.isKw('CONSTRAINT') && this.isKwAt(2, 'PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK')) this.i += 2;
      if (this.eatKw('PRIMARY')) { this.kw('KEY'); pk.push(...this.nameList()); continue; }
      if (this.eatKw('UNIQUE')) { uniques.push(this.nameList()); continue; }
      if (this.eatKw('FOREIGN')) { this.kw('KEY'); const c = this.nameList(); fks.push({ cols: c, ...this.references() }); continue; }
      if (this.eatKw('CHECK')) { this.op('('); checks.push(this.expr()); this.op(')'); continue; }
      const cname = this.ident('a column name'); let type = '';
      if (this.peek().t === 'id' && !this.isKw('PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'REFERENCES', 'CHECK', 'DEFAULT', 'CONSTRAINT')) {
        type = this.next().v.toUpperCase(); if (this.isKw('VARYING', 'PRECISION')) type += ' ' + this.next().u;
        if (this.eatOp('(')) { const a = [this.next().v]; while (this.eatOp(',')) a.push(this.next().v); this.op(')'); type += '(' + a.join(',') + ')'; } }
      const col = { name: cname, k: cname.toLowerCase(), type, notNull: false, def: null };
      for (;;) {
        if (this.eatKw('CONSTRAINT')) { this.ident(); continue; }
        if (this.eatKw('PRIMARY')) { this.kw('KEY'); pk.push(cname); this.eatKw('AUTOINCREMENT', 'AUTO_INCREMENT'); continue; }
        if (this.eatKw('NOT')) { this.kw('NULL'); col.notNull = true; continue; }
        if (this.eatKw('NULL')) continue;
        if (this.eatKw('UNIQUE')) { uniques.push([cname]); continue; }
        if (this.eatKw('DEFAULT')) { col.def = this.primary(); continue; }
        if (this.eatKw('CHECK')) { this.op('('); checks.push(this.expr()); this.op(')'); continue; }
        if (this.isKw('REFERENCES')) { fks.push({ cols: [cname], ...this.references() }); continue; }
        if (this.eatKw('AUTOINCREMENT', 'AUTO_INCREMENT')) continue;
        break;
      }
      cols.push(col);
    } while (this.eatOp(','));
    this.op(')');
    return { type: 'createTable', name, cols, pk, uniques, fks, checks, ifNot };
  }
  nameList() { this.op('('); const a = [this.ident('a column')]; while (this.eatOp(',')) a.push(this.ident('a column')); this.op(')'); return a; }
  references() { this.kw('REFERENCES'); const table = this.ident('a table'); const refCols = this.isOp('(') ? this.nameList() : null; let onDelete = 'restrict';
    while (this.eatKw('ON')) { const w = this.eatKw('DELETE', 'UPDATE'); let act;
      if (this.eatKw('CASCADE')) act = 'cascade'; else if (this.eatKw('SET')) { act = this.eatKw('NULL') ? 'set null' : (this.kw('DEFAULT'), 'set null'); } else { this.eatKw('NO') && this.kw('ACTION'); this.eatKw('RESTRICT'); act = 'restrict'; }
      if (w === 'DELETE') onDelete = act; }
    return { table, refCols, onDelete }; }

  // query := [WITH ...] setExpr [ORDER BY ...] [LIMIT / OFFSET / FETCH]
  query() {
    let withs = null, recursive = false;
    if (this.eatKw('WITH')) { recursive = !!this.eatKw('RECURSIVE'); withs = [];
      do { const name = this.ident('a name for the WITH query'); const cols = this.isOp('(') ? this.nameList() : null; this.kw('AS'); this.op('('); const q = this.query(); this.op(')'); withs.push({ name, cols, q }); } while (this.eatOp(',')); }
    let q = this.setExpr();
    if (this.isKw('ORDER') || this.isKw('LIMIT', 'OFFSET', 'FETCH')) {
      if (q.type === 'select' && (q.orderBy || q.limit != null)) q = { type: 'select', wrap: q };   // (select ... limit) order by
      if (this.eatKw('ORDER')) { this.kw('BY'); q.orderBy = this.orderList(); }
      this.limitClause(q);
    }
    if (withs) q = { ...q, withs, recursive };
    return q;
  }
  limitClause(q) {
    if (this.eatKw('LIMIT')) { const a = this.expr(); if (this.eatOp(',')) { q.offset = a; q.limit = this.expr(); } else q.limit = a; }
    if (this.eatKw('OFFSET')) { q.offset = this.expr(); this.eatKw('ROWS', 'ROW'); }
    if (this.eatKw('FETCH')) { this.eatKw('FIRST', 'NEXT'); q.limit = this.isKw('ROWS', 'ROW') ? { k: 'num', v: 1 } : this.expr(); this.eatKw('ROWS', 'ROW'); this.kw('ONLY'); }
  }
  orderList() { const a = []; do { const e = this.expr(); const desc = this.eatKw('DESC') === 'DESC'; this.eatKw('ASC'); let nulls = null; if (this.eatKw('NULLS')) nulls = this.eatKw('FIRST', 'LAST'); a.push({ e, desc, nulls }); } while (this.eatOp(',')); return a; }
  setExpr() {
    let l = this.selectCore();
    for (;;) {
      const op = this.eatKw('UNION', 'INTERSECT', 'EXCEPT', 'MINUS'); if (!op) break;
      const all = this.eatKw('ALL') === 'ALL'; this.eatKw('DISTINCT');
      l = { type: 'setop', op: op === 'MINUS' ? 'EXCEPT' : op, all, left: l, right: this.selectCore() };
    }
    return l;
  }
  selectCore() {
    if (this.isOp('(')) { this.op('('); const q = this.query(); this.op(')'); return q; }
    this.kw('SELECT');
    const q = { type: 'select', distinct: false, items: [], from: null, where: null, groupBy: null, having: null, orderBy: null, limit: null, offset: null };
    if (this.eatKw('DISTINCT')) q.distinct = true; else this.eatKw('ALL');
    if (this.eatKw('TOP')) q.limit = this.primary();
    do {
      if (this.eatOp('*')) { q.items.push({ star: true }); continue; }
      const t = this.peek();
      if (t.t === 'id' && this.peek(1).v === '.' && this.peek(2).v === '*') { this.i += 3; q.items.push({ star: true, table: t.v }); continue; }
      const e = this.expr(); q.items.push({ e, alias: this.alias() });
    } while (this.eatOp(','));
    if (this.eatKw('FROM')) { q.from = this.fromItem(); while (this.eatOp(',')) q.from = { kind: 'join', jtype: 'cross', left: q.from, right: this.fromItem(), comma: true }; }
    if (this.eatKw('WHERE')) q.where = this.expr();
    if (this.eatKw('GROUP')) { this.kw('BY'); q.groupBy = [this.expr()]; while (this.eatOp(',')) q.groupBy.push(this.expr()); }
    if (this.eatKw('HAVING')) q.having = this.expr();
    if (this.isKw('WINDOW')) this.err('window functions are not supported');
    return q;
  }
  fromItem() {
    let l = this.fromPrimary();
    for (;;) {
      let jtype = null, natural = false;
      if (this.eatKw('NATURAL')) natural = true;
      if (this.eatKw('CROSS')) { this.kw('JOIN'); l = { kind: 'join', jtype: 'cross', left: l, right: this.fromPrimary() }; continue; }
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
    if (this.eatOp('(')) {
      if (this.isKw('SELECT', 'WITH') || this.isOp('(')) { const q = this.query(); this.op(')'); const alias = this.alias(); if (!alias) this.err('a subquery in FROM needs a name, e.g. (SELECT ...) AS t');
        let cols = null; if (this.isOp('(')) cols = this.nameList(); return { kind: 'sub', q, alias, cols }; }
      const f = this.fromItem(); this.op(')'); return f;
    }
    const name = this.ident('a table name'); return { kind: 'table', name, alias: this.alias() || name };
  }

  /* expressions, lowest precedence first */
  expr() { return this.or(); }
  or() { let l = this.and(); while (this.eatKw('OR')) l = { k: 'bin', op: 'OR', l, r: this.and() }; return l; }
  and() { let l = this.not(); while (this.eatKw('AND')) l = { k: 'bin', op: 'AND', l, r: this.not() }; return l; }
  not() { if (this.eatKw('NOT')) return { k: 'un', op: 'NOT', e: this.not() }; return this.pred(); }
  pred() {
    let l = this.concat();
    for (;;) {
      if (this.eatKw('IS')) { const not = !!this.eatKw('NOT'); if (this.eatKw('TRUE', 'FALSE')) { this.err('use = TRUE / = FALSE instead'); } this.kw('NULL'); l = { k: 'isnull', e: l, not }; continue; }
      const not = this.isKw('NOT') && this.isKwAt(1, 'IN', 'BETWEEN', 'LIKE', 'ILIKE') ? (this.next(), true) : false;
      if (this.eatKw('IN')) { this.op('(');
        if (this.isKw('SELECT', 'WITH')) { const q = this.query(); this.op(')'); l = { k: 'in', e: l, q, not }; }
        else { const list = [this.expr()]; while (this.eatOp(',')) list.push(this.expr()); this.op(')'); l = { k: 'in', e: l, list, not }; }
        continue; }
      if (this.eatKw('BETWEEN')) { const lo = this.concat(); this.kw('AND'); const hi = this.concat(); l = { k: 'between', e: l, lo, hi, not }; continue; }
      const lk = this.eatKw('LIKE', 'ILIKE'); if (lk) { const pat = this.concat(); let esc = null; if (this.eatKw('ESCAPE')) esc = this.primary(); l = { k: 'like', e: l, pat, not, ci: lk === 'ILIKE', esc }; continue; }
      if (not) this.err('expected IN, BETWEEN or LIKE after NOT');
      const t = this.peek();
      if (t.t === 'op' && ['=', '<>', '<', '<=', '>', '>='].includes(t.v)) { this.i++;
        const q = this.eatKw('ANY', 'SOME', 'ALL');
        if (q) { this.op('('); const sub = this.query(); this.op(')'); l = { k: 'quant', op: t.v, e: l, q: q === 'ALL' ? 'all' : 'any', query: sub }; continue; }
        l = { k: 'bin', op: t.v, l, r: this.concat() }; continue; }
      return l;
    }
  }
  concat() { let l = this.add(); while (this.eatOp('||')) l = { k: 'bin', op: '||', l, r: this.add() }; return l; }
  add() { let l = this.mul(); for (;;) { if (this.eatOp('+')) l = { k: 'bin', op: '+', l, r: this.mul() }; else if (this.eatOp('-')) l = { k: 'bin', op: '-', l, r: this.mul() }; else return l; } }
  mul() { let l = this.unary(); for (;;) { const t = this.peek(); if (t.t === 'op' && ['*', '/', '%'].includes(t.v)) { this.i++; l = { k: 'bin', op: t.v, l, r: this.unary() }; } else if (this.isKw('MOD')) { this.i++; l = { k: 'bin', op: '%', l, r: this.unary() }; } else if (this.isKw('DIV')) { this.i++; l = { k: 'fn', name: 'TRUNC', args: [{ k: 'bin', op: '/', l, r: this.unary() }] }; } else return l; } }
  unary() { if (this.eatOp('-')) { const e = this.unary(); return e.k === 'num' ? { k: 'num', v: -e.v } : { k: 'un', op: '-', e }; } if (this.eatOp('+')) return this.unary(); return this.primary(); }
  primary() {
    const t = this.peek();
    if (t.t === 'num') { this.i++; return { k: 'num', v: t.v, raw: t.raw }; }
    if (t.t === 'str') { this.i++; return { k: 'str', v: t.v }; }
    if (this.eatOp('(')) {
      if (this.isKw('SELECT', 'WITH')) { const q = this.query(); this.op(')'); return { k: 'sub', q }; }
      const e = this.expr(); if (this.isOp(',')) this.err('row values like (a, b) are not supported'); this.op(')'); return e; }
    if (this.eatOp('*')) return { k: 'star' };
    if (t.t !== 'id') this.err('expected a value');
    if (!t.q) {
      if (this.eatKw('NULL')) return { k: 'null' };
      if (this.eatKw('TRUE')) return { k: 'bool', v: true };
      if (this.eatKw('FALSE')) return { k: 'bool', v: false };
      if (this.isKw('DATE', 'TIMESTAMP', 'TIME') && this.peek(1).t === 'str') { this.i++; return { k: 'str', v: this.next().v }; }
      if (this.isKw('CURRENT_DATE', 'CURRENT_TIMESTAMP', 'SYSDATE', 'NOW') && !(this.peek(1).v === '(' && t.u !== 'NOW')) { this.i++; if (this.eatOp('(')) this.op(')'); return { k: 'fn', name: t.u === 'CURRENT_DATE' ? 'CURRENT_DATE' : 'NOW', args: [] }; }
      if (this.eatKw('EXISTS')) { this.op('('); const q = this.query(); this.op(')'); return { k: 'exists', q }; }
      if (this.eatKw('CASE')) { const base = this.isKw('WHEN') ? null : this.expr(); const whens = [];
        while (this.eatKw('WHEN')) { const c = this.expr(); this.kw('THEN'); whens.push([c, this.expr()]); }
        const els = this.eatKw('ELSE') ? this.expr() : null; this.kw('END'); return { k: 'case', base, whens, els }; }
      if (this.isKw('CAST') && this.peek(1).v === '(') { this.i += 2; const e = this.expr(); this.kw('AS'); let type = this.next().v.toUpperCase(); if (this.eatOp('(')) { while (!this.eatOp(')')) this.next(); } return { k: 'cast', e, type }; }
      if (this.isKw('EXTRACT') && this.peek(1).v === '(') { this.i += 2; const field = this.next().v.toUpperCase(); this.kw('FROM'); const e = this.expr(); this.op(')'); return { k: 'fn', name: field, args: [e] }; }
      if (RESERVED.has(t.u) && !(this.peek(1).v === '(' && ['LEFT', 'RIGHT'].includes(t.u))) this.err('expected a value');
    }
    this.i++;
    if (this.eatOp('(')) {
      const name = t.v.toUpperCase(); const f = { k: 'fn', name, args: [], distinct: false };
      if (this.eatKw('DISTINCT')) f.distinct = true; else this.eatKw('ALL');
      if (this.eatOp('*')) { f.star = true; this.op(')'); }
      else if (!this.eatOp(')')) { f.args.push(this.expr()); while (this.eatOp(',')) f.args.push(this.expr()); if (this.eatKw('SEPARATOR')) f.args.push(this.expr()); this.op(')'); }
      if (this.eatKw('WITHIN')) { this.kw('GROUP'); this.op('('); this.kw('ORDER'); this.kw('BY'); f.order = this.orderList(); this.op(')'); }
      if (this.isKw('OVER')) this.err('window functions (OVER ...) are not supported');
      return f;
    }
    if (this.eatOp('.')) { const n = this.ident('a column name'); return { k: 'col', t: t.v, n }; }
    return { k: 'col', t: null, n: t.v };
  }
}
export const parseScript = (src) => new Parser(src).script();
export function parseQuery(src) { const p = new Parser(src); const q = p.query(); p.eatOp(';'); if (p.peek().t !== 'eof') p.err('expected the end of the query'); return q; }

/* ---------------- printing (labels, relational algebra) ---------------- */
const lit = v => v === null || v === undefined ? 'NULL' : typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : String(v);
const RA_OP = { AND: '∧', OR: '∨', '<>': '≠', '<=': '≤', '>=': '≥' };
export function exprStr(e, ra) {
  if (!e) return '';
  const S = x => exprStr(x, ra);
  switch (e.k) {
    case 'num': return e.raw ?? String(e.v);
    case 'str': return lit(e.v);
    case 'null': return 'NULL';
    case 'bool': return e.v ? 'TRUE' : 'FALSE';
    case 'star': return '*';
    case 'col': return e.t ? `${e.t}.${e.n}` : e.n;
    case 'bin': { const p = x => (x.k === 'bin' && prec(x.op) < prec(e.op)) ? `(${S(x)})` : S(x); return `${p(e.l)} ${ra ? RA_OP[e.op] || e.op : e.op} ${p(e.r)}`; }
    case 'un': return e.op === 'NOT' ? (ra ? `¬(${S(e.e)})` : `NOT ${S(e.e)}`) : `-${S(e.e)}`;
    case 'fn': return `${e.name}(${e.distinct ? 'DISTINCT ' : ''}${e.star ? '*' : e.args.map(S).join(', ')})`;
    case 'isnull': return `${S(e.e)} IS ${e.not ? 'NOT ' : ''}NULL`;
    case 'in': return `${S(e.e)} ${e.not ? 'NOT ' : ''}IN (${e.list ? e.list.map(S).join(', ') : 'SELECT …'})`;
    case 'between': return `${S(e.e)} ${e.not ? 'NOT ' : ''}BETWEEN ${S(e.lo)} AND ${S(e.hi)}`;
    case 'like': return `${S(e.e)} ${e.not ? 'NOT ' : ''}LIKE ${S(e.pat)}`;
    case 'exists': return 'EXISTS (SELECT …)';
    case 'sub': return '(SELECT …)';
    case 'quant': return `${S(e.e)} ${e.op} ${e.q.toUpperCase()} (SELECT …)`;
    case 'case': return 'CASE … END';
    case 'cast': return `CAST(${S(e.e)} AS ${e.type})`;
  }
  return '?';
}
const prec = op => ({ OR: 1, AND: 2, '=': 4, '<>': 4, '<': 4, '<=': 4, '>': 4, '>=': 4, '||': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7 })[op] || 9;
// relational algebra uses symbols for the logic
const raExpr = e => exprStr(e, true);

/* ---------------- values ---------------- */
const isNum = v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)));
const NUM_TYPES = /^(INT|INTEGER|SMALLINT|BIGINT|TINYINT|NUMBER|NUMERIC|DECIMAL|REAL|FLOAT|DOUBLE|SERIAL)/;
export function compare(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return null;
  if (typeof a === 'boolean') a = +a; if (typeof b === 'boolean') b = +b;
  if (typeof a === 'number' || typeof b === 'number') { if (isNum(a) && isNum(b)) { const x = Number(a), y = Number(b); return x < y ? -1 : x > y ? 1 : 0; } }
  a = String(a); b = String(b); return a < b ? -1 : a > b ? 1 : 0;
}
const and3 = (a, b) => (a === false || b === false) ? false : (a === null || b === null) ? null : true;
const or3 = (a, b) => (a === true || b === true) ? true : (a === null || b === null) ? null : false;
const truth = v => v === null || v === undefined ? null : typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : !!v;
export const keyOf = row => JSON.stringify(row.map(v => typeof v === 'number' ? v : v === undefined ? null : v));
function likeRe(p, ci, esc) { let s = '';
  for (let i = 0; i < p.length; i++) { const c = p[i]; if (esc && c === esc) { s += (p[++i] || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    s += c === '%' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  return new RegExp('^' + s + '$', ci ? 'is' : 's'); }

/* ---------------- evaluation ---------------- */
// env: {cols:[{t,n,hidden}], row:[...], outer:env|null, grp:{rows, cols, aggs:Map, gcols:Map(index->value), gexprs:Map(str->value)}|null}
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
export function evalExpr(e, env, ctx) {
  const g = env && env.grp;
  if (g && g.gexprs.size && e.k !== 'col' && e.k !== 'num' && e.k !== 'str') { const s = exprStr(e); if (g.gexprs.has(s)) return g.gexprs.get(s); }
  switch (e.k) {
    case 'num': case 'str': case 'bool': return e.v;
    case 'null': return null;
    case 'col': {
      const f = findCol(env, e.t, e.n, ctx);
      if (!f) fail(`Unknown column ${e.t ? e.t + '.' : ''}${e.n}` + (env && env.cols.length ? ` (here there are: ${[...new Set(env.cols.filter(c => !c.hidden).map(c => (c.t ? c.t + '.' : '') + c.n))].join(', ')})` : ''));
      const fg = f.env.grp;
      if (fg && !ctx?.inAgg) { if (fg.gcols.has(f.i)) return fg.gcols.get(f.i);
        fail(`Column ${exprStr(e)} must be in GROUP BY or inside an aggregate like COUNT, SUM, MAX…`); }
      return f.env.row[f.i];
    }
    case 'star': fail('* is only allowed in SELECT * or COUNT(*)');
    case 'un': { const v = evalExpr(e.e, env, ctx); if (e.op === 'NOT') { const t = truth(v); return t === null ? null : !t; } return v === null ? null : -Number(v); }
    case 'bin': {
      if (e.op === 'AND') { const a = truth(evalExpr(e.l, env, ctx)); if (a === false) return false; return and3(a, truth(evalExpr(e.r, env, ctx))); }
      if (e.op === 'OR') { const a = truth(evalExpr(e.l, env, ctx)); if (a === true) return true; return or3(a, truth(evalExpr(e.r, env, ctx))); }
      const a = evalExpr(e.l, env, ctx), b = evalExpr(e.r, env, ctx);
      if (e.op === '||') return a === null || b === null ? null : String(a) + String(b);
      if (a === null || b === null) return null;
      switch (e.op) {
        case '=': return compare(a, b) === 0; case '<>': return compare(a, b) !== 0;
        case '<': return compare(a, b) < 0; case '<=': return compare(a, b) <= 0; case '>': return compare(a, b) > 0; case '>=': return compare(a, b) >= 0;
        case '+': return Number(a) + Number(b); case '-': return Number(a) - Number(b); case '*': return Number(a) * Number(b);
        case '/': { if (Number(b) === 0) return null; const r = Number(a) / Number(b); return Number.isInteger(Number(a)) && Number.isInteger(Number(b)) && ctx?.intDiv ? Math.trunc(r) : r; }
        case '%': return Number(b) === 0 ? null : Number(a) % Number(b);
      }
      break;
    }
    case 'isnull': { const v = evalExpr(e.e, env, ctx); return e.not ? v !== null && v !== undefined : v === null || v === undefined; }
    case 'between': { const v = evalExpr(e.e, env, ctx), lo = evalExpr(e.lo, env, ctx), hi = evalExpr(e.hi, env, ctx);
      const r = and3(cmpTruth(compare(v, lo), c => c >= 0), cmpTruth(compare(v, hi), c => c <= 0)); return e.not ? (r === null ? null : !r) : r; }
    case 'like': { const v = evalExpr(e.e, env, ctx), p = evalExpr(e.pat, env, ctx); if (v === null || p === null) return null;
      const r = likeRe(String(p), e.ci, e.esc && evalExpr(e.esc, env, ctx)).test(String(v)); return e.not ? !r : r; }
    case 'in': {
      const v = evalExpr(e.e, env, ctx); const vals = e.list ? e.list.map(x => evalExpr(x, env, ctx)) : subRows(e.q, env, ctx, 1).map(r => r[0]);
      if (v === null) return vals.length ? null : !!e.not;
      let r = false; for (const x of vals) { const c = compare(v, x); if (c === 0) { r = true; break; } if (c === null) r = null; }
      return e.not ? (r === null ? null : !r) : r;
    }
    case 'exists': { const r = subRows(e.q, env, ctx, 0, 1).length > 0; return r; }
    case 'sub': { const rows = subRows(e.q, env, ctx, 1, 2); if (rows.length > 1) fail('A subquery used as a value returned more than one row'); return rows.length ? rows[0][0] : null; }
    case 'quant': {
      const v = evalExpr(e.e, env, ctx); const vals = subRows(e.query, env, ctx, 1).map(r => r[0]);
      const test = x => { const c = compare(v, x); if (c === null) return null; return { '=': c === 0, '<>': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 }[e.op]; };
      if (e.q === 'all') { let r = true; for (const x of vals) r = and3(r, test(x)); return r; }
      let r = false; for (const x of vals) r = or3(r, test(x)); return r;
    }
    case 'case': {
      if (e.base) { const b = evalExpr(e.base, env, ctx); for (const [w, t] of e.whens) if (compare(b, evalExpr(w, env, ctx)) === 0) return evalExpr(t, env, ctx); }
      else for (const [w, t] of e.whens) if (truth(evalExpr(w, env, ctx)) === true) return evalExpr(t, env, ctx);
      return e.els ? evalExpr(e.els, env, ctx) : null;
    }
    case 'cast': { const v = evalExpr(e.e, env, ctx); if (v === null) return null;
      if (/^(INT|INTEGER|SMALLINT|BIGINT)/.test(e.type)) return Math.trunc(Number(v));
      if (NUM_TYPES.test(e.type)) return Number(v); if (/^BOOL/.test(e.type)) return truth(v); return String(v); }
    case 'fn': return callFn(e, env, ctx);
  }
  fail('Cannot evaluate ' + exprStr(e));
}
const cmpTruth = (c, f) => c === null ? null : f(c);
function subRows(q, env, ctx, width, limit) {
  const r = ctx.db.query(q, env, ctx); if (width && r.cols.length !== width) fail(`The subquery must return exactly ${width} column (it returns ${r.cols.length})`);
  return limit ? r.rows.slice(0, limit) : r.rows;
}
function callFn(e, env, ctx) {
  const N = e.name;
  if (AGGS.has(N)) {
    const g = env && (env.grp || findGrp(env));
    if (!g || !g.aggs) fail(`${N}() is an aggregate: it can only be used in SELECT, HAVING or ORDER BY, not in WHERE or ON (filter groups with HAVING)`);
    if (g.aggs.has(e)) return g.aggs.get(e);
    return aggregate(e, g.rows, g.cols, env, ctx);
  }
  const a = e.args.map(x => evalExpr(x, env, ctx)); const s = a[0];
  const nul = a.some(v => v === null || v === undefined);
  switch (N) {
    case 'UPPER': case 'UCASE': return nul ? null : String(s).toUpperCase();
    case 'LOWER': case 'LCASE': return nul ? null : String(s).toLowerCase();
    case 'LENGTH': case 'LEN': case 'CHAR_LENGTH': return nul ? null : String(s).length;
    case 'SUBSTR': case 'SUBSTRING': { if (nul) return null; const st = Number(a[1]); const from = st > 0 ? st - 1 : st < 0 ? String(s).length + st : 0; return a.length > 2 ? String(s).substr(from, Number(a[2])) : String(s).substr(from); }
    case 'TRIM': return nul ? null : String(s).trim(); case 'LTRIM': return nul ? null : String(s).replace(/^\s+/, ''); case 'RTRIM': return nul ? null : String(s).replace(/\s+$/, '');
    case 'REPLACE': return nul ? null : String(s).split(String(a[1])).join(String(a[2] ?? ''));
    case 'INSTR': return nul ? null : String(s).indexOf(String(a[1])) + 1;
    case 'CONCAT': return a.filter(v => v !== null).join('');
    case 'ROUND': return nul ? null : (() => { const d = a.length > 1 ? Number(a[1]) : 0, m = Math.pow(10, d); return Math.round(Number(s) * m) / m; })();
    case 'TRUNC': case 'TRUNCATE': return nul ? null : (() => { const d = a.length > 1 ? Number(a[1]) : 0, m = Math.pow(10, d); return Math.trunc(Number(s) * m) / m; })();
    case 'ABS': return nul ? null : Math.abs(Number(s)); case 'FLOOR': return nul ? null : Math.floor(Number(s)); case 'CEIL': case 'CEILING': return nul ? null : Math.ceil(Number(s));
    case 'MOD': return nul ? null : Number(a[0]) % Number(a[1]); case 'POWER': case 'POW': return nul ? null : Math.pow(Number(a[0]), Number(a[1]));
    case 'SQRT': return nul ? null : Math.sqrt(Number(s)); case 'LN': return nul ? null : Math.log(Number(s)); case 'LOG': return nul ? null : a.length > 1 ? Math.log(Number(a[1])) / Math.log(Number(a[0])) : Math.log10(Number(s)); case 'EXP': return nul ? null : Math.exp(Number(s));
    case 'SIGN': return nul ? null : Math.sign(Number(s));
    case 'COALESCE': case 'IFNULL': case 'NVL': case 'ISNULL': return a.find(v => v !== null && v !== undefined) ?? null;
    case 'NULLIF': return compare(a[0], a[1]) === 0 ? null : a[0];
    case 'GREATEST': return nul ? null : a.reduce((m, v) => compare(v, m) > 0 ? v : m); case 'LEAST': return nul ? null : a.reduce((m, v) => compare(v, m) < 0 ? v : m);
    case 'YEAR': case 'MONTH': case 'DAY': { if (nul) return null; const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s)); if (!m) return null; return Number(m[N === 'YEAR' ? 1 : N === 'MONTH' ? 2 : 3]); }
    case 'CURRENT_DATE': return new Date().toISOString().slice(0, 10);
    case 'NOW': return new Date().toISOString().slice(0, 19).replace('T', ' ');
    case 'TO_CHAR': return nul ? null : String(s);
    case 'TO_NUMBER': return nul ? null : Number(s);
    case 'TO_DATE': return nul ? null : String(s);
  }
  fail(`Unknown function ${N}()`);
}
function findGrp(env) { for (let e = env; e; e = e.outer) if (e.grp) return e.grp; return null; }
function aggregate(e, rows, cols, env, ctx) {
  const N = e.name;
  if (N === 'COUNT' && e.star) return rows.length;
  let vals = [];
  const sub = { inAgg: true, db: ctx.db, outerCtx: ctx };
  for (const r of rows) { const v = evalExpr(e.args[0], { cols, row: r, outer: env.outer }, sub); if (v !== null && v !== undefined) vals.push(v); }
  if (e.distinct) { const seen = new Set(); vals = vals.filter(v => { const k = JSON.stringify(v); if (seen.has(k)) return false; seen.add(k); return true; }); }
  switch (N) {
    case 'COUNT': return vals.length;
    case 'SUM': return vals.length ? vals.reduce((s, v) => s + Number(v), 0) : null;
    case 'AVG': return vals.length ? vals.reduce((s, v) => s + Number(v), 0) / vals.length : null;
    case 'MIN': return vals.length ? vals.reduce((m, v) => compare(v, m) < 0 ? v : m) : null;
    case 'MAX': return vals.length ? vals.reduce((m, v) => compare(v, m) > 0 ? v : m) : null;
    default: { const sep = e.args[1] ? evalExpr(e.args[1], env, ctx) : (N === 'GROUP_CONCAT' ? ',' : ''); return vals.length ? vals.map(String).join(sep) : null; }
  }
}
function collectAggs(e, out) {
  if (!e || typeof e !== 'object') return out;
  if (e.k === 'fn' && AGGS.has(e.name)) { out.push(e); return out; }
  if (e.k === 'sub' || e.k === 'exists' || e.q) return out;   // aggregates inside a subquery belong to it
  for (const v of Object.values(e)) { if (Array.isArray(v)) v.forEach(x => Array.isArray(x) ? x.forEach(y => collectAggs(y, out)) : collectAggs(x, out)); else if (v && typeof v === 'object' && v.k) collectAggs(v, out); }
  return out;
}
const hasSub = e => !!e && typeof e === 'object' && (e.k === 'sub' || e.k === 'exists' || e.k === 'quant' || (e.k === 'in' && e.q) || Object.values(e).some(v => Array.isArray(v) ? v.some(x => Array.isArray(x) ? x.some(hasSub) : hasSub(x)) : (v && typeof v === 'object' && v.k && hasSub(v))));
const colRefs = (e, out = []) => { if (!e || typeof e !== 'object') return out; if (e.k === 'col') { out.push(e); return out; } if (e.q || e.query) return out;
  for (const v of Object.values(e)) { if (Array.isArray(v)) v.forEach(x => Array.isArray(x) ? x.forEach(y => colRefs(y, out)) : colRefs(x, out)); else if (v && typeof v === 'object' && v.k) colRefs(v, out); } return out; };
export const conjuncts = e => !e ? [] : (e.k === 'bin' && e.op === 'AND') ? [...conjuncts(e.l), ...conjuncts(e.r)] : [e];
export const andAll = list => list.reduce((a, b) => a ? { k: 'bin', op: 'AND', l: a, r: b } : b, null);

/* ---------------- database ---------------- */
export class Database {
  constructor() { this.tables = new Map(); this.views = new Map(); this.indexes = []; }
  table(name, need = true) { const t = this.tables.get(String(name).toLowerCase()); if (!t && need) fail(`There is no table "${name}"${this.tables.size ? ' (tables: ' + [...this.tables.values()].map(t => t.name).join(', ') + ')' : ''}`); return t; }
  clone() { const d = new Database(); for (const [k, t] of this.tables) d.tables.set(k, { ...t, rows: t.rows.map(r => r.slice()) }); d.views = new Map(this.views); d.indexes = this.indexes.slice(); return d; }

  // run a whole script; every statement gives one result, the first error stops the rest
  run(src, opts = {}) {
    let stmts; try { stmts = parseScript(src); } catch (e) { return [{ kind: 'error', msg: e.message }]; }
    const out = [];
    for (const st of stmts) {
      try { out.push({ ...this.exec(st, opts), text: st.text }); }
      catch (e) { if (!(e instanceof SqlError)) console.error(e); out.push({ kind: 'error', msg: e.message, text: st.text }); break; }
    }
    return out;
  }
  exec(st, opts = {}) {
    switch (st.type) {
      case 'noop': return { kind: 'ok', msg: st.msg };
      case 'createTable': return this.createTable(st);
      case 'createIndex': { const t = this.table(st.table); for (const c of st.cols) colIndex(t, c);
        this.indexes = this.indexes.filter(i => i.name.toLowerCase() !== st.name.toLowerCase());
        this.indexes.push({ name: st.name, table: t.name, cols: st.cols.map(c => t.cols[colIndex(t, c)].name), unique: st.unique, using: st.using });
        if (st.unique) t.uniques.push(st.cols.map(c => t.cols[colIndex(t, c)].k));
        return { kind: 'ok', msg: `Index ${st.name} created on ${t.name}(${st.cols.join(', ')})` }; }
      case 'createView': this.views.set(st.name.toLowerCase(), { name: st.name, q: st.q }); return { kind: 'ok', msg: `View ${st.name} created` };
      case 'drop': {
        const k = st.name.toLowerCase();
        if (st.what === 'TABLE') { if (!this.tables.has(k)) { if (st.ifExists) return { kind: 'ok', msg: 'Nothing to drop' }; this.table(st.name); }
          for (const t of this.tables.values()) if (t.name.toLowerCase() !== k && t.fks.some(f => f.table.toLowerCase() === k)) fail(`Cannot drop ${st.name}: ${t.name} has a foreign key to it`);
          this.tables.delete(k); this.indexes = this.indexes.filter(i => i.table.toLowerCase() !== k); return { kind: 'ok', msg: `Table ${st.name} dropped` }; }
        if (st.what === 'VIEW') { this.views.delete(k); return { kind: 'ok', msg: `View ${st.name} dropped` }; }
        this.indexes = this.indexes.filter(i => i.name.toLowerCase() !== k); return { kind: 'ok', msg: `Index ${st.name} dropped` };
      }
      case 'insert': return this.insert(st);
      case 'update': return this.update(st);
      case 'delete': return this.del(st);
      case 'explain': case 'query': {
        const trace = { steps: [] }; const ctx = { db: this, trace, ctes: new Map() };
        const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
        const plan = this.plan(st.q, ctx, true);
        const canon = this.plan(st.q, { db: this, ctes: new Map(), noCte: true }, false);
        let rel = null;
        if (st.type === 'query') rel = this.runPlan(plan, null, ctx);
        const ms = (typeof performance !== 'undefined' ? performance : Date).now() - t0;
        return { kind: 'rows', rel, plan, steps: trace.steps, ra: raOf(plan), raCanon: raOf(canon), explain: st.type === 'explain', ms, q: st.q };
      }
    }
    fail('Unsupported statement');
  }
  createTable(st) {
    const k = st.name.toLowerCase();
    if (this.tables.has(k)) { if (st.ifNot) return { kind: 'ok', msg: `Table ${st.name} already exists` }; fail(`Table ${st.name} already exists (DROP TABLE ${st.name} first)`); }
    const t = { name: st.name, cols: st.cols, pk: st.pk.map(c => c.toLowerCase()), uniques: st.uniques.map(u => u.map(c => c.toLowerCase())), fks: [], checks: st.checks, rows: [] };
    for (const c of t.pk) { const i = colIndex(t, c); t.cols[i].notNull = true; t.cols[i].pk = true; }
    for (const f of st.fks) { const rt = f.table.toLowerCase() === k ? t : this.table(f.table);
      const refCols = (f.refCols || rt.pk).map(c => c.toLowerCase()); if (!refCols.length) fail(`${f.table} has no primary key to reference`);
      t.fks.push({ cols: f.cols.map(c => c.toLowerCase()), table: rt.name, refCols, onDelete: f.onDelete }); }
    for (const c of [...t.pk, ...t.uniques.flat(), ...t.fks.flatMap(f => f.cols)]) colIndex(t, c);
    this.tables.set(k, t);
    return { kind: 'ok', msg: `Table ${st.name} created` };
  }
  coerce(t, i, v) { const ty = t.cols[i].type; if (v === null || v === undefined) return null;
    if (NUM_TYPES.test(ty) && isNum(v)) return Number(v); if (/^BOOL/.test(ty)) return truth(v); if (/CHAR|TEXT|STRING|CLOB/.test(ty) && typeof v !== 'string') return String(v); return v; }
  check(t, row, skip) {
    t.cols.forEach((c, i) => { if (c.notNull && (row[i] === null || row[i] === undefined)) fail(`${t.name}.${c.name} cannot be NULL`); });
    const keys = []; if (t.pk.length) keys.push(['primary key', t.pk]); for (const u of t.uniques) keys.push(['unique', u]);
    for (const [what, ks] of keys) { const ix = ks.map(c => colIndex(t, c)); if (ix.some(i => row[i] === null)) continue;
      const clash = t.rows.find(r => r !== skip && ix.every(i => compare(r[i], row[i]) === 0));
      if (clash) fail(`Duplicate ${what} in ${t.name}: (${ks.join(', ')}) = (${ix.map(i => lit(row[i])).join(', ')}) already exists`); }
    for (const f of t.fks) { const ix = f.cols.map(c => colIndex(t, c)); if (ix.some(i => row[i] === null)) continue;
      const rt = this.table(f.table); const rix = f.refCols.map(c => colIndex(rt, c));
      const rows = rt === t ? [...t.rows, row] : rt.rows;
      if (!rows.some(r => rix.every((j, n) => compare(r[j], row[ix[n]]) === 0))) fail(`Foreign key fails: ${t.name}(${f.cols.join(', ')}) = (${ix.map(i => lit(row[i])).join(', ')}) has no matching row in ${rt.name}(${f.refCols.join(', ')})`); }
    const env = { cols: t.cols.map(c => ({ t: t.name, n: c.name })), row, outer: null };
    for (const ch of t.checks) if (truth(evalExpr(ch, env, { db: this })) === false) fail(`CHECK (${exprStr(ch)}) fails for this ${t.name} row`);
  }
  insert(st) {
    const t = this.table(st.table);
    const ix = st.cols ? st.cols.map(c => colIndex(t, c)) : t.cols.map((_, i) => i);
    let rows;
    if (st.rows) rows = st.rows.map(r => { if (r.length !== ix.length) fail(`INSERT gives ${r.length} values for ${ix.length} columns`); return r.map(e => evalExpr(e, null, { db: this })); });
    else { const r = this.query(st.q, null, { db: this }); if (r.cols.length !== ix.length) fail(`INSERT ... SELECT returns ${r.cols.length} columns, ${ix.length} expected`); rows = r.rows; }
    for (const vals of rows) {
      const row = t.cols.map(c => c.def ? evalExpr(c.def, null, { db: this }) : null);
      ix.forEach((i, n) => row[i] = this.coerce(t, i, vals[n]));
      this.check(t, row); t.rows.push(row);
    }
    return { kind: 'ok', msg: `${rows.length} row${rows.length === 1 ? '' : 's'} inserted into ${t.name}`, changed: t.name };
  }
  update(st) {
    const t = this.table(st.table); const alias = st.alias || t.name; const cols = t.cols.map(c => ({ t: alias, n: c.name }));
    const ctx = { db: this }; let n = 0;
    const targets = t.rows.filter(r => !st.where || truth(evalExpr(st.where, { cols, row: r, outer: null }, ctx)) === true);
    for (const r of targets) {
      const env = { cols, row: r, outer: null }; const nr = r.slice();
      for (const s of st.sets) { const i = colIndex(t, s.col); nr[i] = this.coerce(t, i, evalExpr(s.e, env, ctx)); }
      this.check(t, nr, r);
      // rows elsewhere that point at a changed key
      this.refsTo(t).forEach(({ rt, f }) => { const rix = f.refCols.map(c => colIndex(t, c)); if (rix.every(i => compare(r[i], nr[i]) === 0)) return;
        const fix = f.cols.map(c => colIndex(rt, c)); if (rt.rows.some(x => fix.every((j, k) => compare(x[j], r[rix[k]]) === 0))) fail(`Cannot change ${t.name}(${f.refCols.join(', ')}): rows in ${rt.name} still reference it`); });
      r.splice(0, r.length, ...nr); n++;
    }
    return { kind: 'ok', msg: `${n} row${n === 1 ? '' : 's'} updated in ${t.name}`, changed: t.name };
  }
  refsTo(t) { const out = []; for (const rt of this.tables.values()) for (const f of rt.fks) if (f.table.toLowerCase() === t.name.toLowerCase()) out.push({ rt, f }); return out; }
  del(st) {
    const t = this.table(st.table); const alias = st.alias || t.name; const cols = t.cols.map(c => ({ t: alias, n: c.name })); const ctx = { db: this };
    const gone = t.rows.filter(r => !st.where || truth(evalExpr(st.where, { cols, row: r, outer: null }, ctx)) === true);
    const notes = []; this.removeRows(t, gone, notes);
    return { kind: 'ok', msg: `${gone.length} row${gone.length === 1 ? '' : 's'} deleted from ${t.name}` + (notes.length ? '; ' + notes.join('; ') : ''), changed: t.name };
  }
  removeRows(t, gone, notes) {
    if (!gone.length) return; const set = new Set(gone);
    for (const { rt, f } of this.refsTo(t)) {
      const rix = f.refCols.map(c => colIndex(t, c)), fix = f.cols.map(c => colIndex(rt, c));
      const hits = rt.rows.filter(x => !(rt === t && set.has(x)) && gone.some(g => fix.every((j, k) => compare(x[j], g[rix[k]]) === 0)));
      if (!hits.length) continue;
      if (f.onDelete === 'cascade') { notes.push(`ON DELETE CASCADE removed ${hits.length} from ${rt.name}`); this.removeRows(rt, hits, notes); }
      else if (f.onDelete === 'set null') { hits.forEach(x => fix.forEach(j => x[j] = null)); notes.push(`ON DELETE SET NULL cleared ${hits.length} in ${rt.name}`); }
      else fail(`Cannot delete from ${t.name}: ${hits.length} row${hits.length > 1 ? 's' : ''} in ${rt.name} still reference ${hits.length > 1 ? 'them' : 'it'} (add ON DELETE CASCADE to the foreign key, or delete those first)`);
    }
    t.rows = t.rows.filter(r => !set.has(r));
  }

  /* ---------- queries ---------- */
  // run a query without recording steps (subqueries, INSERT ... SELECT, views)
  query(q, outer, ctx) {
    const sub = { db: this, ctes: ctx?.ctes || new Map(), outerCtx: ctx };
    // a correlated subquery runs once per outer row: plan it once
    this.planCache = this.planCache || new WeakMap(); let c = this.planCache.get(q);
    if (!c || c.ctes !== sub.ctes) { c = { ctes: sub.ctes, plan: this.plan(q, sub, true) }; this.planCache.set(q, c); }
    return this.runPlan(c.plan, outer, sub);
  }
  // turn a parsed query into a tree of operators. push: move WHERE conditions down to the tables / joins they need
  plan(q, ctx, push) {
    if (q.withs) {
      ctx = { ...ctx, ctes: new Map(ctx.ctes) };
      for (const w of q.withs) ctx.ctes.set(w.name.toLowerCase(), { name: w.name, cols: w.cols, q: w.q, recursive: q.recursive, rel: null });
      const node = this.plan({ ...q, withs: null }, ctx, push); node.ctes = q.withs.map(w => w.name); return node;
    }
    if (q.wrap) { let node = this.plan(q.wrap, ctx, push); return this.finish(node, q, ctx); }
    if (q.type === 'setop') {
      const node = { op: 'setop', kind: q.op, all: q.all, kids: [this.plan(q.left, ctx, push), this.plan(q.right, ctx, push)] };
      return this.finish(node, q, ctx);
    }
    let node = q.from ? this.fromNode(q.from, ctx) : { op: 'one' };
    let rest = conjuncts(q.where);
    if (push && rest.length) rest = this.pushDown(node, rest);
    if (rest.length) node = { op: 'filter', cond: andAll(rest), kids: [node] };
    const aggs = []; q.items.forEach(it => it.e && collectAggs(it.e, aggs)); collectAggs(q.having, aggs); (q.orderBy || []).forEach(o => collectAggs(o.e, aggs));
    if (q.groupBy || aggs.length) {
      node = { op: 'group', by: q.groupBy || [], aggs, kids: [node] };
      if (q.having) node = { op: 'having', cond: q.having, kids: [node] };
    } else if (q.having) fail('HAVING needs GROUP BY or an aggregate');
    node = { op: 'project', items: q.items, kids: [node] };
    if (q.distinct) node = { op: 'distinct', kids: [node] };
    return this.finish(node, q, ctx);
  }
  finish(node, q, ctx) {
    if (q.orderBy) node = { op: 'sort', keys: q.orderBy, kids: [node] };
    if (q.limit != null || q.offset != null) node = { op: 'limit', n: q.limit ? evalExpr(q.limit, null, { db: this }) : null, off: q.offset ? evalExpr(q.offset, null, { db: this }) : 0, kids: [node] };
    return node;
  }
  fromNode(f, ctx) {
    if (f.kind === 'table') {
      const k = f.name.toLowerCase();
      if (ctx.ctes && ctx.ctes.has(k)) return { op: 'scan', src: 'cte', name: ctx.ctes.get(k).name, alias: f.alias, cte: ctx.ctes.get(k), filter: null };
      if (this.views.has(k)) { const v = this.views.get(k); return { op: 'subquery', alias: f.alias, view: v.name, kids: [this.plan(v.q, { db: this, ctes: new Map() }, true)] }; }
      const t = this.table(f.name); return { op: 'scan', src: 'table', name: t.name, alias: f.alias, filter: null, cols: t.cols.map(c => c.name) };
    }
    if (f.kind === 'sub') return { op: 'subquery', alias: f.alias, colNames: f.cols, kids: [this.plan(f.q, ctx, true)] };
    const l = this.fromNode(f.left, ctx), r = this.fromNode(f.right, ctx);
    const j = { op: 'join', jtype: f.jtype, cond: f.on || null, using: f.using || null, natural: !!f.natural, comma: !!f.comma, kids: [l, r] };
    if (f.natural || f.using) {
      const ln = this.colNames(l), rn = this.colNames(r);
      const names = f.using ? f.using : (ln && rn ? ln.filter(n => rn.some(m => m.toLowerCase() === n.toLowerCase())) : null);
      if (!names) fail('NATURAL JOIN needs to know the columns of both sides');
      j.using = names; j.cond = andAll(names.map(n => ({ k: 'bin', op: '=', l: { k: 'col', t: aliasFor(l, n, this), n }, r: { k: 'col', t: aliasFor(r, n, this), n } })));
      if (!names.length) j.jtype = j.jtype === 'inner' ? 'cross' : j.jtype;
    }
    return j;
  }
  // the column names a plan node produces, when they can be known before running it
  colNames(node) {
    if (node.op === 'scan') { if (node.src === 'table') return node.cols; if (node.cte) return node.cte.cols || (node.cte.q.items ? itemNames(node.cte.q, this) : null); return null; }
    if (node.op === 'subquery') return node.colNames || outNames(node.kids[0], this);
    if (node.op === 'join') { const a = this.colNames(node.kids[0]), b = this.colNames(node.kids[1]); return a && b ? [...a, ...b.filter(n => !(node.using || []).some(u => u.toLowerCase() === n.toLowerCase()))] : null; }
    return null;
  }
  aliases(node) { if (node.op === 'scan' || node.op === 'subquery') return [node.alias]; if (node.op === 'join') return [...this.aliases(node.kids[0]), ...this.aliases(node.kids[1])]; return []; }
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
        if ([...refs].every(a => la.has(a))) n = l; else if ([...refs].every(a => ra.has(a))) n = r;
        else { n.cond = n.cond ? { k: 'bin', op: 'AND', l: n.cond, r: c } : c; if (n.jtype === 'cross') { n.jtype = 'inner'; n.fromWhere = true; } n.pushed = (n.pushed || 0) + 1; break; }
      }
    }
    return rest;
  }

  // run a plan; with ctx.trace every operator's output is recorded as a step
  runPlan(node, outer, ctx) {
    const kids = (node.op === 'subquery' || node.op === 'scan') ? [] : (node.kids || []).map(k => this.runPlan(k, outer, ctx));
    const t0 = Date.now();
    const out = this.runOp(node, kids, outer, ctx);
    if (ctx.trace) { node.rows = out.rows.length; node.ms = Date.now() - t0; ctx.trace.steps.push({ node, out, ins: kids }); }
    return out;
  }
  runOp(node, kids, outer, ctx) {
    const env = (cols, row) => ({ cols, row, outer });
    switch (node.op) {
      case 'one': return { cols: [], rows: [[]] };
      case 'scan': {
        let base;
        if (node.src === 'cte') base = this.cteRel(node.cte, ctx);
        else base = { cols: this.table(node.name).cols.map(c => ({ n: c.name })), rows: this.table(node.name).rows };
        const cols = base.cols.map(c => ({ t: node.alias, n: c.n }));
        node.read = base.rows.length;
        let rows = base.rows;
        if (node.filter) rows = rows.filter(r => truth(evalExpr(node.filter, env(cols, r), ctx)) === true);
        return { cols, rows };
      }
      case 'subquery': {
        const sctx = { ...ctx, trace: ctx.trace };
        const r = this.runPlan(node.kids[0], null, sctx);
        if (node.colNames && node.colNames.length !== r.cols.length) fail(`${node.alias}(${node.colNames.join(', ')}) names ${node.colNames.length} columns but the subquery returns ${r.cols.length}`);
        return { cols: r.cols.map((c, i) => ({ t: node.alias, n: node.colNames ? node.colNames[i] : c.n })), rows: r.rows };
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
        const [I] = kids; const groups = new Map();
        for (const r of I.rows) { const e = env(I.cols, r); const kv = node.by.map(b => evalExpr(b, e, ctx)); const k = keyOf(kv);
          if (!groups.has(k)) groups.set(k, { key: kv, rows: [] }); groups.get(k).rows.push(r); }
        if (!node.by.length && !groups.size) groups.set('[]', { key: [], rows: [] });
        const gs = [...groups.values()];
        // which columns of the input the GROUP BY names, so SELECT can use them
        const gcolIdx = node.by.map(b => { if (b.k !== 'col') return -1; const f = findCol({ cols: I.cols, row: [], outer: null }, b.t, b.n); return f ? f.i : -1; });
        for (const g of gs) {
          const grp = { rows: g.rows, cols: I.cols, aggs: null, gcols: new Map(), gexprs: new Map() };
          node.by.forEach((b, n) => { if (gcolIdx[n] >= 0) grp.gcols.set(gcolIdx[n], g.key[n]); else grp.gexprs.set(exprStr(b), g.key[n]); });
          const genv = { cols: I.cols, row: g.rows[0] || I.cols.map(() => null), outer, grp };
          grp.aggs = new Map(); for (const a of node.aggs) grp.aggs.set(a, aggregate(a, g.rows, I.cols, genv, ctx));
          g.env = genv;
        }
        const aggNames = []; const shown = node.aggs.filter(a => { const s = exprStr(a); if (aggNames.includes(s)) return false; aggNames.push(s); return true; });
        return { cols: [...node.by.map(b => ({ n: exprStr(b) })), ...shown.map(a => ({ n: exprStr(a) }))], rows: gs.map(g => [...g.key, ...shown.map(a => g.env.grp.aggs.get(a))]),
          groups: gs.map(g => g.env), groupRows: gs.map(g => g.rows.length), inCols: I.cols };
      }
      case 'having': { const [I] = kids; const keep = I.groups.map(g => truth(evalExpr(node.cond, g, ctx)) === true);
        return { ...I, rows: I.rows.filter((_, i) => keep[i]), groups: I.groups.filter((_, i) => keep[i]), groupRows: I.groupRows.filter((_, i) => keep[i]) }; }
      case 'project': {
        const [I] = kids; const envs = I.groups || I.rows.map(r => env(I.cols, r));
        const inCols = I.groups ? I.inCols : I.cols;
        const cols = [], getters = [];
        for (const it of node.items) {
          if (it.star) {
            if (I.groups) fail('SELECT * cannot be used with GROUP BY: list the grouped columns');
            const hit = inCols.map((c, i) => [c, i]).filter(([c]) => !c.hidden && (!it.table || (c.t && c.t.toLowerCase() === it.table.toLowerCase())));
            if (it.table && !hit.length) fail(`Unknown table ${it.table} in ${it.table}.*`);
            for (const [c, i] of hit) { cols.push({ n: c.n, t: c.t }); getters.push(e => e.row[i]); }
            continue;
          }
          cols.push({ n: it.alias || (it.e.k === 'col' ? it.e.n : exprStr(it.e)) }); getters.push(e => evalExpr(it.e, e, ctx));
        }
        return { cols, rows: envs.map(e => getters.map(g => g(e))), src: envs };
      }
      case 'distinct': { const [I] = kids; const seen = new Set(); const rows = [], src = [];
        I.rows.forEach((r, i) => { const k = keyOf(r); if (seen.has(k)) return; seen.add(k); rows.push(r); src.push(I.src?.[i]); }); return { cols: I.cols, rows, src }; }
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
        idx.sort((a, b) => { for (let j = 0; j < node.keys.length; j++) { const { desc, nulls } = node.keys[j]; const x = a.k[j], y = b.k[j];
          const xn = x === null || x === undefined, yn = y === null || y === undefined;
          if (xn || yn) { if (xn && yn) continue; const nf = nulls ? nulls === 'FIRST' : desc; return (xn ? -1 : 1) * (nf ? 1 : -1); }
          const c = compare(x, y); if (c) return desc ? -c : c; } return a.n - b.n; });
        return { cols: I.cols, rows: idx.map(o => I.rows[o.n]), src: I.src && idx.map(o => I.src[o.n]) };
      }
      case 'limit': { const [I] = kids; const off = Number(node.off) || 0; const end = node.n == null ? undefined : off + Number(node.n); return { cols: I.cols, rows: I.rows.slice(off, end) }; }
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
  // a WITH query, materialized once; WITH RECURSIVE repeats the recursive part until nothing new comes out
  cteRel(cte, ctx) {
    if (cte.rel) return cte.rel;
    const run = (q, extra) => { const c = { db: this, ctes: new Map(ctx.ctes) }; if (extra) c.ctes.set(cte.name.toLowerCase(), { ...cte, rel: extra }); return this.query(q, null, c); };
    const named = rel => ({ cols: rel.cols.map((c, i) => ({ n: cte.cols ? cte.cols[i] : c.n })), rows: rel.rows });
    const q = cte.q;
    const selfRef = JSON.stringify(q).toLowerCase().includes(`"name":"${cte.name.toLowerCase()}"`);
    if (cte.recursive && q.type === 'setop' && q.op === 'UNION' && selfRef) {
      let all = named(run(q.left)); let work = all; const seen = new Set(all.rows.map(keyOf));
      for (let it = 0; it < 1000 && work.rows.length; it++) {
        const next = named(run(q.right, work)); const fresh = q.all ? next.rows : next.rows.filter(r => { const k = keyOf(r); if (seen.has(k)) return false; seen.add(k); return true; });
        if (!fresh.length) break; all = { cols: all.cols, rows: [...all.rows, ...fresh] }; work = { cols: all.cols, rows: fresh };
        if (all.rows.length > 100000) fail(`WITH RECURSIVE ${cte.name} grew past 100000 rows: is the stop condition right?`);
      }
      cte.rel = all; return all;
    }
    cte.rel = named(run(q)); return cte.rel;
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
    case 'scan': return `Scan ${n.name}${n.alias && n.alias.toLowerCase() !== n.name.toLowerCase() ? ' AS ' + n.alias : ''}${n.filter ? ' WHERE ' + exprStr(n.filter) : ''}`;
    case 'subquery': return n.view ? `View ${n.view}${n.alias !== n.view ? ' AS ' + n.alias : ''}` : `Subquery AS ${n.alias}`;
    case 'join': return `${{ inner: 'Inner join', left: 'Left outer join', right: 'Right outer join', full: 'Full outer join', cross: 'Cross join (every pair)' }[n.jtype]}${n.cond ? ' ON ' + exprStr(n.cond) : ''}`;
    case 'filter': return 'Filter WHERE ' + exprStr(n.cond);
    case 'group': return n.by.length ? `Group by ${n.by.map(exprStr).join(', ')}${n.aggs.length ? ', compute ' + [...new Set(n.aggs.map(exprStr))].join(', ') : ''}` : `Aggregate the whole input: ${[...new Set(n.aggs.map(exprStr))].join(', ')}`;
    case 'having': return 'Keep groups HAVING ' + exprStr(n.cond);
    case 'project': return 'Project ' + n.items.map(i => i.star ? (i.table ? i.table + '.*' : '*') : exprStr(i.e) + (i.alias ? ' AS ' + i.alias : '')).join(', ');
    case 'distinct': return 'Remove duplicates (DISTINCT)';
    case 'sort': return 'Sort by ' + n.keys.map(k => exprStr(k.e) + (k.desc ? ' DESC' : '')).join(', ');
    case 'limit': return `Limit ${n.n ?? 'all'}${n.off ? ' offset ' + n.off : ''}`;
    case 'setop': return n.kind + (n.all ? ' ALL' : '');
  }
  return n.op;
}
export function raOf(n) {
  const k = n.kids || [];
  switch (n.op) {
    case 'one': return '{()}';
    case 'scan': { let s = n.name; if (n.alias && n.alias.toLowerCase() !== n.name.toLowerCase()) s = `ρ[${n.alias}](${s})`; return n.filter ? `σ[${raExpr(n.filter)}](${s})` : s; }
    case 'subquery': return `ρ[${n.alias}](${raOf(k[0])})`;
    case 'join': { const sym = { inner: n.cond ? '⋈' : '×', left: '⟕', right: '⟖', full: '⟗', cross: '×' }[n.jtype];
      const cond = n.natural ? '' : n.cond && n.jtype !== 'cross' ? `[${raExpr(n.cond)}]` : ''; return `(${raOf(k[0])} ${sym}${cond} ${raOf(k[1])})`; }
    case 'filter': case 'having': return `σ[${raExpr(n.cond)}](${raOf(k[0])})`;
    case 'group': return `γ[${[...n.by.map(exprStr), ...[...new Set(n.aggs.map(exprStr))]].join(', ')}](${raOf(k[0])})`;
    case 'project': return `π[${n.items.map(i => i.star ? (i.table ? i.table + '.*' : '*') : exprStr(i.e) + (i.alias ? '→' + i.alias : '')).join(', ')}](${raOf(k[0])})`;
    case 'distinct': return `δ(${raOf(k[0])})`;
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
