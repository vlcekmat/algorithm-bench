// Colour themes, shared by the bench and the guide. Loaded in <head> (before the page paints), it
//  - adds a CSS rule per named theme: :root[data-theme="tokyo-night"]{--bg:…} (auto, light and dark stay in the pages' own CSS),
//  - puts the stored theme on <html data-theme> at once (localStorage 'algobench.theme'; none = auto, following the system),
//  - turns #themeBtn into a menu of every theme, each with a few of its colours; hovering one shows it, a click keeps it.
// Every theme sets the same variables as the pages' :root: surfaces, text, the algorithm states (cmp, swap, done, ink …) and code colours (hl-*).
(function(){
  const THEMES = {
    'tokyo-night': { name: 'Tokyo Night', dark: true, v: {
      bg:'#16161e', surface:'#1a1b26', 'surface-2':'#1f2335', line:'#2f334d', fg:'#c0caf5', muted:'#7f88b3',
      accent:'#7aa2f7', 'accent-soft':'#283457', 'on-accent':'#16161e',
      cmp:'#e0af68', 'cmp-soft':'#3b3226', swap:'#f7768e', 'swap-soft':'#3f2433', done:'#9ece6a', 'done-soft':'#29382a',
      ink:'#bb9af7', wall:'#7982a9', mud:'#8a6d4a', bar:'#414868',
      'hl-k':'#bb9af7', 'hl-t':'#2ac3de', 'hl-s':'#9ece6a', 'hl-c':'#5f6996', 'hl-n':'#ff9e64', 'hl-f':'#7aa2f7', 'hl-a':'#e0af68' } },
    'tokyo-night-storm': { name: 'Tokyo Night Storm', dark: true, v: {
      bg:'#1f2335', surface:'#24283b', 'surface-2':'#292e42', line:'#3b4261', fg:'#c0caf5', muted:'#828bb8',
      accent:'#7aa2f7', 'accent-soft':'#323f66', 'on-accent':'#1f2335',
      cmp:'#e0af68', 'cmp-soft':'#43392d', swap:'#f7768e', 'swap-soft':'#482b3c', done:'#9ece6a', 'done-soft':'#304032',
      ink:'#bb9af7', wall:'#8089b3', mud:'#8a6d4a', bar:'#4a5175',
      'hl-k':'#bb9af7', 'hl-t':'#2ac3de', 'hl-s':'#9ece6a', 'hl-c':'#6871a0', 'hl-n':'#ff9e64', 'hl-f':'#7aa2f7', 'hl-a':'#e0af68' } },
    'tokyo-night-day': { name: 'Tokyo Night Day', dark: false, v: {
      bg:'#d6d8df', surface:'#e9e9ee', 'surface-2':'#e1e2e7', line:'#c4c8da', fg:'#3760bf', muted:'#6172b0',
      accent:'#2e7de9', 'accent-soft':'#cbdaf3', 'on-accent':'#ffffff',
      cmp:'#b15c00', 'cmp-soft':'#f0dfc9', swap:'#f52a65', 'swap-soft':'#f7d2dc', done:'#118c74', 'done-soft':'#c8e5de',
      ink:'#9854f1', wall:'#4c5a8a', mud:'#a07c4e', bar:'#a8aecb',
      'hl-k':'#9854f1', 'hl-t':'#007197', 'hl-s':'#587539', 'hl-c':'#848cb5', 'hl-n':'#b15c00', 'hl-f':'#2e7de9', 'hl-a':'#8c6c3e' } },
    'catppuccin-mocha': { name: 'Catppuccin Mocha', dark: true, v: {
      bg:'#181825', surface:'#1e1e2e', 'surface-2':'#262637', line:'#383a4f', fg:'#cdd6f4', muted:'#9399b2',
      accent:'#89b4fa', 'accent-soft':'#2c3855', 'on-accent':'#11111b',
      cmp:'#f9e2af', 'cmp-soft':'#3e3a33', swap:'#f38ba8', 'swap-soft':'#43293a', done:'#a6e3a1', 'done-soft':'#2a3d33',
      ink:'#f5c2e7', wall:'#7f849c', mud:'#a68a64', bar:'#45475a',
      'hl-k':'#cba6f7', 'hl-t':'#f9e2af', 'hl-s':'#a6e3a1', 'hl-c':'#7f849c', 'hl-n':'#fab387', 'hl-f':'#89b4fa', 'hl-a':'#74c7ec' } },
    'catppuccin-latte': { name: 'Catppuccin Latte', dark: false, v: {
      bg:'#e6e9ef', surface:'#eff1f5', 'surface-2':'#e9ebf1', line:'#ccd0da', fg:'#4c4f69', muted:'#6c6f85',
      accent:'#1e66f5', 'accent-soft':'#d3defa', 'on-accent':'#ffffff',
      cmp:'#df8e1d', 'cmp-soft':'#f7e3c4', swap:'#d20f39', 'swap-soft':'#f5cfd6', done:'#40a02b', 'done-soft':'#d3ead0',
      ink:'#ea76cb', wall:'#5c5f77', mud:'#b08a5a', bar:'#acb0be',
      'hl-k':'#8839ef', 'hl-t':'#179299', 'hl-s':'#40a02b', 'hl-c':'#8c8fa1', 'hl-n':'#fe640b', 'hl-f':'#1e66f5', 'hl-a':'#c6448f' } },
    'nord': { name: 'Nord', dark: true, v: {
      bg:'#2e3440', surface:'#3b4252', 'surface-2':'#434c5e', line:'#4c566a', fg:'#eceff4', muted:'#a3acbd',
      accent:'#88c0d0', 'accent-soft':'#3e5361', 'on-accent':'#2e3440',
      cmp:'#ebcb8b', 'cmp-soft':'#54503f', swap:'#bf616a', 'swap-soft':'#523a43', done:'#a3be8c', 'done-soft':'#435045',
      ink:'#b48ead', wall:'#8f9bb3', mud:'#a0826a', bar:'#5e81ac',
      'hl-k':'#81a1c1', 'hl-t':'#8fbcbb', 'hl-s':'#a3be8c', 'hl-c':'#7b88a1', 'hl-n':'#b48ead', 'hl-f':'#88c0d0', 'hl-a':'#d08770' } },
    'dracula': { name: 'Dracula', dark: true, v: {
      bg:'#21222c', surface:'#282a36', 'surface-2':'#303241', line:'#44475a', fg:'#f8f8f2', muted:'#9ea4c4',
      accent:'#bd93f9', 'accent-soft':'#43395e', 'on-accent':'#21222c',
      cmp:'#ffb86c', 'cmp-soft':'#4d3d2e', swap:'#ff5555', 'swap-soft':'#4d2b33', done:'#50fa7b', 'done-soft':'#24473a',
      ink:'#ff79c6', wall:'#8a90b0', mud:'#9c7a52', bar:'#6272a4',
      'hl-k':'#ff79c6', 'hl-t':'#8be9fd', 'hl-s':'#f1fa8c', 'hl-c':'#7a86b8', 'hl-n':'#bd93f9', 'hl-f':'#50fa7b', 'hl-a':'#ffb86c' } },
    'gruvbox-dark': { name: 'Gruvbox Dark', dark: true, v: {
      bg:'#1d2021', surface:'#282828', 'surface-2':'#32302f', line:'#45403d', fg:'#ebdbb2', muted:'#a89984',
      accent:'#83a598', 'accent-soft':'#2f3b39', 'on-accent':'#1d2021',
      cmp:'#fabd2f', 'cmp-soft':'#4a3d1d', swap:'#fb4934', 'swap-soft':'#4a2420', done:'#b8bb26', 'done-soft':'#3a3d1a',
      ink:'#d3869b', wall:'#a89984', mud:'#af7c4a', bar:'#665c54',
      'hl-k':'#fb4934', 'hl-t':'#fabd2f', 'hl-s':'#b8bb26', 'hl-c':'#928374', 'hl-n':'#d3869b', 'hl-f':'#8ec07c', 'hl-a':'#fe8019' } },
    'solarized-light': { name: 'Solarized Light', dark: false, v: {
      bg:'#eee8d5', surface:'#fdf6e3', 'surface-2':'#f5efdc', line:'#ddd6c1', fg:'#405359', muted:'#6c8086',
      accent:'#268bd2', 'accent-soft':'#d7e7ef', 'on-accent':'#fdf6e3',
      cmp:'#b58900', 'cmp-soft':'#f1e2b5', swap:'#dc322f', 'swap-soft':'#f5d5c8', done:'#859900', 'done-soft':'#e3e6bd',
      ink:'#d33682', wall:'#586e75', mud:'#b8915e', bar:'#a7b3b0',
      'hl-k':'#859900', 'hl-t':'#b58900', 'hl-s':'#2aa198', 'hl-c':'#93a1a1', 'hl-n':'#d33682', 'hl-f':'#268bd2', 'hl-a':'#cb4b16' } },
  };
  // auto, light and dark come from the pages' own CSS; their colours here are for the menu's swatches and the browser's bar
  const BASE = {
    auto: { name: 'Auto', note: 'follows your system' },
    light: { name: 'Light', dark: false, v: { bg:'#EDF0F4', surface:'#FFFFFF', accent:'#2B59E0', 'hl-k':'#8B3FC9', 'hl-s':'#A8530E', done:'#13937A' } },
    dark: { name: 'Dark', dark: true, v: { bg:'#0E1319', surface:'#151B24', accent:'#7196FF', 'hl-k':'#C792EA', 'hl-s':'#EDA463', done:'#3CC8A4' } },
  };
  const K = 'algobench.theme', root = document.documentElement;
  const known = t => !!(t && (THEMES[t] || BASE[t]));
  const info = t => THEMES[t] || BASE[t] || BASE.auto;

  const css = Object.entries(THEMES).map(([id, t]) => `:root[data-theme="${id}"]{${Object.entries(t.v).map(([k, x]) => `--${k}:${x}`).join(';')};color-scheme:${t.dark ? 'dark' : 'light'}}`).join('\n')
    + `\n.theme-menu{position:fixed;z-index:120;min-width:230px;max-height:min(70vh,560px);overflow:auto;padding:6px;background:var(--surface);color:var(--fg);border:1px solid var(--line);border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.28);font:13px var(--f-ui, system-ui)}
.theme-menu h5{margin:8px 8px 4px;font:600 10.5px var(--f-ui, system-ui);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.theme-menu button{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;padding:6px 8px;border-radius:7px;cursor:pointer}
.theme-menu button:hover,.theme-menu button:focus-visible{background:var(--surface-2)}.theme-menu button[aria-checked="true"]{background:var(--accent-soft)}
.theme-menu .tm-sw{display:inline-flex;flex:none;border-radius:5px;overflow:hidden;border:1px solid color-mix(in srgb,var(--fg) 18%,transparent)}.theme-menu .tm-sw i{width:9px;height:18px}
.theme-menu .tm-n{flex:1}.theme-menu .tm-k{color:var(--muted);font-size:11.5px}.theme-menu .tm-ck{width:14px;color:var(--accent);font-weight:700}`;
  const st = document.createElement('style'); st.id = 'themesCss'; st.textContent = css; document.head.appendChild(st);

  const get = () => { try { const t = localStorage.getItem(K); return known(t) && t !== 'auto' ? t : 'auto'; } catch (e) { return 'auto'; } };
  const show = t => { if (t === 'auto') delete root.dataset.theme; else root.dataset.theme = t; };
  show(get());

  const ICON = {
    auto: '<circle cx="8" cy="8" r="5.6"/><path d="M8 2.4v11.2a5.6 5.6 0 000-11.2z" fill="currentColor" stroke="none"/>',
    dark: '<path d="M13.6 9.6A5.8 5.8 0 016.4 2.4a5.8 5.8 0 107.2 7.2z"/>',
    light: '<circle cx="8" cy="8" r="2.9"/><path d="M8 1.2v1.7M8 13.1v1.7M1.2 8h1.7M13.1 8h1.7M3.2 3.2l1.2 1.2M11.6 11.6l1.2 1.2M3.2 12.8l1.2-1.2M11.6 4.4l1.2-1.2"/>',
    // a named theme: a palette with its own colours
    named: v => `<path d="M8 1.6a6.4 6.4 0 100 12.8c.9 0 1.4-.6 1.4-1.3 0-.9-.8-1.2-.8-2 0-.8.6-1.3 1.4-1.3h1.6a2.8 2.8 0 002.8-2.8C14.4 4.1 11.5 1.6 8 1.6z"/><circle cx="5" cy="6.4" r="1.1" fill="${v['hl-k']}" stroke="none"/><circle cx="8" cy="4.4" r="1.1" fill="${v.accent}" stroke="none"/><circle cx="11" cy="6" r="1.1" fill="${v.done}" stroke="none"/><circle cx="4.8" cy="9.6" r="1.1" fill="${v.cmp || v['hl-s']}" stroke="none"/>`,
  };
  const label = t => `Theme: ${info(t).name}${t === 'auto' ? ' (follows your system)' : ''}`;
  let btn = null, menu = null, keep = null;

  function apply(t) {
    show(t);
    const tc = t === 'auto' ? null : info(t).v.bg;
    document.querySelectorAll('meta[name="theme-color"]').forEach(m => { if (!m.dataset.c) m.dataset.c = m.content; m.content = tc || m.dataset.c; });
    if (!btn) return;
    btn.innerHTML = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + (THEMES[t] ? ICON.named(THEMES[t].v) : ICON[t]) + '</svg>';
    btn.title = label(t) + '. Click for every theme.'; btn.setAttribute('aria-label', label(t)); btn.setAttribute('aria-haspopup', 'menu');
  }
  function set(t) { try { if (t === 'auto') localStorage.removeItem(K); else localStorage.setItem(K, t); } catch (e) {} apply(t); }

  const sw = t => { const v = info(t).v; if (!v) return `<span class="tm-sw"><i style="background:#EDF0F4"></i><i style="background:#0E1319"></i><i style="background:#2B59E0"></i><i style="background:#7196FF"></i></span>`;
    return `<span class="tm-sw">${[v.bg, v.surface, v.accent, v['hl-k'], v['hl-s'] || v.cmp, v.done].map(c => `<i style="background:${c}"></i>`).join('')}</span>`; };
  function close(revert) { if (!menu) return; menu.remove(); menu = null; if (revert && keep) show(keep); keep = null; document.removeEventListener('pointerdown', outside, true); btn && btn.setAttribute('aria-expanded', 'false'); }
  const outside = e => { if (menu && !menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close(true); };
  function open() {
    if (menu) { close(true); return; }
    keep = get(); const cur = keep;
    const item = t => `<button role="menuitemradio" data-t="${t}" aria-checked="${t === cur}"><span class="tm-ck">${t === cur ? '✓' : ''}</span>${sw(t)}<span class="tm-n">${info(t).name}</span>${info(t).note ? `<span class="tm-k">${info(t).note}</span>` : ''}</button>`;
    const ids = Object.keys(THEMES);
    menu = document.createElement('div'); menu.className = 'theme-menu'; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Colour theme');
    menu.innerHTML = `<h5>Basic</h5>${['auto', 'light', 'dark'].map(item).join('')}<h5>Dark</h5>${ids.filter(t => THEMES[t].dark).map(item).join('')}<h5>Light</h5>${ids.filter(t => !THEMES[t].dark).map(item).join('')}`;
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect(), w = menu.offsetWidth;
    menu.style.top = Math.round(r.bottom + 6) + 'px'; menu.style.left = Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.right - w))) + 'px';
    // hovering or moving the focus onto a theme shows it; leaving the menu without choosing puts the kept one back
    const preview = e => { const b = e.target.closest && e.target.closest('[data-t]'); if (b) show(b.dataset.t); };
    menu.addEventListener('pointerover', preview); menu.addEventListener('focusin', preview);
    menu.addEventListener('pointerleave', () => { if (menu && !menu.contains(document.activeElement)) show(keep); });
    menu.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; const t = b.dataset.t; keep = null; close(false); set(t); btn.focus(); });
    menu.addEventListener('keydown', e => {
      const L = [...menu.querySelectorAll('[data-t]')], i = L.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); L[(i + (e.key === 'ArrowDown' ? 1 : -1) + L.length) % L.length].focus(); }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); e.stopPropagation(); L[e.key === 'Home' ? 0 : L.length - 1].focus(); }
      else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); btn.focus(); }
      else e.stopPropagation(); });
    document.addEventListener('pointerdown', outside, true);
    btn.setAttribute('aria-expanded', 'true');
    (menu.querySelector('[aria-checked="true"]') || menu.querySelector('[data-t]')).focus({ preventScroll: true });
  }
  function bind() { btn = document.getElementById('themeBtn'); if (!btn) return; apply(get()); btn.addEventListener('click', open); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();
  addEventListener('storage', e => { if (e.key === K) { close(false); apply(get()); } });

  self.THEMES = { list: () => ['auto', 'light', 'dark', ...Object.keys(THEMES)].map(id => ({ id, name: info(id).name, dark: info(id).dark })), known, get, set };
})();
