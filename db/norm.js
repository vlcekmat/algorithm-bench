// Relational design with functional dependencies: attribute closure, candidate keys, minimal cover,
// normal forms (2NF, 3NF, BCNF), BCNF decomposition, 3NF synthesis, dependency preservation and the
// lossless-join test (chase). Every algorithm returns its steps so the page can show the working.
//
// Input text:
//   R(A, B, C, D)          -- optional: the relation and its attributes
//   A B -> C               -- one dependency per line (or separated by ;)
//   C -> D
//   check A -> D           -- optional: is it implied?
//   closure A B            -- optional: show this closure
//   decompose (A,B,C), (C,D)  -- optional: test this decomposition

export class NormError extends Error {}
const fail = m => { throw new NormError(m); };

const setOf = a => new Set(a);
const sorted = (s, order) => [...s].sort((x, y) => order.indexOf(x) - order.indexOf(y));
export const fmtSet = (s, order) => { const a = order ? sorted(s, order) : [...s]; return a.every(x => x.length === 1) ? a.join('') || '∅' : a.join(', ') || '∅'; };
const sub = (a, b) => { for (const x of a) if (!b.has(x)) return false; return true; };
const same = (a, b) => a.size === b.size && sub(a, b);
const fdStr = (f, o) => `${fmtSet(f.l, o)} → ${fmtSet(f.r, o)}`;

export function parse(text) {
  let name = 'R', attrs = null; const fds = [], checks = [], closures = []; let decomposition = null;
  const lines = text.split(/\n|;/).map(l => l.replace(/(--|#|\/\/).*$/, '').trim()).filter(Boolean);
  const single = () => attrs && attrs.every(a => a.length === 1);
  const list = s => { s = s.trim(); if (!s || s === '∅' || s === '{}') return [];
    if (/[,\s]/.test(s)) return s.split(/[\s,{}]+/).filter(Boolean);
    if ((attrs ? single() : true) && /^[A-Za-z]+$/.test(s) && (!attrs || [...s].every(c => attrs.includes(c)))) return [...s];
    return [s]; };
  for (const line of lines) {
    let m;
    if ((m = /^(\w+)\s*\(([^)]*)\)\s*$/.exec(line)) && !line.includes('->') && !line.includes('→')) { name = m[1]; attrs = m[2].split(/[\s,]+/).filter(Boolean); if (attrs.length === 1 && attrs[0].length > 1 && /^[A-Z]+$/.test(attrs[0])) attrs = [...attrs[0]]; continue; }
    if ((m = /^(check|implies|derive)\s+(.*)$/i.exec(line))) { const [l, r] = m[2].split(/->|→/); if (r === undefined) fail(`"${line}": write check A -> B`); checks.push({ l: setOf(list(l)), r: setOf(list(r)) }); continue; }
    if ((m = /^closure\s+(.*)$/i.exec(line))) { closures.push(setOf(list(m[1]))); continue; }
    if ((m = /^decompos\w*\s*:?\s*(.*)$/i.exec(line))) { decomposition = [...m[1].matchAll(/\(([^)]*)\)|\{([^}]*)\}/g)].map(x => setOf(list(x[1] ?? x[2]))); if (!decomposition.length) fail('decompose (A,B), (B,C): put each part in parentheses'); continue; }
    const parts = line.split(/->|→/); if (parts.length !== 2) fail(`"${line}" is not a dependency like A B -> C`);
    const l = list(parts[0]), r = list(parts[1]); if (!r.length) fail(`"${line}" has nothing on the right`);
    fds.push({ l: setOf(l), r: setOf(r) });
  }
  if (!attrs) { const seen = []; for (const f of fds) for (const a of [...f.l, ...f.r]) if (!seen.includes(a)) seen.push(a); attrs = seen.sort(); }
  for (const f of fds) for (const a of [...f.l, ...f.r]) if (!attrs.includes(a)) fail(`${a} (in ${fdStr(f)}) is not an attribute of ${name}(${attrs.join(', ')})`);
  return { name, attrs, fds, checks, closures, decomposition };
}

// X⁺: keep firing dependencies whose left side is inside the closure
export function closure(X, fds, withSteps) {
  const c = new Set(X); const steps = []; let changed = true;
  while (changed) { changed = false;
    for (const f of fds) { if (sub(f.l, c) && !sub(f.r, c)) { const added = [...f.r].filter(a => !c.has(a)); added.forEach(a => c.add(a)); changed = true; if (withSteps) steps.push({ fd: f, added }); } } }
  return withSteps ? { set: c, steps } : c;
}
export function candidateKeys(attrs, fds) {
  const all = setOf(attrs); const R = new Set(), L = new Set(); fds.forEach(f => { f.l.forEach(a => L.add(a)); f.r.forEach(a => R.add(a)); });
  const core = attrs.filter(a => !R.has(a));   // never on a right side: in every key
  const mid = attrs.filter(a => L.has(a) && R.has(a) && !core.includes(a));
  const keys = []; const notes = [`attributes on no right side must be in every key: ${fmtSet(core, attrs)}`];
  if (same(closure(core, fds), all)) return { keys: [setOf(core)], core, notes: [...notes, `${fmtSet(core, attrs)}⁺ is everything, so it is the only key`] };
  notes.push(`attributes on both sides may be in a key: ${fmtSet(mid, attrs)}; attributes only on the right are never in a key`);
  if (mid.length > 20) fail('Too many attributes to search all keys');
  const n = mid.length; const masks = [];
  for (let m = 1; m < (1 << n); m++) masks.push(m);
  masks.sort((a, b) => popcount(a) - popcount(b) || a - b);
  for (const m of masks) {
    const cand = new Set(core); mid.forEach((a, i) => m & (1 << i) && cand.add(a));
    if (keys.some(k => sub(k, cand))) continue;
    if (same(closure(cand, fds), all)) keys.push(cand);
  }
  return { keys, core, notes };
}
const popcount = x => { let c = 0; while (x) { c += x & 1; x >>= 1; } return c; };

export function minimalCover(fds, attrs) {
  const steps = [];
  let F = []; for (const f of fds) for (const a of f.r) if (!f.l.has(a)) F.push({ l: new Set(f.l), r: setOf([a]) }); else steps.push({ kind: 'trivial', text: `${fmtSet(f.l, attrs)} → ${a} is trivial (${a} is on the left too): dropped` });
  F = dedupe(F);
  steps.push({ kind: 'split', text: `1. One attribute on each right side: ${F.map(f => fdStr(f, attrs)).join(', ')}` });
  // 2. extraneous attributes on the left
  for (const f of F) {
    if (f.l.size < 2) continue;
    for (const b of sorted(f.l, attrs)) {
      if (f.l.size < 2) break;
      const rest = new Set(f.l); rest.delete(b);
      const cl = closure(rest, F);
      if (sub(f.r, cl)) { steps.push({ kind: 'extraneous', text: `2. In ${fdStr(f, attrs)}, ${b} is extraneous: ${fmtSet(rest, attrs)}⁺ = ${fmtSet(cl, attrs)} already contains ${fmtSet(f.r, attrs)}` }); f.l = rest; }
    }
  }
  F = dedupe(F);
  // 3. redundant dependencies
  for (let i = 0; i < F.length; i++) {
    const f = F[i]; const others = F.filter((_, j) => j !== i); const cl = closure(f.l, others);
    if (sub(f.r, cl)) { steps.push({ kind: 'redundant', text: `3. ${fdStr(f, attrs)} is redundant: without it ${fmtSet(f.l, attrs)}⁺ = ${fmtSet(cl, attrs)} still contains ${fmtSet(f.r, attrs)}` }); F.splice(i, 1); i--; }
  }
  if (!steps.some(s => s.kind === 'extraneous')) steps.push({ kind: 'extraneous', text: '2. No extraneous attributes on the left sides' });
  if (!steps.some(s => s.kind === 'redundant')) steps.push({ kind: 'redundant', text: '3. No redundant dependencies' });
  steps.sort((a, b) => ['trivial', 'split', 'extraneous', 'redundant'].indexOf(a.kind) - ['trivial', 'split', 'extraneous', 'redundant'].indexOf(b.kind));
  return { cover: F, grouped: group(F), steps };
}
function dedupe(F) { const out = []; for (const f of F) if (!out.some(g => same(g.l, f.l) && same(g.r, f.r))) out.push(f); return out; }
function group(F) { const out = []; for (const f of F) { const g = out.find(x => same(x.l, f.l)); if (g) f.r.forEach(a => g.r.add(a)); else out.push({ l: new Set(f.l), r: new Set(f.r) }); } return out; }

// which normal forms hold, with every violating dependency
export function normalForms(attrs, fds, keys) {
  const all = setOf(attrs); const prime = new Set(keys.flatMap(k => [...k]));
  const F = []; for (const f of fds) for (const a of f.r) if (!f.l.has(a)) F.push({ l: f.l, r: setOf([a]) });
  const superkey = X => same(closure(X, fds), all);
  const v2 = [], v3 = [], vB = [];
  for (const f of F) {
    const a = [...f.r][0]; const sk = superkey(f.l);
    if (!sk) vB.push({ f, why: `${fmtSet(f.l, attrs)} is not a superkey` });
    if (!sk && !prime.has(a)) v3.push({ f, why: `${fmtSet(f.l, attrs)} is not a superkey and ${a} is not part of any key` });
    if (!prime.has(a) && keys.some(k => sub(f.l, k) && !same(f.l, k))) v2.push({ f, why: `${a} depends on ${fmtSet(f.l, attrs)}, only part of the key ${fmtSet(keys.find(k => sub(f.l, k) && !same(f.l, k)), attrs)}` });
  }
  // partial dependencies hidden behind closures: a proper part of a key determines a non-prime attribute
  for (const k of keys) for (const s of properSubsets(k)) { const cl = closure(s, fds); for (const a of cl) if (!s.has(a) && !prime.has(a) && !v2.some(v => [...v.f.r][0] === a && same(v.f.l, s))) v2.push({ f: { l: s, r: setOf([a]) }, why: `${a} depends on ${fmtSet(s, attrs)}, only part of the key ${fmtSet(k, attrs)} (derived)` }); }
  const nf = vB.length === 0 ? 'BCNF' : v3.length === 0 ? '3NF' : v2.length === 0 ? '2NF' : '1NF';
  return { nf, prime, v2, v3, vB };
}
function properSubsets(s) { const a = [...s]; const out = []; for (let m = 1; m < (1 << a.length) - 1; m++) out.push(new Set(a.filter((_, i) => m & (1 << i)))); return out; }

// the dependencies that hold on a part Ri: X → (X⁺ ∩ Ri) for every subset X of Ri
export function project(Ri, fds) {
  const a = [...Ri]; if (a.length > 14) fail('A part with more than 14 attributes is too big to project dependencies on');
  const out = [];
  for (let m = 1; m < (1 << a.length); m++) { const X = new Set(a.filter((_, i) => m & (1 << i))); const r = new Set([...closure(X, fds)].filter(x => Ri.has(x) && !X.has(x))); if (r.size) out.push({ l: X, r }); }
  // keep it readable: drop dependencies whose left side contains another left side with the same right side
  return minimalCover(out, a).grouped;
}
export function bcnf(attrs, fds) {
  const steps = []; let parts = [{ R: setOf(attrs), F: fds }]; const done = [];
  let guard = 0;
  while (parts.length && guard++ < 200) {
    const { R, F } = parts.shift(); const PF = R.size === attrs.length ? fds : project(R, fds);
    const bad = PF.find(f => { const X = f.l; return ![...R].every(a => closure(X, PF).has(a)) && [...f.r].some(a => R.has(a) && !X.has(a)); });
    if (!bad) { done.push(R); steps.push({ text: `${fmtSet(R, attrs)} is in BCNF${PF.length ? ' (its dependencies: ' + PF.map(f => fdStr(f, attrs)).join(', ') + ')' : ''}` }); continue; }
    const Xp = new Set([...closure(bad.l, PF)].filter(a => R.has(a)));
    const R1 = Xp, R2 = new Set([...R].filter(a => !Xp.has(a) || bad.l.has(a)));
    steps.push({ text: `${fmtSet(R, attrs)}: ${fdStr(bad, attrs)} breaks BCNF (${fmtSet(bad.l, attrs)} is not a key). Split into ${fmtSet(R1, attrs)} = ${fmtSet(bad.l, attrs)}⁺ and ${fmtSet(R2, attrs)} = rest + ${fmtSet(bad.l, attrs)}`, split: [R1, R2] });
    parts.unshift({ R: R2 }, { R: R1 });
  }
  return { parts: done, steps };
}
export function synth3nf(attrs, fds, keys) {
  const { grouped, cover } = minimalCover(fds, attrs); const steps = [];
  let parts = grouped.map(f => ({ R: new Set([...f.l, ...f.r]), from: fdStr(f, attrs) }));
  steps.push({ text: `One part per left side of the minimal cover: ${parts.map(p => `${fmtSet(p.R, attrs)} (from ${p.from})`).join(', ') || 'none'}` });
  if (!parts.some(p => keys.some(k => sub(k, p.R)))) { const k = keys[0]; parts.push({ R: new Set(k), from: 'key' }); steps.push({ text: `No part contains a key: add the key ${fmtSet(k, attrs)}` }); }
  else steps.push({ text: 'A part already contains a key, so the join is lossless' });
  const covered = new Set(parts.flatMap(p => [...p.R])); const lone = attrs.filter(a => !covered.has(a));
  if (lone.length) { parts.push({ R: setOf(lone), from: 'unused attributes' }); steps.push({ text: `Attributes in no dependency get their own part: ${fmtSet(lone, attrs)}` }); }
  const kept = parts.filter((p, i) => !parts.some((q, j) => j !== i && sub(p.R, q.R) && (!same(p.R, q.R) || j < i)));
  if (kept.length < parts.length) steps.push({ text: `Drop parts contained in another: ${parts.filter(p => !kept.includes(p)).map(p => fmtSet(p.R, attrs)).join(', ')}` });
  return { parts: kept.map(p => p.R), steps, cover };
}
// is every dependency still checkable inside the parts? (the closure-by-parts test, no projections needed)
export function preserves(parts, fds, attrs) {
  const lost = [];
  for (const f of fds) { const Z = new Set(f.l); let changed = true;
    while (changed) { changed = false; for (const R of parts) { const t = new Set([...closure(new Set([...Z].filter(a => R.has(a))), fds)].filter(a => R.has(a))); for (const a of t) if (!Z.has(a)) { Z.add(a); changed = true; } } }
    if (!sub(f.r, Z)) lost.push(f); }
  return { ok: !lost.length, lost: lost.map(f => fdStr(f, attrs)) };
}
// the chase: a row per part, a for known columns; it is lossless when one row becomes all a
export function lossless(parts, fds, attrs) {
  const rows = parts.map((R, i) => attrs.map(a => R.has(a) ? 'a' : `b${i + 1}`));
  const steps = [{ text: 'Start: row i has a in the columns of part i, b_i elsewhere', table: rows.map(r => r.slice()) }];
  let changed = true; let guard = 0;
  while (changed && guard++ < 100) { changed = false;
    for (const f of fds) { const L = [...f.l].map(a => attrs.indexOf(a)), Rr = [...f.r].map(a => attrs.indexOf(a));
      for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
        if (!L.every(c => rows[i][c] === rows[j][c])) continue;
        for (const c of Rr) { const x = rows[i][c], y = rows[j][c]; if (x === y) continue;
          const keep = x === 'a' ? x : y === 'a' ? y : x < y ? x : y, drop = keep === x ? y : x;
          for (const r of rows) if (r[c] === drop) r[c] = keep; changed = true;
          steps.push({ text: `${fdStr(f, attrs)}: rows ${i + 1} and ${j + 1} agree on ${fmtSet(f.l, attrs)}, so ${attrs[c]} becomes ${keep}`, table: rows.map(r => r.slice()) }); } } } }
  const ok = rows.some(r => r.every(v => v === 'a'));
  return { ok, steps };
}

export function analyze(text) {
  const P = parse(text); const { attrs, fds } = P;
  const K = candidateKeys(attrs, fds);
  const mc = minimalCover(fds, attrs);
  const nf = normalForms(attrs, fds, K.keys);
  const B = bcnf(attrs, fds); const T = synth3nf(attrs, fds, K.keys);
  const res = { ...P, keys: K.keys, keyNotes: K.notes, cover: mc, nf,
    bcnf: { ...B, preserve: preserves(B.parts, fds, attrs), lossless: lossless(B.parts, fds, attrs).ok },
    s3nf: { ...T, preserve: preserves(T.parts, fds, attrs), lossless: lossless(T.parts, fds, attrs).ok },
    closures: P.closures.map(X => ({ X, ...closure(X, fds, true) })),
    checks: P.checks.map(c => { const cl = closure(c.l, fds, true); return { ...c, ok: sub(c.r, cl.set), cl }; }),
    decomp: P.decomposition ? { parts: P.decomposition, chase: lossless(P.decomposition, fds, attrs), preserve: preserves(P.decomposition, fds, attrs), missing: attrs.filter(a => !P.decomposition.some(R => R.has(a))) } : null };
  // the closure of every left side, a quick way to see what each dependency reaches
  res.lhsClosures = dedupe(fds.map(f => ({ l: f.l, r: f.r }))).map(f => ({ X: f.l, ...closure(f.l, fds, true) }));
  return res;
}
export { fdStr };
