// Review support: which methods, classes and fields a unified diff (GitLab "Plain diff", git diff) touches.
// Line numbers in the diff are matched against the code that was analyzed, which must be the new version (the merge request's source branch).

// -> [{ oldPath, newPath, status, hunks: [{ newStart, lines: [{ t: '+'|'-'|' ', s, n }] }] }]   n: line in the new file (for '-': the new line it sits before)
export function parseDiff(text) {
  const files = []; let f = null, h = null, nNew = 0, nOld = 0, left = 0;   // left: lines the hunk header still promises (old + new side)
  const strip = p => p === '/dev/null' ? null : p.replace(/^"|"$/g, '').replace(/^[ab]\//, '');
  for (const raw of String(text).split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) { f = { oldPath: null, newPath: null, status: 'modified', hunks: [] }; files.push(f); h = null;
      const m = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(raw); if (m) { f.oldPath = m[1]; f.newPath = m[2]; } continue; }
    if (raw.startsWith('--- ') && (!h || !h.open)) { if (!f || f.hunks.length) { f = { oldPath: null, newPath: null, status: 'modified', hunks: [] }; files.push(f); }
      f.oldPath = strip(raw.slice(4).split('\t')[0]); if (f.oldPath == null) f.status = 'added'; h = null; continue; }
    if (raw.startsWith('+++ ') && f && !h) { f.newPath = strip(raw.slice(4).split('\t')[0]); if (f.newPath == null) f.status = 'deleted'; continue; }
    if (!f) continue;
    if (/^new file mode/.test(raw)) { f.status = 'added'; continue; }
    if (/^deleted file mode/.test(raw)) { f.status = 'deleted'; continue; }
    if (/^rename to /.test(raw)) { f.newPath = raw.slice(10); if (f.status === 'modified') f.status = 'renamed'; continue; }
    if (/^rename from /.test(raw)) { f.oldPath = raw.slice(12); continue; }
    const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hm) { h = { newStart: +hm[3], oldStart: +hm[1], lines: [], open: true }; f.hunks.push(h); nNew = +hm[3]; nOld = +hm[1]; left = (hm[2] == null ? 1 : +hm[2]) + (hm[4] == null ? 1 : +hm[4]); continue; }
    if (!h) continue;
    const c = raw[0];
    // an empty line is a blank context line only while the header still promises lines (editors strip the space); else the text just ended
    if (c === '+') { h.lines.push({ t: '+', s: raw.slice(1), n: nNew++ }); left--; }
    else if (c === '-') { h.lines.push({ t: '-', s: raw.slice(1), n: nNew, o: nOld++ }); left--; }
    else if (c === ' ' || (raw === '' && left > 0)) { h.lines.push({ t: ' ', s: raw.slice(1), n: nNew++, o: nOld++ }); left -= 2; }
    else if (raw === '') continue;
    else if (c === '\\') continue;                       // "\ No newline at end of file"
    else h.open = false;
  }
  for (const x of files) { if (!x.newPath) x.newPath = x.oldPath; if (!x.oldPath) x.oldPath = x.newPath; for (const hh of x.hunks) delete hh.open; }
  return files.filter(x => x.newPath);
}

// a removed line that declared a field or a method (to report what disappeared)
const FIELD_JAVA = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:private|protected|public|static|final|transient|volatile)\s+)+([\w$.<>\[\], ?]+?)\s+([\w$]+)\s*(?:=[^;]*)?;\s*$/;
const FIELD_KT = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:private|protected|public|internal|override|lateinit|open|const)\s+)*(?:val|var)\s+([\w$]+)\s*:\s*([^=,{]+?)\s*(?:=.*)?,?\s*$/;
const METHOD_JAVA = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|static|final|abstract|synchronized|default|native)\s+)*(?:<[^>]+>\s+)?[\w$.<>\[\], ?]+\s+([\w$]+)\s*\([^;]*$/;
const METHOD_KT = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|internal|override|open|suspend|inline|operator|infix)\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w$.]+\.)?([\w$]+)\s*\(/;
const NOT_A_METHOD = /^(if|for|while|switch|catch|return|new|throw|else|synchronized)$/;

// -> changes: { methods: Map(id -> 'added'|'changed'), types: Map(fqn -> 'added'|'changed'), fields: Map(fqn -> Map(name -> 'added'|'changed')),
//               removedFields: Map(fqn -> [{ n, type }]), removedMethods: [display], files: {...}, mismatched, hunks }
export function diffChanges(graph, codeFiles, diffFiles) {
  const text = new Map(codeFiles.map(f => [f.path, f.text.split(/\r?\n/)]));
  const paths = [...text.keys()];
  // the diff has paths from the repository root; the analyzed folder may be a subfolder (or the other way round)
  const match = p => { let best = null; for (const q of paths) if (q === p || p.endsWith('/' + q) || q.endsWith('/' + p)) if (!best || q.length > best.length) best = q; return best; };
  const out = { methods: new Map(), types: new Map(), fields: new Map(), removedFields: new Map(), removedMethods: [],
    files: { code: [], other: [], deleted: [], unmatched: [] }, mismatched: 0, hunks: 0,
    lines: new Map() };   // path -> { added: Set(line), removedBefore: Set(line) } (for statement-level marks)
  const typesIn = new Map(); for (const t of graph.types.values()) if (t.file && !t.facade) { if (!typesIn.has(t.file.path)) typesIn.set(t.file.path, []); typesIn.get(t.file.path).push(t); }
  const fnsIn = new Map(); for (const m of graph.methods.values()) if (!m.external && m.fn && m.fn.endLine) { const p = m.owner.file && m.owner.file.path; if (!p) continue; if (!fnsIn.has(p)) fnsIn.set(p, []); fnsIn.get(p).push(m); }
  for (const f of diffFiles) {
    const isCode = /\.(java|kt|py)$/.test(f.newPath);
    if (!isCode) { out.files.other.push(f.newPath); continue; }
    if (f.status === 'deleted') { out.files.deleted.push(f.oldPath); continue; }
    const p = match(f.newPath); if (!p) { out.files.unmatched.push(f.newPath); continue; }
    out.files.code.push(p);
    // check that the folder is the version the diff leads to
    const L = text.get(p);
    for (const h of f.hunks) { out.hunks++; if (h.lines.some(l => l.t !== '-' && (L[l.n - 1] ?? '').trimEnd() !== l.s.trimEnd())) out.mismatched++; }
    const added = new Set(), removedAt = [];
    for (const h of f.hunks) for (const l of h.lines) { if (l.t === '+') added.add(l.n); else if (l.t === '-') removedAt.push(l); }
    // a run of + lines next to - lines rewrote something (changed); + lines alone are new; - lines keep their text
    const kinds = new Map(), removed = new Map(), removedNo = new Map();
    for (const h of f.hunks) { let i = 0; const L2 = h.lines;
      while (i < L2.length) { if (L2[i].t === ' ') { i++; continue; }
        let j = i; while (j < L2.length && L2[j].t !== ' ') j++;
        const blk = L2.slice(i, j), minus = blk.filter(l => l.t === '-'), plus = blk.filter(l => l.t === '+');
        for (const l of plus) kinds.set(l.n, minus.length ? 'changed' : 'added');
        if (minus.length) { const at = plus.length ? plus[0].n : minus[0].n; removed.set(at, [...(removed.get(at) || []), ...minus.map(l => l.s)]); removedNo.set(at, [...(removedNo.get(at) || []), ...minus.map(l => l.o)]); }
        i = j; } }
    // old line of an unchanged new line: inside a hunk from its context, outside shifted by what the hunks above added and removed
    const hk = f.hunks.map(h => ({ n0: h.newStart, n1: h.newStart + h.lines.filter(l => l.t !== '-').length - 1, shift: h.lines.filter(l => l.t === '-').length - h.lines.filter(l => l.t === '+').length, ctx: new Map(h.lines.filter(l => l.t === ' ').map(l => [l.n, l.o])) }));
    const oldOf = n => { let sh = 0; for (const h of hk) { if (n > h.n1) sh += h.shift; else if (n >= h.n0) return h.ctx.get(n) ?? null; } return n + sh; };
    out.lines.set(p, { added, removedBefore: new Set(removedAt.map(r => r.n)), kinds, removed, removedNo, oldOf });
    const within = (a, b) => { for (let i = a; i <= b; i++) if (added.has(i)) return true; return removedAt.some(r => r.n > a && r.n <= b); };
    const allNew = (a, b) => { for (let i = a; i <= b; i++) if (!added.has(i)) return false; return true; };
    const fns = fnsIn.get(p) || [];
    for (const m of fns) { const a = m.fn.line, b = m.fn.endLine; if (allNew(a, b)) out.methods.set(m.id, 'added'); else if (within(a, b)) out.methods.set(m.id, 'changed'); }
    for (const t of typesIn.get(p) || []) {
      const a = t.decl.line, b = t.decl.endLine || a;
      if (allNew(a, b)) { out.types.set(t.fqn, 'added'); continue; }
      // structure: changed lines of the type that are not inside one of its methods or nested types
      const own = n => n >= a && n <= b && !t.methods.some(m => m.fn && n >= m.fn.line && n <= m.fn.endLine) && ![...t.nested.values()].some(x => n >= x.decl.line && n <= (x.decl.endLine || x.decl.line));
      const fieldMap = new Map();
      for (const f2 of t.fields.values()) { if (!f2.line) continue; if (allNew(f2.line, f2.endLine || f2.line)) fieldMap.set(f2.n, 'added'); else if (within(f2.line - 1, f2.endLine || f2.line)) fieldMap.set(f2.n, 'changed'); }
      if (fieldMap.size) out.fields.set(t.fqn, fieldMap);
      const removed = removedAt.filter(r => own(r.n) || (r.n === b + 1 && own(b)));
      for (const r of removed) {
        let m = FIELD_JAVA.exec(r.s); if (m && !/\(/.test(m[1])) { if (!t.fields.has(m[2])) push(out.removedFields, t.fqn, { n: m[2], type: m[1].trim() }); continue; }
        m = FIELD_KT.exec(r.s); if (m) { if (!t.fields.has(m[1])) push(out.removedFields, t.fqn, { n: m[1], type: m[2].trim() }); continue; }
        m = METHOD_KT.exec(r.s) || METHOD_JAVA.exec(r.s);
        // (a constructor carries the class name; a changed one is not a removed one)
        if (m && !NOT_A_METHOD.test(m[1]) && m[1] !== t.simple && !t.methods.some(x => x.name === m[1])) out.removedMethods.push(`${t.name}.${m[1]}()`);
      }
      if ([...added].some(own) || removed.length || fieldMap.size) out.types.set(t.fqn, 'changed');
    }
  }
  out.removedMethods = [...new Set(out.removedMethods)];
  return out;
}
const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); if (!map.get(k).some(x => x.n === v.n)) map.get(k).push(v); };

// what a type looks like in the diff: 'added', 'changed' (its own lines or one of its methods), or null
export function typeChange(changes, graph, fqn) {
  if (!changes) return null;
  const own = changes.types.get(fqn); if (own === 'added') return 'added';
  const t = graph.types.get(fqn);
  if (own || (t && t.methods.some(m => changes.methods.has(m.id)))) return 'changed';
  return null;
}

// entry points whose calls reach a change: walk callers up from every changed method
// -> [{ id, display, sig, role, reaches: n changed methods, changed: own change }]
export function affectedEntries(graph, changes, roleOf, { max = 40 } = {}) {
  const callers = new Map();
  for (const [from, es] of graph.edges) for (const e of es) for (const t of e.targets) { if (!callers.has(t.id)) callers.set(t.id, new Set()); callers.get(t.id).add(from); }
  const reach = new Map();   // root -> set of changed methods it reaches
  for (const id of changes.methods.keys()) {
    const seen = new Set([id]), q = [id];
    while (q.length) { const x = q.shift(), cs = callers.get(x);
      if (!cs || !cs.size || (roleOf(graph.methods.get(x).owner.fqn) === 'controller' && x !== id)) { if (!reach.has(x)) reach.set(x, new Set()); reach.get(x).add(id); if (!cs || !cs.size) continue; }
      for (const c of cs) if (!seen.has(c)) { seen.add(c); q.push(c); } }
  }
  const ORDER = { controller: 0, integration: 1, service: 2 };
  return [...reach.entries()].map(([id, set]) => { const m = graph.methods.get(id);
    return { id, display: m.display, sig: m.sig, role: roleOf(m.owner.fqn), reaches: set.size, changed: changes.methods.get(id) || null }; })
    .sort((a, b) => (ORDER[a.role] ?? 3) - (ORDER[b.role] ?? 3) || b.reaches - a.reaches || a.display.localeCompare(b.display)).slice(0, max);
}
