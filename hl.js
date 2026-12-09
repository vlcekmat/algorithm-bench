// Syntax highlighting, shared by the app (index.html) and the guide. No dependencies, works offline.
// HL.tokens(text, lang) -> [[cls, text], ...]   cls: k keyword, t type, s string, c comment, n number, l literal,
//                                               f function (a name followed by "("), a annotation / decorator / preprocessor, o operator, '' plain
// HL.lines(text | lines, lang) -> one token list per line (strings and comments spanning lines are split, their class kept)
// HL.html(text, lang) -> escaped HTML with <span class="hl-X"> around tokens (newlines kept)
// HL.langOf(fileName) -> 'java' | 'kotlin' | 'python' | 'cpp' | 'js' | 'pseudo' | ''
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
    h: 'cpp', hh: 'cpp', hpp: 'cpp', hxx: 'cpp', ipp: 'cpp', js: 'js', mjs: 'js', ts: 'js', tsx: 'js', jsx: 'js' };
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
  function tokens(text, lang) {
    text = String(text ?? ''); if (lang === 'xml') return xmlTokens(text); const g = L[lang]; if (!g) return [['', text]];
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
  const has = l => !!L[l] || l === 'xml';
  const html = (text, lang) => has(lang) ? tokens(text, lang).map(span).join('') : esc(text);
  self.HL = { tokens, lines, html, span, esc, langOf, has };
})();
