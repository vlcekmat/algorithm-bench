// Merge request / pull request links -> a unified diff, through the GitLab or GitHub API.
// Works in the browser (GitLab and GitHub APIs allow cross-origin requests) and in Node 18+ (global fetch).
//
//   https://gitlab.com/group/sub/project/-/merge_requests/123   (any GitLab host, also self-managed)
//   https://github.com/owner/repo/pull/45
//
// A private project needs a token: GitLab personal access token with read_api, GitHub token with repo read access.

export function parseReviewUrl(url) {
  let u; try { u = new URL(String(url).trim()); } catch { return null; }
  const path = u.pathname.replace(/\/+$/, '');
  let m = /^\/(.+?)\/(?:-\/)?merge_requests\/(\d+)/.exec(path);
  if (m) return { kind: 'gitlab', origin: u.origin, project: m[1], iid: +m[2], host: u.host };
  m = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(path);
  if (m && /(^|\.)github\.com$/.test(u.hostname)) return { kind: 'github', origin: 'https://api.github.com', project: m[1] + '/' + m[2], iid: +m[3], host: u.host };
  return null;
}

// -> { text, title, sourceBranch, targetBranch, headSha, files, skipped: [paths without a diff], label }
export async function fetchReviewDiff(url, { token = '', fetchFn = globalThis.fetch } = {}) {
  const r = parseReviewUrl(url);
  if (!r) throw new Error('Not a merge request link. Expected https://<gitlab host>/<group>/<project>/-/merge_requests/<number> or https://github.com/<owner>/<repo>/pull/<number>.');
  return r.kind === 'gitlab' ? gitlab(r, token, fetchFn) : github(r, token, fetchFn);
}

async function call(fetchFn, url, headers, what) {
  let res;
  try { res = await fetchFn(url, { headers }); }
  catch (e) { throw new Error(`Could not reach ${new URL(url).host} (${e.message || 'network error'}). In the browser this also happens when the server does not allow cross-origin requests; then save the Plain diff instead, or use the command line.`); }
  if (res.status === 401 || res.status === 403) throw new Error(`${what}: access denied (${res.status}). A private project needs an access token${/gitlab|api\/v4/.test(url) ? ' (GitLab: personal access token with the read_api scope)' : ' (GitHub: a token that can read the repository)'}.`);
  if (res.status === 404) throw new Error(`${what}: not found (404). Check the link; a private project also answers 404 without a token.`);
  if (!res.ok) throw new Error(`${what}: the server answered ${res.status}.`);
  return res;
}

async function gitlab(r, token, fetchFn) {
  const base = `${r.origin}/api/v4/projects/${encodeURIComponent(r.project)}/merge_requests/${r.iid}`;
  const H = token ? { 'PRIVATE-TOKEN': token } : {};
  const mr = await (await call(fetchFn, base, H, 'Merge request')).json();
  // the diffs, page by page (GitLab 15.7+); older servers only have /changes
  let entries = [];
  try {
    for (let page = 1; page <= 50; page++) {
      const res = await call(fetchFn, `${base}/diffs?per_page=100&page=${page}`, H, 'Merge request diffs');
      const list = await res.json(); entries.push(...list);
      const next = res.headers.get('x-next-page');
      if (!list.length || (next !== null ? !next : list.length < 100)) break;
    }
  } catch (e) {
    if (!/not found/.test(e.message)) throw e;
    entries = (await (await call(fetchFn, `${base}/changes`, H, 'Merge request changes')).json()).changes || [];
  }
  const out = [], skipped = [];
  for (const d of entries) {
    const oldP = d.old_path, newP = d.new_path;
    if (!d.diff && (d.too_large || d.collapsed || d.generated_file)) { skipped.push(newP); continue; }
    out.push(`diff --git a/${oldP} b/${newP}`);
    if (d.new_file) out.push('new file mode 100644');
    if (d.deleted_file) out.push('deleted file mode 100644');
    if (d.renamed_file) out.push(`rename from ${oldP}`, `rename to ${newP}`);
    out.push(`--- ${d.new_file ? '/dev/null' : 'a/' + oldP}`, `+++ ${d.deleted_file ? '/dev/null' : 'b/' + newP}`);
    if (d.diff) out.push(d.diff.replace(/\n$/, ''));
  }
  return { text: out.join('\n') + '\n', title: mr.title, sourceBranch: mr.source_branch, targetBranch: mr.target_branch,
    headSha: (mr.diff_refs && mr.diff_refs.head_sha) || mr.sha || '', files: entries.length, skipped, label: `!${r.iid} ${mr.title || ''}`.trim(),
    info: { ref: '!' + r.iid, title: mr.title || '', author: mr.author && (mr.author.name || mr.author.username) || '', state: mr.draft || mr.work_in_progress ? 'draft' : mr.state || '',
      description: mr.description || '', url: mr.web_url || '', created: mr.created_at || '', labels: mr.labels || [], reviewers: (mr.reviewers || []).map(x => x.name || x.username),
      votes: { up: mr.upvotes || 0, down: mr.downvotes || 0 }, source: mr.source_branch, target: mr.target_branch } };
}

async function github(r, token, fetchFn) {
  const base = `${r.origin}/repos/${r.project}/pulls/${r.iid}`;
  const H = { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const pr = await (await call(fetchFn, base, H, 'Pull request')).json();
  const text = await (await call(fetchFn, base, { ...H, Accept: 'application/vnd.github.diff' }, 'Pull request diff')).text();
  return { text, title: pr.title, sourceBranch: pr.head && pr.head.ref, targetBranch: pr.base && pr.base.ref, headSha: pr.head && pr.head.sha || '',
    files: pr.changed_files, skipped: [], label: `#${r.iid} ${pr.title || ''}`.trim(),
    info: { ref: '#' + r.iid, title: pr.title || '', author: pr.user && pr.user.login || '', state: pr.draft ? 'draft' : pr.merged_at ? 'merged' : pr.state || '',
      description: pr.body || '', url: pr.html_url || '', created: pr.created_at || '', labels: (pr.labels || []).map(l => l.name), reviewers: (pr.requested_reviewers || []).map(x => x.login),
      votes: null, source: pr.head && pr.head.ref, target: pr.base && pr.base.ref } };
}

// ---- the code itself, at the merge request's head commit (so the analysis matches the diff exactly) ----
// want(path): which files to keep (e.g. .java / .kt outside test folders)
// -> { files: [{ path, text }], root: project name, via: 'archive' | 'files' }
export async function fetchReviewSource(url, { token = '', sha, want = () => true, onProgress = () => {}, fetchFn = globalThis.fetch } = {}) {
  const r = parseReviewUrl(url); if (!r) throw new Error('Not a merge request link.');
  return fetchCode(r, { token, sha, want, onProgress, fetchFn });
}
// the files of a project at one commit (r: { kind, origin, project }); sub: only this folder
async function fetchCode(r, { token = '', sha, want = () => true, sub = '', maxFiles = Infinity, onProgress = () => {}, fetchFn = globalThis.fetch }) {
  const tooMany = n => { if (n > maxFiles) throw new Error(`${n} code files would be read one by one, more than ${maxFiles}. Link one folder instead (…/-/tree/<branch>/<folder> on GitLab, …/tree/<branch>/<folder> on GitHub), or clone it and use Project folder.`); };
  const root = r.project.split('/').pop();
  if (sub) { const w0 = want, pre = sub.replace(/\/+$/, '') + '/'; want = p => p.startsWith(pre) && w0(p); }
  if (r.kind === 'gitlab') {
    const base = `${r.origin}/api/v4/projects/${encodeURIComponent(r.project)}/repository`, H = token ? { 'PRIVATE-TOKEN': token } : {};
    // one request: the whole tree as .tar.gz; if the server refuses (rate limit, size), file by file
    try {
      onProgress('Downloading the code archive...');
      const res = await call(fetchFn, `${base}/archive.tar.gz?sha=${encodeURIComponent(sha)}${sub ? '&path=' + encodeURIComponent(sub) : ''}`, H, 'Code archive');
      const files = untar(await gunzip(res), want);
      return { files, root, via: 'archive' };
    } catch (e) { if (/access denied|not found/.test(e.message) && !/archive/i.test(e.message)) throw e; onProgress('The archive did not work (' + e.message.split('.')[0] + '); reading file by file...'); }
    const paths = [];
    let next = `${base}/tree?ref=${encodeURIComponent(sha)}&recursive=true&per_page=100&pagination=keyset`;
    for (let guard = 0; next && guard < 400; guard++) {
      const res = await call(fetchFn, next, H, 'File list');
      for (const x of await res.json()) if (x.type === 'blob' && want(x.path)) paths.push(x.path);
      const link = res.headers.get('link') || ''; const m = /<([^>]+)>;\s*rel="next"/.exec(link); next = m ? m[1] : null;
    }
    tooMany(paths.length);
    const files = await pool(paths, 8, async (p, i) => { if (i % 20 === 0) onProgress(`Reading ${i} / ${paths.length} files...`);
      return { path: p, text: await (await call(fetchFn, `${base}/files/${encodeURIComponent(p)}/raw?ref=${encodeURIComponent(sha)}`, H, p)).text() }; });
    return { files, root, via: 'files' };
  }
  // GitHub: the tree, then each file (raw.githubusercontent for public, the contents API with a token)
  const H = { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const tree = await (await call(fetchFn, `${r.origin}/repos/${r.project}/git/trees/${sha}?recursive=1`, H, 'File list')).json();
  const paths = (tree.tree || []).filter(x => x.type === 'blob' && want(x.path)).map(x => x.path); tooMany(paths.length);
  const files = await pool(paths, 8, async (p, i) => { if (i % 20 === 0) onProgress(`Reading ${i} / ${paths.length} files...`);
    const u = token ? `${r.origin}/repos/${r.project}/contents/${p.split('/').map(encodeURIComponent).join('/')}?ref=${sha}` : `https://raw.githubusercontent.com/${r.project}/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`;
    return { path: p, text: await (await call(fetchFn, u, token ? { ...H, Accept: 'application/vnd.github.raw' } : {}, p)).text() }; });
  return { files, root, via: 'files' };
}

// ---- a repository link: the whole project (or one folder of it) at a branch, tag or commit, without cloning ----
//   https://gitlab.com/group/sub/project                      (any GitLab host; the default branch)
//   https://gitlab.example.com/group/project/-/tree/develop/src/app   (a branch and a folder)
//   https://github.com/owner/repo, https://github.com/owner/repo/tree/main/packages/web
//   git@gitlab.example.com:group/project.git, https://host/group/project.git
// A ref with slashes (feature/login) is found by asking the server which prefix of the path is a branch.
export function parseRepoUrl(url) {
  let t = String(url || '').trim(); if (!t) return null;
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/.exec(t); if (ssh) t = `https://${ssh[1]}/${ssh[2]}`;
  if (!/^https?:\/\//.test(t)) t = 'https://' + t;
  let u; try { u = new URL(t); } catch { return null; }
  if (parseReviewUrl(u.href)) return null;
  const path = decodeURIComponent(u.pathname).replace(/\/+$/, '').replace(/\.git$/, '');
  const parts = path.split('/').filter(Boolean);
  if (/(^|\.)github\.com$/.test(u.hostname)) {
    if (parts.length < 2) return null;
    const rest = parts.slice(2); const tree = (rest[0] === 'tree' || rest[0] === 'blob') ? rest.slice(1) : [];
    return { kind: 'github', origin: 'https://api.github.com', web: `https://github.com/${parts[0]}/${parts[1]}`, project: parts[0] + '/' + parts[1], host: u.host, refPath: tree.join('/') };
  }
  const dash = parts.indexOf('-');
  const proj = dash >= 0 ? parts.slice(0, dash) : parts; if (proj.length < 2) return null;
  const after = dash >= 0 ? parts.slice(dash + 1) : [];
  const refPath = (after[0] === 'tree' || after[0] === 'blob') ? after.slice(1).join('/') : '';
  if (dash >= 0 && !refPath && after.length) return null;   // /-/issues, /-/pipelines...: not a place in the code
  return { kind: 'gitlab', origin: u.origin, web: u.origin + '/' + proj.join('/'), project: proj.join('/'), host: u.host, refPath };
}
// -> { files, root, ref, sha, sub, label, via }
export async function fetchRepoSource(url, { token = '', want = () => true, maxFiles = 3000, onProgress = () => {}, fetchFn = globalThis.fetch } = {}) {
  const r = parseRepoUrl(url); if (!r) throw new Error('Not a repository link.');
  const gl = r.kind === 'gitlab', H = gl ? (token ? { 'PRIVATE-TOKEN': token } : {}) : { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const api = gl ? `${r.origin}/api/v4/projects/${encodeURIComponent(r.project)}` : `${r.origin}/repos/${r.project}`;
  onProgress('Finding the project...');
  const commit = async ref => { const res = await fetchFn(gl ? `${api}/repository/commits/${encodeURIComponent(ref)}` : `${api}/commits/${encodeURIComponent(ref)}`, { headers: H }).catch(() => null);
    if (!res || !res.ok) return null; const j = await res.json(); return gl ? j.id : j.sha; };
  let ref = '', sha = null, sub = '';
  if (r.refPath) {   // the longest prefix that is a branch, tag or commit; the rest is the folder
    const seg = r.refPath.split('/');
    for (let i = Math.min(seg.length, 6); i >= 1 && !sha; i--) { const c = seg.slice(0, i).join('/'); sha = await commit(c); if (sha) { ref = c; sub = seg.slice(i).join('/'); } }
    if (!sha) { await call(fetchFn, api, H, 'Project'); throw new Error(`No branch, tag or commit named ${seg[0]} in ${r.project}.`); }
  } else {
    const info = await (await call(fetchFn, api, H, 'Project')).json();
    ref = info.default_branch; if (!ref) throw new Error(`${r.project} has no code yet (no default branch).`);
    sha = await commit(ref); if (!sha) throw new Error(`Could not read the branch ${ref} of ${r.project}.`);
  }
  // a link to one file (/-/blob/main/src/x.ts): its folder
  if (sub && /\.[\w]+$/.test(sub) && /\/blob\//.test(url)) sub = sub.split('/').slice(0, -1).join('/');
  const got = await fetchCode(r, { token, sha, want, sub, maxFiles, onProgress, fetchFn });
  const root = r.project.split('/').pop() + (sub ? '/' + sub : '');
  return { ...got, root, ref, sha, sub, project: r.project, web: r.web, label: `${r.project}${sub ? '/' + sub : ''} @ ${ref}${ref === sha ? '' : ' (' + sha.slice(0, 8) + ')'}` };
}

async function pool(items, n, fn) { const out = new Array(items.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); } }));
  return out; }
async function gunzip(res) {
  if (typeof DecompressionStream === 'undefined') throw new Error('this runtime cannot unpack .tar.gz');
  return new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
// a tar archive -> its files (GitLab puts everything under "<project>-<sha>/": that folder is dropped)
function untar(buf, want) {
  const dec = new TextDecoder(), out = []; let off = 0, longName = null, paxPath = null;
  const str = (a, b) => dec.decode(buf.subarray(a, b)).replace(/\0.*$/s, '');
  while (off + 512 <= buf.length) {
    if (buf[off] === 0) break;
    const name = str(off, off + 100), size = parseInt(str(off + 124, off + 136).trim() || '0', 8), type = String.fromCharCode(buf[off + 156] || 48), prefix = str(off + 345, off + 500);
    const body = off + 512, data = buf.subarray(body, body + size);
    if (type === 'L') longName = dec.decode(data).replace(/\0.*$/s, '');
    else if (type === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(dec.decode(data)); paxPath = m ? m[1] : null; }
    else if (type === '0' || type === '\0' || type === '7') {
      let p = paxPath || longName || (prefix ? prefix + '/' + name : name); longName = paxPath = null;
      p = p.replace(/^[^/]+\//, '');
      if (p && want(p)) out.push({ path: p, text: dec.decode(data) });
    } else if (type !== 'g') { longName = paxPath = null; }
    off = body + Math.ceil(size / 512) * 512;
  }
  return out;
}

// ---- the conversation: comment threads, those on a line carry where (path, line in the new file, or old_line for removed code) ----
// -> [{ path, line, oldLine, resolved, general, verdict, notes: [{ author, body, at }] }]
export async function fetchReviewComments(url, { token = '', fetchFn = globalThis.fetch } = {}) {
  const r = parseReviewUrl(url); if (!r) throw new Error('Not a merge request link.');
  if (r.kind === 'gitlab') {
    const base = `${r.origin}/api/v4/projects/${encodeURIComponent(r.project)}/merge_requests/${r.iid}/discussions`, H = token ? { 'PRIVATE-TOKEN': token } : {};
    const all = [];
    for (let page = 1; page <= 20; page++) { const res = await call(fetchFn, `${base}?per_page=100&page=${page}`, H, 'Comments'); const l = await res.json(); all.push(...l);
      const next = res.headers.get('x-next-page'); if (!l.length || (next !== null ? !next : l.length < 100)) break; }
    const out = [];
    for (const d of all) { const notes = (d.notes || []).filter(n => !n.system); if (!notes.length) continue;
      const pos = notes[0].position || null;
      out.push({ path: pos ? pos.new_path || pos.old_path : null, line: pos ? pos.new_line || null : null, oldLine: pos ? pos.old_line || null : null,
        resolved: notes.some(n => n.resolvable) ? notes.every(n => !n.resolvable || n.resolved) : null, general: !pos,
        notes: notes.map(n => ({ author: n.author && (n.author.name || n.author.username) || '', body: n.body || '', at: n.created_at || '' })) }); }
    return out;
  }
  const H = { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const get = async (u, what) => { const all = []; for (let page = 1; page <= 10; page++) { const l = await (await call(fetchFn, `${u}?per_page=100&page=${page}`, H, what)).json(); all.push(...l); if (l.length < 100) break; } return all; };
  const [rc, ic, rv] = await Promise.all([get(`${r.origin}/repos/${r.project}/pulls/${r.iid}/comments`, 'Review comments'), get(`${r.origin}/repos/${r.project}/issues/${r.iid}/comments`, 'Comments'), get(`${r.origin}/repos/${r.project}/pulls/${r.iid}/reviews`, 'Reviews')]);
  const out = [], byId = new Map();
  for (const c of rc) { const n = { author: c.user && c.user.login || '', body: c.body || '', at: c.created_at || '' };
    if (c.in_reply_to_id && byId.has(c.in_reply_to_id)) { byId.get(c.in_reply_to_id).notes.push(n); byId.set(c.id, byId.get(c.in_reply_to_id)); continue; }
    const t = { path: c.path, line: c.side === 'LEFT' ? null : c.line || null, oldLine: c.side === 'LEFT' ? c.line || c.original_line : null, resolved: null, general: false, notes: [n] }; out.push(t); byId.set(c.id, t); }
  for (const v of rv) if (v.body || v.state === 'APPROVED' || v.state === 'CHANGES_REQUESTED')
    out.push({ path: null, line: null, oldLine: null, resolved: null, general: true, verdict: v.state === 'APPROVED' ? 'approved' : v.state === 'CHANGES_REQUESTED' ? 'changes requested' : null,
      notes: [{ author: v.user && v.user.login || '', body: v.body || '', at: v.submitted_at || '' }] });
  for (const c of ic) out.push({ path: null, line: null, oldLine: null, resolved: null, general: true, notes: [{ author: c.user && c.user.login || '', body: c.body || '', at: c.created_at || '' }] });
  return out;
}
