// Calculator: a floating panel available on every page of the app (the bench and the guide).
// Open it with the Calc button in the header or Alt+N. It keeps a history and variables (x = 5, ans),
// knows the usual math functions and a few database helpers (blocks, log with any base, sort / join costs).
// No eval: expressions go through a small parser. CALC.eval(text) is also used by the database tools.
(function () {
  'use strict';
  const KEY = 'algobench.calc';
  /* ---------------- evaluator ---------------- */
  const fact = n => { if (n < 0 || !Number.isInteger(n)) throw new Error('n! needs a whole number ≥ 0'); if (n > 170) return Infinity; let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
  const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };
  const comb = (n, k) => { if (k < 0 || k > n) return 0; k = Math.min(k, n - k); let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return Math.round(r); };
  const st = { deg: false };
  const trig = f => x => f(st.deg ? x * Math.PI / 180 : x), atrig = f => x => st.deg ? f(x) * 180 / Math.PI : f(x);
  const FN = {
    sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, exp: Math.exp, ln: Math.log, log2: Math.log2, lg: Math.log10, ld: Math.log2,
    log: (x, b) => b === undefined ? Math.log10(x) : Math.log(x) / Math.log(b), logb: (x, b) => Math.log(x) / Math.log(b),
    clog: (x, b) => x <= 1 ? 0 : Math.ceil(Math.log(x) / Math.log(b) - 1e-12),
    sin: trig(Math.sin), cos: trig(Math.cos), tan: trig(Math.tan), asin: atrig(Math.asin), acos: atrig(Math.acos), atan: atrig(Math.atan),
    sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    floor: Math.floor, ceil: Math.ceil, trunc: Math.trunc, sign: Math.sign,
    round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
    min: Math.min, max: Math.max, hypot: Math.hypot, pow: Math.pow, mod: (a, b) => ((a % b) + b) % b,
    sum: (...a) => a.reduce((s, x) => s + x, 0), avg: (...a) => a.reduce((s, x) => s + x, 0) / a.length,
    fact, gcd, lcm: (a, b) => Math.abs(a * b) / gcd(a, b), C: comb, nCr: comb, P: (n, k) => fact(n) / fact(n - k), nPr: (n, k) => fact(n) / fact(n - k),
    deg: x => x * 180 / Math.PI, rad: x => x * Math.PI / 180, rand: () => Math.random(),
    // databases: blocking factor, blocks, external sort, join costs (Silberschatz)
    bf: (B, l) => Math.floor(B / l),
    blocks: (n, l, B = 4096) => Math.ceil(n / Math.max(1, Math.floor(B / l))),
    sortcost: (b, M) => b <= M ? b : b * (2 * Math.ceil(Math.log(b / M) / Math.log(M - 1) - 1e-12) + 1),
    bnlj: (br, bs, M) => Math.ceil(br / (M - 2)) * bs + br,
    nlj: (nr, br, bs) => nr * bs + br,
    hashjoin: (br, bs) => 3 * (br + bs),
    mergejoin: (br, bs) => br + bs,
  };
  const HELP = [['sqrt(2)  cbrt  abs  exp  ln  lg  log2', 'roots, logarithms (lg = log10)'], ['log(x, b)  clog(x, b)', 'log base b; clog rounds up'], ['5!  C(n,k)  P(n,k)  gcd  lcm', 'combinatorics'],
    ['sin cos tan asin …', 'radians (switch to degrees with DEG)'], ['round(x, 2)  floor  ceil  min  max  sum  avg', ''], ['x = 5', 'variables; ans is the last result'], ['0xFF  0b1010  1e6  1_000', 'number forms'], ['7 // 2   7 % 2', 'integer division, remainder'],
    ['blocks(n, l, B)  bf(B, l)', 'blocks for n tuples of l bytes'], ['sortcost(b, M)', 'external sort transfers b(2⌈log_{M−1}(b/M)⌉+1)'], ['bnlj(br, bs, M)  nlj(nr, br, bs)', 'nested-loop join transfers'], ['hashjoin(br, bs)  mergejoin(br, bs)', '3(b_r+b_s), b_r+b_s'],
    ['KB MB GB', '1024, 1024², 1024³']];
  const CONST = { pi: Math.PI, π: Math.PI, e: Math.E, tau: 2 * Math.PI, phi: (1 + Math.sqrt(5)) / 2, inf: Infinity, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
  function lex(s) {
    const t = []; let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      let m;
      if ((m = /^0x[0-9a-f]+|^0b[01]+|^0o[0-7]+/i.exec(s.slice(i)))) { t.push({ t: 'n', v: Number(m[0].toLowerCase().replace('0o', '0o')) }); i += m[0].length; continue; }
      if ((m = /^(\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(e[-+]?\d+)?/i.exec(s.slice(i)))) { t.push({ t: 'n', v: Number(m[0].replace(/_/g, '')) }); i += m[0].length; continue; }
      if ((m = /^[A-Za-zπ_][\w]*/.exec(s.slice(i)))) { t.push({ t: 'id', v: m[0] }); i += m[0].length; continue; }
      if ((m = /^(\*\*|\/\/|<=|>=|==|!=|[-+*/%^()!,=×÷−<>])/.exec(s.slice(i)))) { t.push({ t: 'op', v: { '×': '*', '÷': '/', '−': '-', '**': '^' }[m[0]] || m[0] }); i += m[0].length; continue; }
      throw new Error(`I don't know "${c}"`);
    }
    t.push({ t: 'end' }); return t;
  }
  function evaluate(src, vars) {
    const t = lex(src); let i = 0;
    const peek = () => t[i], isOp = o => t[i].t === 'op' && t[i].v === o, eat = o => isOp(o) && (i++, true);
    const need = o => { if (!eat(o)) throw new Error(`expected ${o}`); };
    let assign = null;
    if (t[0].t === 'id' && t[1].t === 'op' && t[1].v === '=') { assign = t[0].v; if (FN[assign] || CONST[assign]) throw new Error(`${assign} is a built-in name`); i = 2; }
    const cmp = () => { let l = add(); for (;;) { const o = ['<', '>', '<=', '>=', '==', '!='].find(isOp); if (!o) return l; i++; const r = add(); l = { '<': l < r, '>': l > r, '<=': l <= r, '>=': l >= r, '==': Math.abs(l - r) < 1e-12, '!=': Math.abs(l - r) >= 1e-12 }[o] ? 1 : 0; } };
    const add = () => { let l = mul(); for (;;) { if (eat('+')) l += mul(); else if (eat('-')) l -= mul(); else return l; } };
    const mul = () => { let l = unary(); for (;;) {
      if (eat('*')) l *= unary(); else if (eat('/')) l /= unary(); else if (eat('//')) l = Math.floor(l / unary()); else if (eat('%')) { const r = unary(); l = l % r; }
      else if (peek().t === 'n' || peek().t === 'id' || isOp('(')) l *= unary();   // implicit: 2pi, 3(4+1), 2x
      else return l; } };
    const unary = () => { if (eat('-')) return -unary(); if (eat('+')) return unary(); return pow(); };
    const pow = () => { const b = post(); if (eat('^')) return Math.pow(b, unary()); return b; };
    const post = () => { let v = prim(); while (isOp('!')) { i++; v = fact(v); } return v; };
    const prim = () => {
      const k = peek();
      if (k.t === 'n') { i++; return k.v; }
      if (eat('(')) { const v = cmp(); need(')'); return v; }
      if (k.t === 'id') { i++;
        if (isOp('(') && FN[k.v]) { i++; const a = []; if (!isOp(')')) { do a.push(cmp()); while (eat(',')); } need(')'); return FN[k.v](...a); }
        if (k.v in CONST) return CONST[k.v]; if (k.v in vars) return vars[k.v];
        if (FN[k.v]) { const a = unary(); return FN[k.v](a); }   // sqrt 2
        throw new Error(`${k.v} is not defined`); }
      throw new Error(k.t === 'end' ? 'the expression is incomplete' : `unexpected ${k.v}`);
    };
    const v = cmp(); if (peek().t !== 'end') throw new Error(`unexpected ${peek().v}`);
    return { v, assign };
  }
  const fmt = v => { if (typeof v !== 'number') return String(v); if (!isFinite(v)) return isNaN(v) ? 'not a number' : v > 0 ? '∞' : '−∞';
    if (Number.isInteger(v) && Math.abs(v) < 1e21) return v.toLocaleString('en-US').replace(/,/g, ' ');
    const a = Math.abs(v); if (a !== 0 && (a < 1e-6 || a >= 1e15)) return v.toExponential(10).replace(/\.?0+e/, 'e');
    return String(Number(v.toPrecision(14))); };
  const extra = v => { if (!Number.isInteger(v) || !isFinite(v) || Math.abs(v) > 2 ** 53) return ''; const s = v < 0 ? '−' : ''; const a = Math.abs(v); return a > 1 ? `${s}0x${a.toString(16).toUpperCase()} · ${s}0b${a.toString(2)}` : ''; };

  /* ---------------- state ---------------- */
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { return {}; } };
  const S = Object.assign({ hist: [], vars: {}, open: false, pos: null, keys: true, deg: false }, load());
  st.deg = !!S.deg;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...S, hist: S.hist.slice(-60) })); } catch (_) {} };
  function calc(text) { const vars = { ...S.vars }; if (S.hist.length) vars.ans = S.hist[S.hist.length - 1].v; return evaluate(text, vars); }

  /* ---------------- panel ---------------- */
  const css = `
.calc-panel{position:fixed;z-index:60;width:300px;max-width:calc(100vw - 16px);background:var(--surface);color:var(--fg);border:1px solid var(--line);border-radius:12px;box-shadow:0 14px 40px rgba(10,20,40,.28);display:flex;flex-direction:column;font:13px var(--f-ui);overflow:hidden}
.calc-head{display:flex;align-items:center;gap:6px;padding:6px 8px 6px 12px;background:var(--surface-2);border-bottom:1px solid var(--line);cursor:move;user-select:none;-webkit-user-select:none;touch-action:none}
.calc-head b{font:600 11px var(--f-ui);letter-spacing:.09em;text-transform:uppercase;color:var(--muted);flex:1}
.calc-head button{font:600 11px var(--f-ui);color:var(--muted);background:none;border:1px solid transparent;border-radius:6px;padding:2px 6px;cursor:pointer}
.calc-head button:hover,.calc-head button[aria-pressed=true]{border-color:var(--line);color:var(--fg);background:var(--surface)}
.calc-hist{max-height:180px;overflow:auto;padding:4px 0;display:flex;flex-direction:column}
.calc-hist:empty::before{content:'Type a calculation, press Enter. Try 2^10, sqrt(2), x = 4096 / 200, blocks(10000, 200, 4096) or ?';color:var(--muted);font-size:12px;padding:6px 12px}
.calc-row{display:flex;flex-direction:column;align-items:flex-end;padding:3px 12px;cursor:pointer;border-radius:0}
.calc-row:hover{background:var(--surface-2)}
.calc-row .q{font:12px var(--f-mono);color:var(--muted);text-align:right;overflow-wrap:anywhere}
.calc-row .a{font:600 14px var(--f-mono);overflow-wrap:anywhere}
.calc-row .a.err{color:var(--swap);font:500 12px var(--f-ui)}
.calc-in{font:15px var(--f-mono)!important;margin:6px 8px 0;padding:7px 9px;border:1px solid var(--line);border-radius:8px;background:var(--surface-2);color:var(--fg);outline:none;width:calc(100% - 16px)}
.calc-in:focus{border-color:var(--accent)}
.calc-prev{min-height:20px;padding:3px 12px 6px;text-align:right;font:12px var(--f-mono);color:var(--muted);overflow-wrap:anywhere}
.calc-prev.err{color:var(--swap);font-family:var(--f-ui)}
.calc-keys{display:grid;grid-template-columns:repeat(6,1fr);gap:4px;padding:0 8px 8px}
.calc-keys button{font:500 13px var(--f-mono);padding:7px 0;border:1px solid var(--line);border-radius:7px;background:var(--surface-2);color:var(--fg);cursor:pointer}
.calc-keys button:hover{border-color:var(--muted)}
.calc-keys button.eq{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.calc-keys button.fn{font-size:11.5px;color:var(--muted)}
.calc-help{padding:4px 12px 10px;font-size:11.5px;color:var(--muted);display:flex;flex-direction:column;gap:2px;max-height:200px;overflow:auto;border-top:1px solid var(--line)}
.calc-help code{font:11.5px var(--f-mono);color:var(--fg)}
.calc-vars{padding:0 12px 6px;font:11.5px var(--f-mono);color:var(--muted);overflow-wrap:anywhere}
.calc-btn svg{flex:none}
@media (pointer:coarse){.calc-in{font-size:16px!important}}`;
  let panel, hist, input, prev, keys, help, varsEl;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function build() {
    const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
    panel = document.createElement('div'); panel.className = 'calc-panel'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Calculator');
    panel.innerHTML = `<div class="calc-head"><b>Calculator</b><button type="button" data-a="deg" title="Angles in degrees or radians"></button><button type="button" data-a="keys" title="Show or hide the keypad">Keys</button><button type="button" data-a="help" title="Functions you can use">?</button><button type="button" data-a="clear" title="Clear the history">Clear</button><button type="button" data-a="close" title="Close (Esc)" aria-label="Close">✕</button></div>
      <div class="calc-hist" aria-live="polite"></div><div class="calc-vars"></div>
      <input class="calc-in" type="text" inputmode="decimal" spellcheck="false" autocomplete="off" aria-label="Calculation" placeholder="2^10 / 8">
      <div class="calc-prev"></div><div class="calc-keys"></div><div class="calc-help" hidden></div>`;
    document.body.appendChild(panel);
    hist = panel.querySelector('.calc-hist'); input = panel.querySelector('.calc-in'); prev = panel.querySelector('.calc-prev'); keys = panel.querySelector('.calc-keys'); help = panel.querySelector('.calc-help'); varsEl = panel.querySelector('.calc-vars');
    const K = ['7', '8', '9', '÷', '(', ')', '4', '5', '6', '×', '^', '√', '1', '2', '3', '−', 'ln', 'log', '0', '.', 'ans', '+', 'π', '='];
    keys.innerHTML = K.map(k => `<button type="button" class="${k === '=' ? 'eq' : /^[a-z]/.test(k) ? 'fn' : ''}" data-k="${k}">${k}</button>`).join('');
    help.innerHTML = HELP.map(([a, b]) => `<div><code>${esc(a)}</code>${b ? ' ' + esc(b) : ''}</div>`).join('');
    // keys typed here must not reach the app's shortcuts
    panel.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); toggle(false); } });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { const qs = S.hist.map(h => h.q); if (!qs.length) return; e.preventDefault(); let k = input.dataset.h ? +input.dataset.h : qs.length; k = Math.max(0, Math.min(qs.length, k + (e.key === 'ArrowUp' ? -1 : 1))); input.dataset.h = k; input.value = qs[k] ?? ''; preview(); }
    });
    input.addEventListener('input', () => { delete input.dataset.h; preview(); });
    keys.addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (!b) return; const k = b.dataset.k;
      if (k === '=') { commit(); return; } const ins = { '√': 'sqrt(', 'ln': 'ln(', 'log': 'log(', 'π': 'π' }[k] || k; insert(ins); });
    hist.addEventListener('click', e => { const r = e.target.closest('.calc-row'); if (!r) return; const h = S.hist[+r.dataset.i]; if (!h) return; insert(e.altKey || e.shiftKey ? h.q : (h.err ? h.q : String(h.v))); });
    panel.querySelector('.calc-head').addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a;
      if (a === 'close') toggle(false); else if (a === 'clear') { S.hist = []; S.vars = {}; render(); save(); } else if (a === 'keys') { S.keys = !S.keys; render(); save(); }
      else if (a === 'help') { help.hidden = !help.hidden; b.setAttribute('aria-pressed', String(!help.hidden)); } else if (a === 'deg') { S.deg = !S.deg; st.deg = S.deg; render(); preview(); save(); } });
    drag(panel.querySelector('.calc-head'));
    addEventListener('resize', place);
    render();
  }
  function insert(s) { const a = input.selectionStart ?? input.value.length, b = input.selectionEnd ?? a; input.value = input.value.slice(0, a) + s + input.value.slice(b); input.focus(); input.setSelectionRange(a + s.length, a + s.length); preview(); }
  function preview() { const q = input.value.trim(); prev.classList.remove('err'); if (!q) { prev.textContent = ''; return; }
    try { const r = calc(q); prev.textContent = '= ' + fmt(r.v) + (extra(r.v) ? '   ' + extra(r.v) : ''); } catch (e) { prev.textContent = ''; } }
  function commit() {
    const q = input.value.trim(); if (!q) return;
    if (q === '?' || q === 'help') { help.hidden = false; input.value = ''; return; }
    try { const r = calc(q); if (r.assign) S.vars[r.assign] = r.v; S.hist.push({ q, v: r.v }); input.value = ''; prev.textContent = ''; }
    catch (e) { prev.classList.add('err'); prev.textContent = e.message; return; }
    delete input.dataset.h; render(); save();
  }
  function render() {
    hist.innerHTML = S.hist.slice(-60).map((h, i, a) => `<div class="calc-row" data-i="${S.hist.length - a.length + i}" title="Click to use the result (Shift+click: the calculation)"><span class="q">${esc(h.q)}</span><span class="a">= ${esc(fmt(h.v))}</span></div>`).join('');
    hist.scrollTop = hist.scrollHeight;
    const vs = Object.entries(S.vars); varsEl.textContent = vs.length ? vs.map(([k, v]) => `${k} = ${fmt(v)}`).join('   ') : ''; varsEl.hidden = !vs.length;
    keys.hidden = !S.keys; panel.querySelector('[data-a=keys]').setAttribute('aria-pressed', String(S.keys));
    panel.querySelector('[data-a=deg]').textContent = S.deg ? 'DEG' : 'RAD';
  }
  function place() { if (!panel || panel.hidden) return; const w = panel.offsetWidth, h = panel.offsetHeight;
    let p = S.pos || { x: innerWidth - w - 20, y: innerHeight - h - 20 }; p = { x: Math.max(4, Math.min(innerWidth - w - 4, p.x)), y: Math.max(4, Math.min(innerHeight - Math.min(h, 120) - 4, p.y)) };
    panel.style.left = p.x + 'px'; panel.style.top = p.y + 'px'; }
  function drag(handle) { let d = null;
    handle.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; const r = panel.getBoundingClientRect(); d = { dx: e.clientX - r.left, dy: e.clientY - r.top }; handle.setPointerCapture(e.pointerId); });
    handle.addEventListener('pointermove', e => { if (!d) return; S.pos = { x: e.clientX - d.dx, y: e.clientY - d.dy }; place(); });
    handle.addEventListener('pointerup', () => { if (d) { d = null; save(); } }); }
  function toggle(on) {
    if (!panel) build();
    on = on ?? panel.hidden; panel.hidden = !on; S.open = on; save();
    document.querySelectorAll('.calc-btn').forEach(b => b.setAttribute('aria-pressed', String(on)));
    if (on) { place(); input.focus(); } else if (document.activeElement && panel.contains(document.activeElement)) document.activeElement.blur();
  }
  // Alt+N anywhere opens or closes it (e.code, so it works with any keyboard layout)
  addEventListener('keydown', e => { if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyN') { e.preventDefault(); e.stopPropagation(); toggle(); } }, true);
  function addButton() {
    const before = document.getElementById('themeBtn'); if (!before || document.querySelector('.calc-btn')) return;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn calc-btn'; b.title = 'Calculator (Alt+N)'; b.setAttribute('aria-pressed', 'false');
    b.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="1.5" width="10" height="13" rx="1.8"/><path d="M5.5 4.5h5M5.5 8h.01M8 8h.01M10.5 8h.01M5.5 10.5h.01M8 10.5h.01M10.5 10.5h.01M5.5 12.5h.01M8 12.5h.01M10.5 12.5h.01"/></svg>Calc';
    b.addEventListener('click', () => toggle()); before.parentNode.insertBefore(b, before);
  }
  const boot = () => { addButton(); if (S.open) toggle(true); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  self.CALC = { eval: t => calc(t).v, fmt, open: () => toggle(true), toggle, insert: s => { toggle(true); insert(s); } };
})();
