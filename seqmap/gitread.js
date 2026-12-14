// What the project's last commit (HEAD) holds, read straight from its .git folder, so the browser can show uncommitted
// changes without git: refs, loose objects and pack files (with their deltas), trees, and the .gitignore rules for new files.
// It works on File System Access directory handles (getDirectoryHandle / getFileHandle / entries) and needs
// DecompressionStream and crypto.subtle, which browsers and Node 18+ have.

const td = new TextDecoder();
async function fileAt(dir, path) {
  try { const parts = path.split('/').filter(Boolean); let d = dir;
    for (const x of parts.slice(0, -1)) d = await d.getDirectoryHandle(x);
    return await (await d.getFileHandle(parts[parts.length - 1])).getFile(); }
  catch (e) { return null; }
}
async function textAt(dir, path) { const f = await fileAt(dir, path); return f ? f.text() : null; }
async function bytesOf(blob) { return new Uint8Array(await blob.arrayBuffer()); }
async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const TYPES = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' };

// a git object's id for these bytes as a blob
export async function blobId(bytes) {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`), all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-1', all)));
}

// a delta (pack types 6 and 7) applied to its base
function applyDelta(base, d) {
  let i = 0; const vint = () => { let v = 0, s = 0, b; do { b = d[i++]; v |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return v; };
  vint(); const out = new Uint8Array(vint()); let o = 0;
  while (i < d.length) { const op = d[i++];
    if (op & 0x80) { let off = 0, size = 0;
      for (let k = 0; k < 4; k++) if (op & (1 << k)) off |= d[i++] << (8 * k);
      for (let k = 0; k < 3; k++) if (op & (16 << k)) size |= d[i++] << (8 * k);
      off >>>= 0; if (!size) size = 0x10000;
      out.set(base.subarray(off, off + size), o); o += size; }
    else if (op) { out.set(d.subarray(i, i + op), o); o += op; i += op; }
    else throw new Error('bad delta'); }
  return out;
}

class Repo {
  constructor(git) { this.git = git; this.packs = null; this.cache = new Map(); }
  async loadPacks() {
    if (this.packs) return this.packs; this.packs = [];
    let dir; try { dir = await (await this.git.getDirectoryHandle('objects')).getDirectoryHandle('pack'); } catch (e) { return this.packs; }
    for await (const [name, h] of dir.entries()) {
      if (h.kind !== 'file' || !name.endsWith('.idx')) continue;
      const pack = await fileAt(dir, name.replace(/\.idx$/, '.pack')); if (!pack) continue;
      const idx = await bytesOf(await h.getFile()), v = new DataView(idx.buffer);
      if (v.getUint32(0) !== 0xff744f63 || v.getUint32(4) !== 2) continue;   // only version 2 indexes (git's default since 2008)
      const n = v.getUint32(8 + 255 * 4), shaAt = 8 + 1024, offAt = shaAt + n * 24, bigAt = offAt + n * 4;
      const offs = new Float64Array(n);
      for (let k = 0; k < n; k++) { const x = v.getUint32(offAt + k * 4); offs[k] = x & 0x80000000 ? Number(v.getBigUint64(bigAt + (x & 0x7fffffff) * 8)) : x; }
      const sorted = Float64Array.from(offs).sort();
      this.packs.push({ idx, v, n, shaAt, offs, sorted, pack, end: pack.size - 20 }); }
    return this.packs;
  }
  findIn(P, sha) {
    const want = sha.match(/../g).map(x => parseInt(x, 16)), first = want[0];
    let lo = first ? P.v.getUint32(8 + (first - 1) * 4) : 0, hi = P.v.getUint32(8 + first * 4) - 1;
    while (lo <= hi) { const mid = (lo + hi) >> 1, at = P.shaAt + mid * 20; let c = 0;
      for (let k = 0; k < 20 && !c; k++) c = P.idx[at + k] - want[k];
      if (!c) return P.offs[mid]; if (c < 0) lo = mid + 1; else hi = mid - 1; }
    return -1;
  }
  async packed(P, off) {
    const key = 'p' + P.offs.length + ':' + off; if (this.cache.has(key)) return this.cache.get(key);
    const head = await bytesOf(P.pack.slice(off, off + 32)); let i = 0, b = head[i++]; const type = (b >> 4) & 7;
    while (b & 0x80) b = head[i++];
    let base = null;
    if (type === 6) { b = head[i++]; let rel = b & 0x7f; while (b & 0x80) { b = head[i++]; rel = ((rel + 1) * 128) + (b & 0x7f); } base = await this.packed(P, off - rel); }
    else if (type === 7) { base = await this.obj(hex(head.subarray(i, i + 20))); i += 20; }
    let lo = 0, hi = P.sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (P.sorted[m] <= off) lo = m + 1; else hi = m; }
    const end = lo < P.sorted.length ? P.sorted[lo] : P.end;
    const data = await inflate(await bytesOf(P.pack.slice(off + i, end)));
    const out = base ? { type: base.type, data: applyDelta(base.data, data) } : { type: TYPES[type], data };
    if (this.cache.size > 400) this.cache.clear();
    this.cache.set(key, out); return out;
  }
  async obj(sha) {
    if (this.cache.has(sha)) return this.cache.get(sha);
    let out = null; const loose = await fileAt(this.git, `objects/${sha.slice(0, 2)}/${sha.slice(2)}`);
    if (loose) { const raw = await inflate(await bytesOf(loose)), z = raw.indexOf(0);
      out = { type: td.decode(raw.subarray(0, z)).split(' ')[0], data: raw.subarray(z + 1) }; }
    else for (const P of await this.loadPacks()) { const off = this.findIn(P, sha); if (off >= 0) { out = await this.packed(P, off); break; } }
    if (!out) throw new Error('object ' + sha + ' not found');
    if (this.cache.size > 400) this.cache.clear();
    this.cache.set(sha, out); return out;
  }
  async head() {
    let t = ((await textAt(this.git, 'HEAD')) || '').trim();
    for (let k = 0; k < 5 && t.startsWith('ref:'); k++) { const ref = t.slice(4).trim(), f = await textAt(this.git, ref);
      if (f) { t = f.trim(); continue; }
      const packed = (await textAt(this.git, 'packed-refs')) || '', line = packed.split('\n').find(l => l.endsWith(' ' + ref));
      if (!line) return null; t = line.split(' ')[0]; }
    return /^[0-9a-f]{40}$/.test(t) ? t : null;
  }
  // every file of a commit: path -> blob id (folders `skip` says so are left out)
  async files(commit, skip) {
    const c = td.decode((await this.obj(commit)).data), tree = /^tree ([0-9a-f]{40})/m.exec(c)[1], out = new Map();
    const walk = async (sha, pre) => { const d = (await this.obj(sha)).data; let i = 0;
      while (i < d.length) { const sp = d.indexOf(32, i), z = d.indexOf(0, sp), mode = td.decode(d.subarray(i, sp)), name = td.decode(d.subarray(sp + 1, z)), id = hex(d.subarray(z + 1, z + 21)); i = z + 21;
        if (mode === '40000') { if (!skip || !skip(name)) await walk(id, pre + name + '/'); }
        else if (mode !== '160000' && mode !== '120000') out.set(pre + name, id); } };   // submodules and symlinks are not files here
    await walk(tree, ''); return out;
  }
  async text(sha) { return td.decode((await this.obj(sha)).data); }
}

// .gitignore: the rules of the root, every folder on the way and .git/info/exclude; the last match wins
function rulesOf(text, base) {
  return String(text || '').split(/\r?\n/).map(l => l.replace(/(?<!\\)\s+$/, '')).filter(l => l && !l.startsWith('#')).map(l => {
    const neg = l.startsWith('!'); if (neg) l = l.slice(1); l = l.replace(/^\\/, '');
    const dirOnly = l.endsWith('/'); if (dirOnly) l = l.slice(0, -1);
    const anchored = l.includes('/'); if (l.startsWith('/')) l = l.slice(1);
    let re = ''; for (let i = 0; i < l.length; i++) { const c = l[i];
      if (c === '*' && l[i + 1] === '*') { if (l[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i++; } }
      else if (c === '*') re += '[^/]*'; else if (c === '?') re += '[^/]'; else if (c === '[') { const j = l.indexOf(']', i); if (j > i) { re += l.slice(i, j + 1).replace(/^\[!/, '[^'); i = j; } else re += '\\['; }
      else re += c.replace(/[.+^${}()|\\]/g, '\\$&'); }
    return { neg, dirOnly, re: new RegExp('^' + (anchored ? base : base + '(?:.*/)?') + re + '$') }; });
}
async function ignorer(root, git) {
  const per = new Map(), exclude = rulesOf(await textAt(git, 'info/exclude'), '');
  const rules = async dir => { if (!per.has(dir)) per.set(dir, rulesOf(await textAt(root, dir + '.gitignore'), dir)); return per.get(dir); };
  const test = async (path, isDir) => { const dirs = [''], parts = path.split('/'); for (let k = 1; k < parts.length; k++) dirs.push(parts.slice(0, k).join('/') + '/');
    let hit = false; for (const r of [exclude, ...await Promise.all(dirs.map(rules))].flat()) if ((!r.dirOnly || isDir) && r.re.test(path)) hit = !r.neg;
    return hit; };
  const cache = new Map();
  return async path => { const parts = path.split('/');
    for (let k = 1; k <= parts.length; k++) { const p = parts.slice(0, k).join('/'), dir = k < parts.length;
      if (!cache.has(p)) cache.set(p, await test(p, dir)); if (cache.get(p)) return true; }   // inside an ignored folder: ignored
    return false; };
}

// The changes since the last commit. files: the project's files as they are now ([{ path, text }]);
// keep(path): which files of the commit could be among them (the same filter the folder was read with), for deletions;
// skip(name): folders that were never read.
// Returns null when there is no readable .git (no repository, a worktree's .git file, or no commit yet), else
// { head, changed: Map(path -> text at HEAD, or null for a new file), deleted: [{ path, text }] }
// Claude Code's personal settings: usually ignored by a global rule the browser cannot read
const LOCAL = /(^|\/)\.claude\/settings\.local\.json$/;
export async function uncommitted(root, files, { keep = () => true, skip = null } = {}) {
  let git; try { git = await root.getDirectoryHandle('.git'); } catch (e) { return null; }
  const R = new Repo(git), head = await R.head(); if (!head) return null;
  const tree = await R.files(head, skip), ignored = await ignorer(root, git), enc = new TextEncoder();
  const changed = new Map(), deleted = [], have = new Set();
  for (const f of files) { have.add(f.path); const id = tree.get(f.path);
    if (!id) { if (!LOCAL.test(f.path) && !await ignored(f.path)) changed.set(f.path, null); continue; }
    if (await blobId(enc.encode(f.text)) === id) continue;
    const old = await R.text(id);
    if (old.replace(/\r\n/g, '\n') !== f.text.replace(/\r\n/g, '\n')) changed.set(f.path, old); }   // only line endings differ: autocrlf, no change
  for (const [path, id] of tree) if (!have.has(path) && keep(path) && !await fileAt(root, path)) deleted.push({ path, text: await R.text(id) });   // still on disk: only not read
  return { head, changed, deleted };
}
