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
    headSha: (mr.diff_refs && mr.diff_refs.head_sha) || mr.sha || '', files: entries.length, skipped, label: `!${r.iid} ${mr.title || ''}`.trim() };
}

async function github(r, token, fetchFn) {
  const base = `${r.origin}/repos/${r.project}/pulls/${r.iid}`;
  const H = { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const pr = await (await call(fetchFn, base, H, 'Pull request')).json();
  const text = await (await call(fetchFn, base, { ...H, Accept: 'application/vnd.github.diff' }, 'Pull request diff')).text();
  return { text, title: pr.title, sourceBranch: pr.head && pr.head.ref, targetBranch: pr.base && pr.base.ref, headSha: pr.head && pr.head.sha || '',
    files: pr.changed_files, skipped: [], label: `#${r.iid} ${pr.title || ''}`.trim() };
}
