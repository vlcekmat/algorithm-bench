// Syntax highlighting, shared by the app (index.html) and the guide. No dependencies, works offline.
// HL.tokens(text, lang) -> [[cls, text], ...]   cls: k keyword, t type, s string, c comment, n number, l literal,
//                                               f function (a name followed by "("), a annotation / decorator / preprocessor, o operator, '' plain
// HL.lines(text | lines, lang) -> one token list per line (strings and comments spanning lines are split, their class kept)
// HL.html(text, lang) -> escaped HTML with <span class="hl-X"> around tokens (newlines kept)
// HL.langOf(fileName) -> 'java' | 'kotlin' | 'python' | 'cpp' | 'js' | 'pseudo' | ''
// GraphQL: 'graphql' (.graphql, .gql, .graphqls), and inside gql`…` / graphql`…` / /* GraphQL */ `…` strings of JavaScript and TypeScript.
//   Its own classes: g a field that opens a selection { … }, p a leaf field or an argument name; $variables and @directives are a.
// HL.gqlOps(text, lang) -> the operations, fragments and type definitions of a GraphQL text (or of the gql strings of a JS file), for an outline
// Database languages (the Database workspace): 'sql', 'cypher', 'mongo', 'xquery', 'xml', 'fd' (dependencies), 'stats' (cost statistics)
(function(){
  const set = s => new Set(s.split(/\s+/).filter(Boolean));
  const C_LIKE = { line: '//', block: ['/*', '*/'] };
  const L = {
    java: { ...C_LIKE, at: true,
      k: set(`abstract assert break case catch class continue default do else enum extends final finally for if implements import
        instanceof interface native new package private protected public return static strictfp super switch synchronized throw throws
        transient try var volatile while yield record sealed permits non-sealed`),
      t: set('boolean byte char double float int long short void String Object Integer Long Double Boolean'),
      l: set('true false null this') },
    kotlin: { ...C_LIKE, at: true, triple: ['"""'],
      k: set(`as break by catch class companion const constructor continue data do else enum external final finally for fun get if import
        in infix init inline inner interface internal is lateinit object open operator out override package private protected public
        reified return sealed set suspend tailrec throw try typealias val var vararg when where while abstract annotation`),
      t: set('Int Long Short Byte Double Float Boolean Char String Unit Any Nothing List Map Set'),
      l: set('true false null this it super') },
    python: { line: '#', deco: true, triple: ['"""', "'''"], prefix: /^[rRbBfFuU]{1,2}(?=['"])/,
      k: set(`and as assert async await break class continue def del elif else except finally for from global if import in is lambda
        nonlocal not or pass raise return try while with yield match case`),
      t: set('int float str bool bytes list dict set tuple object'),
      l: set('True False None self cls') },
    cpp: { ...C_LIKE, pre: true,
      k: set(`alignas alignof and asm auto break case catch class const consteval constexpr constinit const_cast continue co_await
        co_return co_yield decltype default delete do dynamic_cast else enum explicit export extern for friend goto if inline mutable
        namespace new noexcept not operator or override final private protected public register reinterpret_cast requires return
        sizeof static static_assert static_cast struct switch template thread_local throw try typedef typeid typename union using
        virtual volatile while`),
      t: set('bool char char8_t char16_t char32_t double float int long short signed unsigned void wchar_t size_t std string vector'),
      l: set('true false nullptr NULL this') },
    js: { ...C_LIKE, tmpl: true, at: true,
      k: set(`as async await break case catch class const continue debugger default delete do else export extends finally for from
        function get if import in instanceof interface let new of return set static switch throw try type typeof var void while with
        yield enum implements private protected public readonly keyof declare`),
      t: set('number string boolean any unknown never object bigint symbol'),
      l: set('true false null undefined this NaN Infinity') },
    pseudo: { line: '//', ops: /^(?:←|≠|≤|≥|⌊|⌋|⌈|⌉|∞|→)/,
      k: set(`procedure function end if then else elif while do for each in to downto repeat until return not and or declare fail with
        exit loop go next iteration try on error always depending break continue swap stop of let`),
      t: set(''), l: set('true false null nil none') },
    // keywords of the database languages are written in lower case here; ci: matched in any case
    sql: { line: '--', block: ['/*', '*/'], ci: true,
      k: set(`select from where and or not in is as join inner left right full outer cross natural on using group by having order asc desc
        limit offset fetch first rows only distinct all any some union intersect except exists between like escape case when then else end
        insert into values update set delete create table primary key foreign references unique check default constraint index view drop
        alter add column with recursive cascade restrict no action explain if replace`),
      t: set('int integer smallint bigint varchar char character text real float double precision decimal numeric date time timestamp boolean bool serial'),
      l: set('null true false unknown') },
    cypher: { line: '//', block: ['/*', '*/'], ci: true, colonType: true,
      k: set(`match optional where return with unwind as create merge set remove delete detach order by skip limit asc desc ascending
        descending distinct and or xor not in is starts ends contains case when then else end call yield union all on index for`),
      t: set(''), l: set('null true false') },
    xquery: { block: ['(:', ':)'], at: true, dollar: 'a', tags: true, id: /^[A-Za-z_][\w.-]*/,
      k: set(`for let where return order by group stable ascending descending empty greatest least some every satisfies in at if then else
        declare function variable namespace as instance of treat castable cast to div idiv mod eq ne lt le gt ge and or union intersect except`),
      t: set(`child descendant parent ancestor following-sibling preceding-sibling following preceding self descendant-or-self ancestor-or-self`),
      l: set('true false') },
    fd: { line: ['--', '#', '//'], ci: true, ops: /^(?:->|→|⟶|⁺|∅)/,
      k: set('check closure decompose'), t: set(''), l: set('') },
    stats: { line: ['--', '#', '//'], ci: true,
      k: set('block memory count seek transfer buffer table'),
      t: set('rows width blocks distinct min max key index btree hash clustered height time transfers'), l: set('') },
  };
  // the mongo shell is JavaScript with $operators and db
  L.mongo = { ...L.js, dollar: 'a', l: new Set([...L.js.l, 'db', 'ISODate', 'ObjectId']) };
  const EXT = { java: 'java', kt: 'kotlin', kts: 'kotlin', py: 'python', pyi: 'python', c: 'cpp', cc: 'cpp', cpp: 'cpp', cxx: 'cpp',
    h: 'cpp', hh: 'cpp', hpp: 'cpp', hxx: 'cpp', ipp: 'cpp', js: 'js', mjs: 'js', ts: 'js', tsx: 'js', jsx: 'js', graphql: 'graphql', gql: 'graphql', graphqls: 'graphql' };
  const langOf = f => { const m = /\.(\w+)$/.exec(String(f || '')); return m ? EXT[m[1].toLowerCase()] || '' : ''; };
  const NUM = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z]*/;
  const ID = /^[A-Za-z_$À-ɏ][\w$À-ɏ]*/;

  // XML: tags and attribute names in keyword / type colours, values as strings, comments, <?…?> and CDATA
  function xmlTokens(text) {
    const out = []; let i = 0, plain = ''; const n = text.length;
    const push = (c, t) => { if (plain) { out.push(['', plain]); plain = ''; } out.push([c, t]); };
    while (i < n) {
      if (text.startsWith('<!--', i)) { let e = text.indexOf('-->', i + 4); e = e < 0 ? n : e + 3; push('c', text.slice(i, e)); i = e; continue; }
      if (text.startsWith('<![CDATA[', i)) { let e = text.indexOf(']]>', i); e = e < 0 ? n : e + 3; push('s', text.slice(i, e)); i = e; continue; }
      if (text.startsWith('<?', i) || text.startsWith('<!', i)) { let e = text.indexOf('>', i); e = e < 0 ? n : e + 1; push('a', text.slice(i, e)); i = e; continue; }
      const m = /^<\/?[\w.:-]+/.exec(text.slice(i, i + 200));
      if (m) { push('k', m[0]); i += m[0].length;
        while (i < n && text[i] !== '>' && text[i] !== '<') {   // attributes up to the end of the tag
          const a = /^[\w.:-]+/.exec(text.slice(i, i + 200)); if (a) { push('t', a[0]); i += a[0].length; continue; }
          if (text[i] === '"' || text[i] === "'") { const q = text[i]; let e = text.indexOf(q, i + 1); e = e < 0 ? n : e + 1; push('s', text.slice(i, e)); i = e; continue; }
          if (text[i] === '/') { push('k', '/'); i++; continue; }
          plain += text[i++]; }
        if (text[i] === '>') { push('k', '>'); i++; } continue; }
      if (text[i] === '&') { const e = /^&[#\w]+;/.exec(text.slice(i, i + 12)); if (e) { push('n', e[0]); i += e[0].length; continue; } }
      plain += text[i++];
    }
    if (plain) out.push(['', plain]); return out;
  }
  // ---- GraphQL ----
  const GQL_K = set('query mutation subscription fragment on type input enum interface union scalar schema extend implements directive repeatable');
  const GQL_L = set('true false null');
  // a template string's ${…} parts: their [start, end) offsets in text, from start (just after the opening `) to the closing ` (its offset is .end)
  function tmplParts(text, start) { const parts = []; let i = start, n = text.length;
    while (i < n && text[i] !== '`') { if (text[i] === '\\') { i += 2; continue; }
      if (text[i] === '$' && text[i + 1] === '{') { let d = 1, j = i + 2; while (j < n && d) { if (text[j] === '{') d++; else if (text[j] === '}') d--; j++; } parts.push([i, j]); i = j; continue; }
      i++; }
    parts.end = Math.min(i, n); return parts; }
  function gqlTokens(text) {
    // parens: 'def' (an operation's variables, a type field's arguments) or 'arg' (a field's arguments); braces: 'def' (a type's fields) or 'sel'
    const out = []; let i = 0, plain = '', lastC = '', defHead = false; const n = text.length, parens = [], braces = [];
    const push = (c, t) => { if (plain) { out.push(['', plain]); plain = ''; } out.push([c, t]); };
    // what the last keyword was: after "on", "type", "fragment X on" a name is a type; inside a type definition, field types follow ":"
    let prevK = '', prevSig = '';
    while (i < n) {
      const ch = text[i];
      if (ch === '#') { let e = text.indexOf('\n', i); if (e < 0) e = n; push('c', text.slice(i, e)); i = e; continue; }
      if (text.startsWith('${', i)) { let d = 1, j = i + 2; while (j < n && d) { if (text[j] === '{') d++; else if (text[j] === '}') d--; j++; } push('a', text.slice(i, j)); i = j; continue; }   // a JS interpolation
      if (text.startsWith('"""', i)) { let e = text.indexOf('"""', i + 3); e = e < 0 ? n : e + 3; push('s', text.slice(i, e)); i = e; continue; }
      if (ch === '"') { let j = i + 1; while (j < n && text[j] !== '"' && text[j] !== '\n') { if (text[j] === '\\') j++; j++; } j = Math.min(n, j + (text[j] === '"' ? 1 : 0)); push('s', text.slice(i, j)); i = j; continue; }
      if ((ch === '$' || ch === '@') && /[A-Za-z_]/.test(text[i + 1] || '')) { const m = /^[$@][A-Za-z_]\w*/.exec(text.slice(i)); push('a', m[0]); i += m[0].length; prevSig = m[0]; continue; }
      if (/[-\d]/.test(ch) && !/\w/.test(text[i - 1] || '')) { const m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i)); if (m) { push('n', m[0]); i += m[0].length; prevSig = m[0]; continue; } }
      const m = /^[A-Za-z_]\w*/.exec(text.slice(i));
      if (m) { const w = m[0], after = text.slice(i + w.length, i + w.length + 400);
        let c;
        if (GQL_K.has(w) && !/^\s*[:(]/.test(after) && !(w === 'on' && prevSig === '...' && false)) c = 'k';
        else if (GQL_L.has(w)) c = 'l';
        else if (parens.at(-1) === 'arg' && (prevSig === ':' || prevSig === '[')) c = /^[A-Z][A-Z0-9_]*$/.test(w) ? 'l' : '';   // an enum value: status: ACTIVE
        else if (braces.at(-1) === 'def' && !parens.length && prevSig !== ':' && prevSig !== '[') c = /^[A-Z][A-Z0-9_]+$/.test(w) && !/^\s*[:(]/.test(after) ? 'l' : 'p';   // a field of a type definition
        else if (prevSig === ':' || prevSig === '[' || /^(on|type|input|enum|interface|union|scalar|implements|fragment_on|extend)$/.test(prevK) || prevSig === '|' || prevSig === '&') c = /^[A-Z]/.test(w) || prevK ? 't' : 'p';
        else if (parens.length) c = /^\s*:/.test(after) ? 'p' : /^[A-Z][A-Z0-9_]*$/.test(w) ? 'l' : '';
        else if (/^\s*(\([^)]*\)\s*)?(@\w+(\([^)]*\))?\s*)*\{/.test(after)) c = prevK === 'query' || prevK === 'mutation' || prevK === 'subscription' || prevK === 'fragment' ? 'f' : 'g';
        else if (/^\s*\(/.test(after) && (prevK === 'query' || prevK === 'mutation' || prevK === 'subscription')) c = 'f';
        else c = /^[A-Z]/.test(w) && prevK === 'fragment' ? 'f' : 'p';
        if (prevK === 'fragment' && c !== 'k') { c = 'f'; prevK = 'fragment_name'; }
        else if (prevK === 'fragment_name' && w === 'on') { c = 'k'; prevK = 'on'; }
        else if (c === 'k') prevK = w; else prevK = '';
        if (c === 'k' && /^(type|input|interface|enum|extend|schema)$/.test(w)) defHead = true; else if (c === 'k' && /^(query|mutation|subscription|fragment)$/.test(w)) defHead = false;
        if (prevSig === '...' && c !== 'k') c = 'f';   // a fragment spread
        push(c, w); lastC = c; i += w.length; prevSig = w; continue; }
      if (ch === '(') parens.push(lastC === 'f' || braces.at(-1) === 'def' ? 'def' : 'arg'); else if (ch === ')') parens.pop();
      else if (ch === '{') { braces.push(defHead ? 'def' : 'sel'); defHead = false; } else if (ch === '}') braces.pop();
      if (text.startsWith('...', i)) { push('o', '...'); i += 3; prevSig = '...'; continue; }
      if (!/\s/.test(ch)) { prevSig = ch; if (ch === '{' || ch === '}') prevK = ''; }
      plain += ch; i++;
    }
    if (plain) out.push(['', plain]); return out;
  }
  // a template string that holds GraphQL: tagged gql / graphql, or after a /* GraphQL */ comment
  const GQL_TAG = /(?:\b(?:gql|graphql)\s*\(?|\/\*\s*GraphQL\s*\*\/)\s*$/;
  // the operations, fragments and definitions of a GraphQL text: [{ kind, name, line, vars: [{ name, type }], on, fields: [{ name, alias, args, line, spread, on, children }] }]
  // in JavaScript also const: the name the gql string is kept under (const GET_ME = gql`…`, or GET_ME: gql`…` in an object)
  function gqlOps(text, lang) {
    text = String(text ?? ''); const tmpls = [];
    if (lang !== 'graphql') {   // JavaScript: only the gql strings count, the rest is blanked out (lines kept)
      const keep = new Array(text.length).fill(false); const re = /(?:\b(?:gql|graphql)\s*\(?\s*|\/\*\s*GraphQL\s*\*\/\s*)`/g; let m, any = false;
      const lineAt = k => { let l = 1; for (let j = 0; j < k; j++) if (text[j] === '\n') l++; return l; };
      while ((m = re.exec(text))) { const st = m.index + m[0].length, P = tmplParts(text, st); for (let k = st; k < P.end; k++) keep[k] = true; for (const [a, b] of P) for (let k = a; k < b; k++) keep[k] = false; re.lastIndex = P.end + 1; any = true;
        const before = text.slice(Math.max(0, m.index - 200), m.index), c = /(?:\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=|([A-Za-z_$][\w$]*)\s*:)\s*$/.exec(before);
        tmpls.push({ a: lineAt(st), b: lineAt(P.end), name: c ? c[1] || c[2] : null }); }
      if (!any) return [];
      text = Array.from(text, (c, k) => keep[k] || c === '\n' ? c : ' ').join(''); }
    const T = []; { let i = 0, line = 1; const n = text.length;
      while (i < n) { const ch = text[i];
        if (ch === '\n') { line++; i++; continue; } if (/\s/.test(ch)) { i++; continue; }
        if (ch === '#') { while (i < n && text[i] !== '\n') i++; continue; }
        if (text.startsWith('"""', i)) { let e = text.indexOf('"""', i + 3); e = e < 0 ? n : e + 3; line += (text.slice(i, e).match(/\n/g) || []).length; i = e; continue; }
        if (ch === '"') { let j = i + 1; while (j < n && text[j] !== '"' && text[j] !== '\n') { if (text[j] === '\\') j++; j++; } T.push({ v: text.slice(i, j + 1), s: true, line }); i = j + 1; continue; }
        if (text.startsWith('...', i)) { T.push({ v: '...', line }); i += 3; continue; }
        const w = /^[$@]?[A-Za-z_]\w*|^-?\d[\w.]*/.exec(text.slice(i, i + 200)); if (w) { T.push({ v: w[0], name: /^[A-Za-z_]/.test(w[0]), line }); i += w[0].length; continue; }
        T.push({ v: ch, line }); i++; } }
    let p = 0; const peek = () => T[p] || { v: '' }, next = () => T[p++] || { v: '' };
    const balanced = (o, c) => { let d = 0, s = ''; do { const t = next(); if (!t.v) break; if (t.v === o) d++; else if (t.v === c) d--; s += (t.name && /[\w"]$/.test(s) ? ' ' : '') + t.v + (t.v === ':' || t.v === ',' ? ' ' : ''); } while (d > 0); return s; };
    const directives = () => { while (peek().v[0] === '@') { next(); if (peek().v === '(') balanced('(', ')'); } };
    function selection() { const out = []; if (peek().v !== '{') return out; next();
      while (p < T.length && peek().v !== '}') { const t = peek();
        if (t.v === '...') { next(); if (peek().v === 'on' || peek().v === '{' || peek().v[0] === '@') { let on = null; if (peek().v === 'on') { next(); on = next().v; } directives(); out.push({ name: on ? '… on ' + on : '…', line: t.line, on, inline: true, children: selection() }); }
          else { const nm = next().v; directives(); out.push({ name: nm, line: t.line, spread: true, children: [] }); } continue; }
        if (!t.name) { next(); continue; }
        next(); let alias = null, name = t.v;
        if (peek().v === ':') { next(); alias = name; name = next().v; }
        const args = peek().v === '(' ? balanced('(', ')') : ''; directives();
        out.push({ name, alias, args, line: t.line, children: selection() }); }
      next(); return out; }
    const ops = [];
    while (p < T.length) { const t = peek();
      if (t.v === '{') { ops.push({ kind: 'query', name: '', line: t.line, vars: [], fields: selection() }); continue; }
      if (/^(query|mutation|subscription)$/.test(t.v)) { next(); const op = { kind: t.v, name: peek().name ? next().v : '', line: t.line, vars: [], fields: [] };
        if (peek().v === '(') { next(); while (p < T.length && peek().v !== ')') { const v = next(); if (v.v[0] !== '$') continue; if (peek().v === ':') next(); let ty = ''; while (p < T.length && !/^[$)=@,]/.test(peek().v)) ty += next().v; if (peek().v === '=') { next(); ty += ' = ' + (peek().v === '[' ? balanced('[', ']') : peek().v === '{' ? balanced('{', '}') : next().v); } op.vars.push({ name: v.v, type: ty }); } next(); }
        directives(); op.fields = selection(); ops.push(op); continue; }
      if (t.v === 'fragment') { next(); const op = { kind: 'fragment', name: next().v, line: t.line, vars: [], fields: [] }; if (peek().v === 'on') { next(); op.on = next().v; } directives(); op.fields = selection(); ops.push(op); continue; }
      if (/^(type|input|interface|enum|union|scalar|schema|extend|directive)$/.test(t.v)) { next(); let kind = t.v; if (kind === 'extend') kind = 'extend ' + next().v;
        const op = { kind, name: peek().name && peek().v !== 'implements' ? next().v : '', line: t.line, vars: [], fields: [] };
        while (p < T.length && peek().v !== '{' && !/^(type|input|interface|enum|union|scalar|schema|extend|directive|query|mutation|subscription|fragment)$/.test(peek().v)) next();
        if (peek().v === '{') { next(); while (p < T.length && peek().v !== '}') { const f = next(); if (!f.name) continue; const args = peek().v === '(' ? balanced('(', ')') : ''; let ty = ''; if (peek().v === ':') { next(); while (p < T.length && (peek().v === '[' || peek().v === ']' || peek().v === '!' || (peek().name && !ty.replace(/[\[\]!]/g, '')))) ty += next().v; while (peek().v === ']' || peek().v === '!') ty += next().v; } directives(); op.fields.push({ name: f.v, args, type: ty, line: f.line, children: [] }); } next(); }
        ops.push(op); continue; }
      next(); }
    for (const o of ops) { const t = tmpls.find(t => o.line >= t.a && o.line <= t.b); if (t && t.name) o.const = t.name; }
    return ops; }
  function tokens(text, lang) {
    text = String(text ?? ''); if (lang === 'xml') return xmlTokens(text); if (lang === 'graphql') return gqlTokens(text); const g = L[lang]; if (!g) return [['', text]];
    const lineC = [].concat(g.line || []), idRe = g.id || ID, kw = w => g.ci ? w.toLowerCase() : w;
    const out = []; let i = 0, plain = '', lineStart = true;
    const flush = () => { if (plain) { out.push(['', plain]); plain = ''; } };
    const push = (c, t) => { flush(); out.push([c, t]); };
    const n = text.length;
    while (i < n) {
      const ch = text[i];
      // comments
      if (lineC.some(c => text.startsWith(c, i))) { let e = text.indexOf('\n', i); if (e < 0) e = n; push('c', text.slice(i, e)); i = e; continue; }
      if (g.block && text.startsWith(g.block[0], i)) { let e = text.indexOf(g.block[1], i + 2); e = e < 0 ? n : e + g.block[1].length; push('c', text.slice(i, e)); i = e; continue; }
      // preprocessor line (C++), decorator (Python), annotation (Java / Kotlin / TS)
      if (g.pre && ch === '#' && lineStart) { let e = text.indexOf('\n', i); if (e < 0) e = n; const ln = text.slice(i, e), m = /^#\s*include\s*/.exec(ln);
        if (m) { push('a', m[0]); if (ln.length > m[0].length) push('s', ln.slice(m[0].length)); } else push('a', ln); i = e; continue; }
      if ((g.at || g.deco) && ch === '@' && ID.test(text.slice(i + 1))) { const m = /^@[\w$.]+/.exec(text.slice(i)); push('a', m[0]); i += m[0].length; lineStart = false; continue; }
      // strings
      let pre = '';
      if (g.prefix) { const m = g.prefix.exec(text.slice(i)); if (m) pre = m[0]; }
      const q = text[i + pre.length];
      if (g.triple) { const tq = g.triple.find(t => text.startsWith(t, i + pre.length));
        if (tq) { let e = text.indexOf(tq, i + pre.length + 3); e = e < 0 ? n : e + 3; push('s', text.slice(i, e)); i = e; lineStart = false; continue; } }
      if (q === '`' && g.tmpl && !pre && GQL_TAG.test(text.slice(Math.max(0, i - 40), i))) {   // gql`…`: GraphQL inside, its ${…} parts kept as they are
        const P = tmplParts(text, i + 1); push('s', '`'); for (const t of gqlTokens(text.slice(i + 1, P.end))) push(t[0], t[1]);
        if (P.end < n) push('s', '`'); i = Math.min(n, P.end + 1); lineStart = false; continue; }
      if (q === '"' || (q === "'" && lang !== 'pseudo') || (q === '`' && g.tmpl)) {   // pseudocode: ' is an apostrophe, not a quote
        let j = i + pre.length + 1; while (j < n && text[j] !== q) { if (text[j] === '\\') j++; else if (text[j] === '\n' && q !== '`') break; j++; }
        j = Math.min(n, j + (text[j] === q ? 1 : 0)); push('s', text.slice(i, j)); i = j; lineStart = false; continue; }
      // numbers (not inside a name; C++ digit separators: 1'000)
      if (/[\d.]/.test(ch) && !/[\w$]/.test(text[i - 1] || '')) { const m = (lang === 'cpp' && /^\d[\d']*\d[\w.]*/.exec(text.slice(i))) || NUM.exec(text.slice(i)); if (m && /\d/.test(m[0])) { push('n', m[0]); i += m[0].length; lineStart = false; continue; } }
      // XQuery element constructors: <book> … </book>
      if (g.tags && ch === '<' && /^<\/?[A-Za-z]/.test(text.slice(i, i + 3))) { const t = /^<\/?[\w.:-]+>?/.exec(text.slice(i)); push('k', t[0]); i += t[0].length; lineStart = false; continue; }
      // names
      const m = idRe.exec(text.slice(i));
      if (m) { const w = m[0], k = kw(w), after = text.slice(i + w.length);
        let c = g.dollar && w[0] === '$' ? g.dollar   // $match, $gte (mongo); $x (XQuery variables)
          : g.colonType && text[i - 1] === ':' && /^[A-Z]/.test(w) ? 't'   // Cypher :Person, [:ACTED_IN]
          : g.k.has(k) ? 'k' : g.l.has(k) ? 'l' : g.t.has(k) ? 't' : /^\s*\(/.test(after) ? 'f' : /^[A-Z]/.test(w) && /[a-z]/.test(w) && !g.ci ? 't' : '';
        if (lang === 'pseudo' && c === 'f' && g.k.has(w)) c = 'k';
        if (c) push(c, w); else plain += w; i += w.length; lineStart = false; continue; }
      if (g.dollar && ch === '$' && idRe.test(text.slice(i + 1))) { const v = '$' + idRe.exec(text.slice(i + 1))[0]; push(g.dollar, v); i += v.length; lineStart = false; continue; }
      if (g.ops) { const o = g.ops.exec(text.slice(i)); if (o) { push('o', o[0]); i += o[0].length; continue; } }
      plain += ch; i++;
      if (ch === '\n') lineStart = true; else if (ch !== ' ' && ch !== '\t') lineStart = false;
    }
    flush(); return out;
  }
  function lines(text, lang) {
    const toks = tokens(Array.isArray(text) ? text.join('\n') : text, lang), res = [[]];
    for (const [c, t] of toks) { const parts = t.split('\n'); parts.forEach((p, k) => { if (k) res.push([]); if (p) res[res.length - 1].push([c, p]); }); }
    return res;
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const span = ([c, t]) => c ? `<span class="hl-${c}">${esc(t)}</span>` : esc(t);
  const has = l => !!L[l] || l === 'xml' || l === 'graphql';
  const html = (text, lang) => has(lang) ? tokens(text, lang).map(span).join('') : esc(text);
  self.HL = { tokens, lines, html, span, esc, langOf, has, gqlOps };
})();
