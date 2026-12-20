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
    'catppuccin-frappe': { name: 'Catppuccin Frappé', dark: true, v: {
      bg:'#232634', surface:'#303446', 'surface-2':'#393c50', line:'#51576d', fg:'#c6d0f5', muted:'#a5adce',
      accent:'#8caaee', 'on-accent':'#111111', 'accent-soft':'#444e6b',
      cmp:'#e5c890', 'cmp-soft':'#585556', swap:'#e78284', 'swap-soft':'#584554', done:'#a6d189', 'done-soft':'#4a5755',
      ink:'#f4b8e4', wall:'#a5adce', mud:'#947b5b', bar:'#656a83',
      'hl-k':'#ca9ee6', 'hl-t':'#e5c890', 'hl-s':'#a6d189', 'hl-c':'#838ba7', 'hl-n':'#ef9f76', 'hl-f':'#8caaee', 'hl-a':'#85c1dc' } },
    'catppuccin-macchiato': { name: 'Catppuccin Macchiato', dark: true, v: {
      bg:'#181926', surface:'#24273a', 'surface-2':'#2b2f45', line:'#494d64', fg:'#cad3f5', muted:'#a5adcb',
      accent:'#8aadf4', 'on-accent':'#111111', 'accent-soft':'#3a4463',
      cmp:'#eed49f', 'cmp-soft':'#504d50', swap:'#ed8796', 'swap-soft':'#503c4e', done:'#a6da95', 'done-soft':'#414e4e',
      ink:'#f5bde6', wall:'#a5adcb', mud:'#927a5b', bar:'#5e637b',
      'hl-k':'#c6a0f6', 'hl-t':'#eed49f', 'hl-s':'#a6da95', 'hl-c':'#8087a2', 'hl-n':'#f5a97f', 'hl-f':'#8aadf4', 'hl-a':'#7dc4e4' } },
    'one-dark': { name: 'One Dark', dark: true, v: {
      bg:'#21252b', surface:'#282c34', 'surface-2':'#2c313a', line:'#3e4451', fg:'#b9bfca', muted:'#9299a4',
      accent:'#61afef', 'on-accent':'#111111', 'accent-soft':'#35495d',
      cmp:'#e5c07b', 'cmp-soft':'#524d44', swap:'#e06c75', 'swap-soft':'#503a42', done:'#98c379', 'done-soft':'#414d43',
      ink:'#c678dd', wall:'#9299a4', mud:'#927752', bar:'#585d66',
      'hl-k':'#c678dd', 'hl-t':'#e5c07b', 'hl-s':'#98c379', 'hl-c':'#7f848e', 'hl-n':'#d19a66', 'hl-f':'#61afef', 'hl-a':'#56b6c2' } },
    'monokai': { name: 'Monokai', dark: true, v: {
      bg:'#1e1f1c', surface:'#272822', 'surface-2':'#2f302a', line:'#49483e', fg:'#f8f8f2', muted:'#a59f85',
      accent:'#66d9ef', 'on-accent':'#111111', 'accent-soft':'#354f4f',
      cmp:'#e6db74', 'cmp-soft':'#514f34', swap:'#f92672', 'swap-soft':'#552834', done:'#a6e22e', 'done-soft':'#435125',
      ink:'#ae81ff', wall:'#a59f85', mud:'#927d4b', bar:'#605e4f',
      'hl-k':'#f94b8a', 'hl-t':'#66d9ef', 'hl-s':'#e6db74', 'hl-c':'#8a8575', 'hl-n':'#ae81ff', 'hl-f':'#a6e22e', 'hl-a':'#fd971f' } },
    'github-dark': { name: 'GitHub Dark', dark: true, v: {
      bg:'#010409', surface:'#0d1117', 'surface-2':'#161b22', line:'#30363d', fg:'#e6edf3', muted:'#8d96a0',
      accent:'#4493f8', 'on-accent':'#010409', 'accent-soft':'#192e49',
      cmp:'#d29922', 'cmp-soft':'#382f19', swap:'#f85149', 'swap-soft':'#411f22', done:'#3fb950', 'done-soft':'#183624',
      ink:'#bc8cff', wall:'#8d96a0', mud:'#876837', bar:'#474d55',
      'hl-k':'#ff7b72', 'hl-t':'#ffa657', 'hl-s':'#a5d6ff', 'hl-c':'#8b949e', 'hl-n':'#79c0ff', 'hl-f':'#d2a8ff', 'hl-a':'#7ee787' } },
    'solarized-dark': { name: 'Solarized Dark', dark: true, v: {
      bg:'#00212b', surface:'#002b36', 'surface-2':'#073642', line:'#1d4a55', fg:'#b6c1c1', muted:'#91a0a2',
      accent:'#268bd2', 'on-accent':'#111111', 'accent-soft':'#084058',
      cmp:'#b58900', 'cmp-soft':'#28402a', swap:'#dc322f', 'swap-soft':'#302d34', done:'#859900', 'done-soft':'#1d432a',
      ink:'#d33682', wall:'#91a0a2', mud:'#7d6b37', bar:'#416067',
      'hl-k':'#859900', 'hl-t':'#b58900', 'hl-s':'#2aa198', 'hl-c':'#6c8086', 'hl-n':'#de6ba4', 'hl-f':'#3f99d8', 'hl-a':'#d97b54' } },
    'rose-pine': { name: 'Rosé Pine', dark: true, v: {
      bg:'#191724', surface:'#1f1d2e', 'surface-2':'#26233a', line:'#403d52', fg:'#e0def4', muted:'#908caa',
      accent:'#c4a7e7', 'on-accent':'#111111', 'accent-soft':'#433b57',
      cmp:'#f6c177', 'cmp-soft':'#4e413e', swap:'#eb6f92', 'swap-soft':'#4c2f44', done:'#9ccfd8', 'done-soft':'#3b4453',
      ink:'#ebbcba', wall:'#908caa', mud:'#93744f', bar:'#524f66',
      'hl-k':'#548ba2', 'hl-t':'#9ccfd8', 'hl-s':'#f6c177', 'hl-c':'#77738d', 'hl-n':'#eb6f92', 'hl-f':'#ebbcba', 'hl-a':'#c4a7e7' } },
    'rose-pine-moon': { name: 'Rosé Pine Moon', dark: true, v: {
      bg:'#232136', surface:'#2a273f', 'surface-2':'#312e4a', line:'#44415a', fg:'#e0def4', muted:'#9d99b4',
      accent:'#c4a7e7', 'on-accent':'#111111', 'accent-soft':'#4c4364',
      cmp:'#f6c177', 'cmp-soft':'#57494b', swap:'#eb6f92', 'swap-soft':'#543751', done:'#9ccfd8', 'done-soft':'#434c61',
      ink:'#ea9a97', wall:'#9d99b4', mud:'#967753', bar:'#5e5a74',
      'hl-k':'#559cb9', 'hl-t':'#9ccfd8', 'hl-s':'#f6c177', 'hl-c':'#7f7b94', 'hl-n':'#eb6f92', 'hl-f':'#ea9a97', 'hl-a':'#c4a7e7' } },
    'kanagawa': { name: 'Kanagawa', dark: true, v: {
      bg:'#16161d', surface:'#1f1f28', 'surface-2':'#2a2a37', line:'#363646', fg:'#dcd7ba', muted:'#9c9a8c',
      accent:'#7e9cd8', 'on-accent':'#111111', 'accent-soft':'#343b4f',
      cmp:'#e6c384', 'cmp-soft':'#4b433c', swap:'#e46876', 'swap-soft':'#4a2f39', done:'#98bb6c', 'done-soft':'#3a4137',
      ink:'#957fb8', wall:'#9c9a8c', mud:'#907551', bar:'#575655',
      'hl-k':'#957fb8', 'hl-t':'#7aa89f', 'hl-s':'#98bb6c', 'hl-c':'#7a7a72', 'hl-n':'#d27e99', 'hl-f':'#7e9cd8', 'hl-a':'#ffa066' } },
    'everforest-dark': { name: 'Everforest Dark', dark: true, v: {
      bg:'#272e33', surface:'#2d353b', 'surface-2':'#343f44', line:'#475258', fg:'#dacfb9', muted:'#a3aea6',
      accent:'#7fbbb3', 'on-accent':'#111111', 'accent-soft':'#3f5255',
      cmp:'#dbbc7f', 'cmp-soft':'#53534a', swap:'#e67e80', 'swap-soft':'#56454a', done:'#a7c080', 'done-soft':'#48544a',
      ink:'#d699b6', wall:'#a3aea6', mud:'#917955', bar:'#626b6b',
      'hl-k':'#e88688', 'hl-t':'#dbbc7f', 'hl-s':'#a7c080', 'hl-c':'#859289', 'hl-n':'#d699b6', 'hl-f':'#83c092', 'hl-a':'#e69875' } },
    'ayu-dark': { name: 'Ayu Dark', dark: true, v: {
      bg:'#0b0e14', surface:'#0d1017', 'surface-2':'#131721', line:'#242936', fg:'#bfbdb6', muted:'#8a8986',
      accent:'#e6b450', 'on-accent':'#0b0e14', 'accent-soft':'#3d3424',
      cmp:'#ffb454', 'cmp-soft':'#423424', swap:'#f07178', 'swap-soft':'#3f252c', done:'#aad94c', 'done-soft':'#303c23',
      ink:'#d2a6ff', wall:'#8a8986', mud:'#916e42', bar:'#454649',
      'hl-k':'#ff8f40', 'hl-t':'#59c2ff', 'hl-s':'#aad94c', 'hl-c':'#6c7380', 'hl-n':'#d2a6ff', 'hl-f':'#ffb454', 'hl-a':'#95e6cb' } },
    'ayu-mirage': { name: 'Ayu Mirage', dark: true, v: {
      bg:'#1f2430', surface:'#242936', 'surface-2':'#282e3b', line:'#343b4c', fg:'#cccac2', muted:'#91989f',
      accent:'#ffcc66', 'on-accent':'#111111', 'accent-soft':'#544d41',
      cmp:'#ffd173', 'cmp-soft':'#544e43', swap:'#f28779', 'swap-soft':'#513e45', done:'#d5ff80', 'done-soft':'#4b5846',
      ink:'#dfbfff', wall:'#91989f', mud:'#977b50', bar:'#555b65',
      'hl-k':'#ffad66', 'hl-t':'#73d0ff', 'hl-s':'#d5ff80', 'hl-c':'#6e7c8f', 'hl-n':'#dfbfff', 'hl-f':'#ffd173', 'hl-a':'#95e6cb' } },
    'palenight': { name: 'Palenight', dark: true, v: {
      bg:'#202331', surface:'#292d3e', 'surface-2':'#2f3447', line:'#3a3f58', fg:'#c1c6dc', muted:'#969bb7',
      accent:'#82aaff', 'on-accent':'#111111', 'accent-soft':'#3d4968',
      cmp:'#ffcb6b', 'cmp-soft':'#585048', swap:'#f07178', 'swap-soft':'#553c4b', done:'#c3e88d', 'done-soft':'#4b564f',
      ink:'#c792ea', wall:'#969bb7', mud:'#987a51', bar:'#5a5f74',
      'hl-k':'#c792ea', 'hl-t':'#ffcb6b', 'hl-s':'#c3e88d', 'hl-c':'#797fa1', 'hl-n':'#f78c6c', 'hl-f':'#82aaff', 'hl-a':'#89ddff' } },
    'night-owl': { name: 'Night Owl', dark: true, v: {
      bg:'#010e1a', surface:'#011627', 'surface-2':'#0b2942', line:'#1d3b53', fg:'#d6deeb', muted:'#8fa3b8',
      accent:'#82aaff', 'on-accent':'#010e1a', 'accent-soft':'#1d3757',
      cmp:'#ecc48d', 'cmp-soft':'#353c3d', swap:'#ef5350', 'swap-soft':'#352330', done:'#addb67', 'done-soft':'#274135',
      ink:'#c792ea', wall:'#8fa3b8', mud:'#8a7353', bar:'#415568',
      'hl-k':'#c792ea', 'hl-t':'#ffcb8b', 'hl-s':'#ecc48d', 'hl-c':'#6d8a8a', 'hl-n':'#f78c6c', 'hl-f':'#82aaff', 'hl-a':'#7fdbca' } },
    'synthwave': { name: 'Synthwave ’84', dark: true, v: {
      bg:'#1e1a2e', surface:'#262335', 'surface-2':'#2a2139', line:'#3b3352', fg:'#f4eee4', muted:'#a49cbe',
      accent:'#ff7edb', 'on-accent':'#111111', 'accent-soft':'#56375a',
      cmp:'#fede5d', 'cmp-soft':'#564c3e', swap:'#fe4450', 'swap-soft':'#562a3b', done:'#72f1b8', 'done-soft':'#375052',
      ink:'#36f9f6', wall:'#a49cbe', mud:'#977c4c', bar:'#5f5973',
      'hl-k':'#fede5d', 'hl-t':'#fe4450', 'hl-s':'#ff8b39', 'hl-c':'#848bbd', 'hl-n':'#f97e72', 'hl-f':'#36f9f6', 'hl-a':'#72f1b8' } },
    'nightfox': { name: 'Nightfox', dark: true, v: {
      bg:'#131a24', surface:'#192330', 'surface-2':'#212e3f', line:'#29394f', fg:'#cdcecf', muted:'#8f9bab',
      accent:'#719cd6', 'on-accent':'#111111', 'accent-soft':'#2c3e55',
      cmp:'#dbc074', 'cmp-soft':'#44463f', swap:'#c94f6d', 'swap-soft':'#402d3d', done:'#81b29a', 'done-soft':'#304247',
      ink:'#9d79d6', wall:'#8f9bab', mud:'#8c754f', bar:'#4e5967',
      'hl-k':'#9d79d6', 'hl-t':'#63cdcf', 'hl-s':'#81b29a', 'hl-c':'#738091', 'hl-n':'#f4a261', 'hl-f':'#719cd6', 'hl-a':'#dbc074' } },
    'oxocarbon': { name: 'Oxocarbon', dark: true, v: {
      bg:'#0b0b0b', surface:'#161616', 'surface-2':'#262626', line:'#393939', fg:'#f2f4f8', muted:'#a2a9b0',
      accent:'#78a9ff', 'on-accent':'#0b0b0b', 'accent-soft':'#2c3649',
      cmp:'#f1c21b', 'cmp-soft':'#463c17', swap:'#ee5396', 'swap-soft':'#462332', done:'#42be65', 'done-soft':'#203b27',
      ink:'#be95ff', wall:'#a2a9b0', mud:'#907235', bar:'#55585b',
      'hl-k':'#be95ff', 'hl-t':'#3ddbd9', 'hl-s':'#42be65', 'hl-c':'#6f6f6f', 'hl-n':'#ff7eb6', 'hl-f':'#33b1ff', 'hl-a':'#08bdba' } },
    'horizon': { name: 'Horizon', dark: true, v: {
      bg:'#1a1c23', surface:'#1c1e26', 'surface-2':'#232530', line:'#2e303e', fg:'#d5d8da', muted:'#9da0a2',
      accent:'#e95678', 'on-accent':'#111111', 'accent-soft':'#492a38',
      cmp:'#fab795', 'cmp-soft':'#4d403e', swap:'#f43e5c', 'swap-soft':'#4c2532', done:'#29d398', 'done-soft':'#1f463f',
      ink:'#b877db', wall:'#9da0a2', mud:'#937254', bar:'#56595e',
      'hl-k':'#b877db', 'hl-t':'#fac29a', 'hl-s':'#fab795', 'hl-c':'#6c6f93', 'hl-n':'#f09483', 'hl-f':'#25b2bc', 'hl-a':'#e95678' } },
    'cobalt2': { name: 'Cobalt2', dark: true, v: {
      bg:'#15232d', surface:'#193549', 'surface-2':'#1f4662', line:'#234e6d', fg:'#ffffff', muted:'#aab8c2',
      accent:'#ffc600', 'on-accent':'#111111', 'accent-soft':'#4c5539',
      cmp:'#ff9d00', 'cmp-soft':'#4c4c39', swap:'#ff628c', 'swap-soft':'#4c3f58', done:'#3ad900', 'done-soft':'#205939',
      ink:'#fb94ff', wall:'#aab8c2', mud:'#94723c', bar:'#5a707f',
      'hl-k':'#ff9d00', 'hl-t':'#80ffbb', 'hl-s':'#3ad900', 'hl-c':'#0f8fff', 'hl-n':'#ff7c9f', 'hl-f':'#ffc600', 'hl-a':'#9effff' } },
    'high-contrast-dark': { name: 'High Contrast Dark', dark: true, v: {
      bg:'#000000', surface:'#0a0a0a', 'surface-2':'#161616', line:'#5a5a5a', fg:'#ffffff', muted:'#d0d0d0',
      accent:'#4fc1ff', 'on-accent':'#000000', 'accent-soft':'#193240',
      cmp:'#ffd400', 'cmp-soft':'#403608', swap:'#ff5a5a', 'swap-soft':'#401c1c', done:'#3ff07f', 'done-soft':'#163d24',
      ink:'#ff7bff', wall:'#d0d0d0', mud:'#90732c', bar:'#636363',
      'hl-k':'#c586ff', 'hl-t':'#4ec9b0', 'hl-s':'#ffb27a', 'hl-c':'#b0b0b0', 'hl-n':'#b5f5a5', 'hl-f':'#ffe66d', 'hl-a':'#4fc1ff' } },
    'github-light': { name: 'GitHub Light', dark: false, v: {
      bg:'#eef1f4', surface:'#ffffff', 'surface-2':'#f6f8fa', line:'#d0d7de', fg:'#1f2328', muted:'#59636e',
      accent:'#0969da', 'on-accent':'#ffffff', 'accent-soft':'#cee1f8',
      cmp:'#9a6700', 'cmp-soft':'#ebe1cc', swap:'#cf222e', 'swap-soft':'#f5d3d5', done:'#1a7f37', 'done-soft':'#d1e5d7',
      ink:'#8250df', wall:'#3c434b', mud:'#9e7637', bar:'#a4a9af',
      'hl-k':'#cf222e', 'hl-t':'#953800', 'hl-s':'#0a3069', 'hl-c':'#6e7781', 'hl-n':'#0550ae', 'hl-f':'#8250df', 'hl-a':'#116329' } },
    'one-light': { name: 'One Light', dark: false, v: {
      bg:'#eaeaeb', surface:'#fafafa', 'surface-2':'#f0f0f1', line:'#dbdbdc', fg:'#383a42', muted:'#696c77',
      accent:'#4078f2', 'on-accent':'#111111', 'accent-soft':'#d5e0f8',
      cmp:'#c18401', 'cmp-soft':'#efe2c8', swap:'#e45649', 'swap-soft':'#f6d9d7', done:'#50a14f', 'done-soft':'#d8e8d8',
      ink:'#a626a4', wall:'#51535d', mud:'#aa7e37', bar:'#aaacb2',
      'hl-k':'#a626a4', 'hl-t':'#966701', 'hl-s':'#3f7d3e', 'hl-c':'#858790', 'hl-n':'#986801', 'hl-f':'#386ad5', 'hl-a':'#017cb1' } },
    'gruvbox-light': { name: 'Gruvbox Light', dark: false, v: {
      bg:'#ebdbb2', surface:'#fbf1c7', 'surface-2':'#f2e5bc', line:'#d5c4a1', fg:'#3c3836', muted:'#6e6258',
      accent:'#076678', 'on-accent':'#ffffff', 'accent-soft':'#cad5b7',
      cmp:'#b57614', 'cmp-soft':'#edd8a3', swap:'#9d0006', 'swap-soft':'#e8c1a0', done:'#79740e', 'done-soft':'#e1d8a2',
      ink:'#8f3f71', wall:'#5c544d', mud:'#a67a3d', bar:'#ada28a',
      'hl-k':'#9d0006', 'hl-t':'#966211', 'hl-s':'#726d0d', 'hl-c':'#897b6d', 'hl-n':'#8f3f71', 'hl-f':'#3e7453', 'hl-a':'#af3a03' } },
    'rose-pine-dawn': { name: 'Rosé Pine Dawn', dark: false, v: {
      bg:'#f2e9e1', surface:'#faf4ed', 'surface-2':'#fffaf3', line:'#dfdad9', fg:'#524d72', muted:'#6b6782',
      accent:'#907aa9', 'on-accent':'#111111', 'accent-soft':'#e5dcdf',
      cmp:'#b77b28', 'cmp-soft':'#eddcc6', swap:'#b4637a', 'swap-soft':'#ecd7d6', done:'#56949f', 'done-soft':'#d9e1dd',
      ink:'#be736f', wall:'#686486', mud:'#b68646', bar:'#aba6b2',
      'hl-k':'#286983', 'hl-t':'#477b84', 'hl-s':'#a26d24', 'hl-c':'#8f8a9b', 'hl-n':'#a95d73', 'hl-f':'#a86662', 'hl-a':'#7f6c95' } },
    'kanagawa-lotus': { name: 'Kanagawa Lotus', dark: false, v: {
      bg:'#e5ddb0', surface:'#f2ecbc', 'surface-2':'#ece5b7', line:'#d5cea3', fg:'#464653', muted:'#646156',
      accent:'#4d699b', 'on-accent':'#ffffff', 'accent-soft':'#d1d2b5',
      cmp:'#cc6d00', 'cmp-soft':'#ead396', swap:'#c84053', 'swap-soft':'#eacaa7', done:'#6f894e', 'done-soft':'#d8d8a6',
      ink:'#b35b79', wall:'#636163', mud:'#ad7837', bar:'#a4a084',
      'hl-k':'#624c83', 'hl-t':'#54746e', 'hl-s':'#5c7241', 'hl-c':'#828178', 'hl-n':'#9e516b', 'hl-f':'#4d699b', 'hl-a':'#9f5500' } },
    'everforest-light': { name: 'Everforest Light', dark: false, v: {
      bg:'#efebd4', surface:'#fdf6e3', 'surface-2':'#f4f0d9', line:'#e0dcc7', fg:'#434e54', muted:'#606a5f',
      accent:'#3a94c5', 'on-accent':'#111111', 'accent-soft':'#d6e2dd',
      cmp:'#b98500', 'cmp-soft':'#efdfb6', swap:'#f85552', 'swap-soft':'#fcd6c6', done:'#859701', 'done-soft':'#e5e3b6',
      ink:'#d263af', wall:'#6f7e7a', mud:'#b38737', bar:'#a7a99a',
      'hl-k':'#c24340', 'hl-t':'#916800', 'hl-s':'#687601', 'hl-c':'#828c80', 'hl-n':'#ae5292', 'hl-f':'#298361', 'hl-a':'#b45c1c' } },
    'ayu-light': { name: 'Ayu Light', dark: false, v: {
      bg:'#eef0f2', surface:'#fcfcfc', 'surface-2':'#f3f4f5', line:'#dcdfe3', fg:'#4c5155', muted:'#6a6d71',
      accent:'#d07634', 'on-accent':'#111111', 'accent-soft':'#f3e1d4',
      cmp:'#be7d39', 'cmp-soft':'#f0e3d5', swap:'#e65050', 'swap-soft':'#f8dada', done:'#5a9f37', 'done-soft':'#dce9d5',
      ink:'#a37acc', wall:'#6a6e73', mud:'#b5844b', bar:'#acadb0',
      'hl-k':'#ad622b', 'hl-t':'#2d7cb4', 'hl-s':'#5c7c00', 'hl-c':'#828890', 'hl-n':'#8766a9', 'hl-f':'#996a00', 'hl-a':'#348469' } },
    'nord-light': { name: 'Nord Light', dark: false, v: {
      bg:'#e5e9f0', surface:'#eceff4', 'surface-2':'#e8ecf2', line:'#d8dee9', fg:'#2e3440', muted:'#4c566a',
      accent:'#5e81ac', 'on-accent':'#111111', 'accent-soft':'#d0d9e6',
      cmp:'#a8781c', 'cmp-soft':'#ded7c9', swap:'#bf616a', 'swap-soft':'#e3d3d8', done:'#6c8a4f', 'done-soft':'#d2dbd3',
      ink:'#9a6f93', wall:'#3d4555', mud:'#a27b3f', bar:'#949ba8',
      'hl-k':'#537298', 'hl-t':'#427676', 'hl-s':'#607a46', 'hl-c':'#7b88a1', 'hl-n':'#886282', 'hl-f':'#3b6f8f', 'hl-a':'#a45a3a' } },
    'paper': { name: 'Paper', dark: false, v: {
      bg:'#ede6d6', surface:'#f8f3e8', 'surface-2':'#f1ead9', line:'#ddd3bf', fg:'#3b3226', muted:'#6e6250',
      accent:'#8a5a2b', 'on-accent':'#ffffff', 'accent-soft':'#e2d4c2',
      cmp:'#a66a00', 'cmp-soft':'#e8d8ba', swap:'#b3412f', 'swap-soft':'#eacfc3', done:'#4f7a28', 'done-soft':'#d6dbc2',
      ink:'#8a4f7d', wall:'#554a3b', mud:'#a27737', bar:'#aca394',
      'hl-k':'#7a3e6c', 'hl-t':'#2f6f73', 'hl-s':'#4f7a28', 'hl-c':'#8c8170', 'hl-n':'#a14d2a', 'hl-f':'#2f5e94', 'hl-a':'#9c6400' } },
    'high-contrast-light': { name: 'High Contrast Light', dark: false, v: {
      bg:'#f0f0f0', surface:'#ffffff', 'surface-2':'#f5f5f5', line:'#6b6b6b', fg:'#000000', muted:'#333333',
      accent:'#0047b3', 'on-accent':'#ffffff', 'accent-soft':'#ccdaf0',
      cmp:'#8a5a00', 'cmp-soft':'#e8decc', swap:'#b00020', 'swap-soft':'#efccd2', done:'#006b1f', 'done-soft':'#cce1d2',
      ink:'#8a007a', wall:'#1a1a1a', mud:'#997237', bar:'#8f8f8f',
      'hl-k':'#7a00a8', 'hl-t':'#005f73', 'hl-s':'#8a3000', 'hl-c':'#555555', 'hl-n':'#005a9e', 'hl-f':'#6b2bd6', 'hl-a':'#8a5a00' } },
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

  // text on a coloured background (a pressed button is --ink, a "click again" one --swap): whichever of the theme's background, white or near-black reads best
  const lum = h => { const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const onColor = (t, c) => [t.v.bg, '#ffffff', '#111111'].sort((a, b) => contrast(b, c) - contrast(a, c))[0];
  for (const t of Object.values(THEMES)) for (const k of ['ink', 'swap', 'done', 'cmp']) if (!t.v['on-' + k]) t.v['on-' + k] = onColor(t, t.v[k]);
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
    const ids = Object.keys(THEMES).sort((a, b) => THEMES[a].name.localeCompare(THEMES[b].name));   // by name, so families sit together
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
