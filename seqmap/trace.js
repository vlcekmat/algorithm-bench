// Runtime trace enrichment: which of the statically possible calls actually happened.
// Accepts OpenTelemetry (OTLP JSON), Jaeger JSON, Zipkin v2 JSON, or a plain list of { id, parentId, name }.

// -> [{ id, parent, name, attrs }]
export function parseTrace(json) {
  const out = [];
  const attrsOf = list => { const a = {}; for (const x of list || []) { const v = x.value; a[x.key] = v && typeof v === 'object' ? (v.stringValue ?? v.intValue ?? v.boolValue ?? v.doubleValue ?? JSON.stringify(v)) : v; } return a; };
  if (json && Array.isArray(json.resourceSpans)) {                       // OTLP
    for (const rs of json.resourceSpans) for (const ss of rs.scopeSpans || rs.instrumentationLibrarySpans || []) for (const s of ss.spans || [])
      out.push({ id: s.spanId, parent: s.parentSpanId || null, name: s.name, attrs: attrsOf(s.attributes) });
  } else if (json && Array.isArray(json.data)) {                         // Jaeger
    for (const t of json.data) for (const s of t.spans || []) {
      const ref = (s.references || []).find(r => r.refType === 'CHILD_OF') || (s.references || [])[0];
      out.push({ id: s.spanID, parent: ref ? ref.spanID : null, name: s.operationName, attrs: attrsOf(s.tags) });
    }
  } else {                                                               // Zipkin v2 or a plain list
    const list = Array.isArray(json) ? json.flat() : json && Array.isArray(json.spans) ? json.spans : null;
    if (!list) throw new Error('not a trace: expected OTLP (resourceSpans), Jaeger (data[].spans), Zipkin or a list of spans');
    for (const s of list) out.push({ id: String(s.id ?? s.spanId ?? s.spanID), parent: s.parentId ?? s.parentSpanId ?? s.parent ?? null,
      name: s.name ?? s.operationName ?? '', attrs: Array.isArray(s.attributes) ? attrsOf(s.attributes) : (s.tags && !Array.isArray(s.tags) ? s.tags : s.attributes || {}) });
  }
  if (!out.length) throw new Error('the trace has no spans');
  for (const s of out) if (s.parent != null) s.parent = String(s.parent);
  for (const s of out) s.id = String(s.id);
  return out;
}

// what code a span stands for: [{ cls, method }] (cls may be simple or fully qualified)
function codeOf(span) {
  const a = span.attrs || {}, res = [];
  const fn = a['code.function.name'] || a['code.function'];
  const ns = a['code.namespace'];
  if (ns && fn) res.push({ cls: ns, method: String(fn).split('.').pop() });
  else if (fn && String(fn).includes('.')) { const s = String(fn); res.push({ cls: s.slice(0, s.lastIndexOf('.')), method: s.slice(s.lastIndexOf('.') + 1) }); }
  // span names like "OrderServiceImpl.finalizeOrder", "com.x.OrderServiceImpl.finalizeOrder", "OrderService#finalize", "Repo::find"
  const m = /([A-Za-z_$][\w$.]*)(?:\.|#|::)([A-Za-z_$][\w$]*)\s*(?:\(.*\))?\s*$/.exec(span.name || '');
  if (m) res.push({ cls: m[1], method: m[2] });
  return res;
}
const simple = c => String(c).split(/[.$]/).pop();

export function traceStatus(graph, tree, spans) {
  const byId = new Map(spans.map(s => [s.id, s]));
  const bySimple = new Map(); for (const t of graph.types.values()) { if (!bySimple.has(t.simple)) bySimple.set(t.simple, []); bySimple.get(t.simple).push(t.fqn); }
  const subtypesOf = name => bySimple.get(name) || [];
  const code = new Map(spans.map(s => [s.id, codeOf(s)]));
  const typeName = fqn => { const t = graph.types.get(fqn); return t ? t.simple : String(fqn).replace(/^ext:/, ''); };
  // does a span stand for `method` running on an object of class `obj`?
  const matches = (span, methodId, obj) => {
    const m = graph.methods.get(methodId); if (!m) return false;
    const classes = new Set([typeName(obj), obj, m.owner.simple || m.owner.name, m.owner.fqn]);
    // spans name the concrete class (AnswerRepository.deleteById, RespondentController.delete); accept subclasses too
    return code.get(span.id).some(c => c.method === m.name && (classes.has(c.cls) || classes.has(simple(c.cls)) ||
      subtypesOf(simple(c.cls)).some(f => graph.ancestors(f).includes(obj))));
  };
  const ancestors = s => { const out = []; let p = s.parent && byId.get(s.parent), guard = 0; while (p && guard++ < 1000) { out.push(p); p = p.parent && byId.get(p.parent); } return out; };
  const seen = (id, obj) => spans.filter(s => matches(s, id, obj));

  // the method a span stands for, looking through the class's supertypes for inherited methods
  const mcache = new Map();
  const methodOf = s => {
    if (mcache.has(s.id)) return mcache.get(s.id);
    let found = null;
    for (const c of code.get(s.id)) {
      const fqns = graph.types.has(c.cls) ? [c.cls] : subtypesOf(simple(c.cls));
      for (const f of fqns) for (const a of graph.ancestors(f)) { const t = graph.types.get(a); const m = t && t.methods.find(x => x.name === c.method); if (m) { found = m; break; } }
      if (found) break;
    }
    mcache.set(s.id, found); return found;
  };
  const results = [];
  // a call counts as confirmed when the trace has a span for the callee running under a span for the caller
  // (if the caller itself was not instrumented, seeing the callee is enough)
  function status(step, tgt, callerObj) {
    let hits = seen(tgt.id, tgt.obj);
    // a call on the same object (this.x(), super.x()) cannot be its caller's own span
    if (step) { const own = seen(step.edge.from, callerObj); hits = hits.filter(h => !own.includes(h)); }
    let r;
    if (!hits.length) r = 'unconfirmed';
    else if (!step) r = 'confirmed';
    else {
      const callers = seen(step.edge.from, callerObj);
      // the caller must be the nearest instrumented ancestor (spans for HTTP, SQL etc. in between are fine)
      r = !callers.length || hits.some(h => callers.includes(ancestors(h).find(a => methodOf(a)))) ? 'confirmed' : 'unconfirmed';
    }
    results.push(r);
    return r;
  }

  // calls the trace shows that the static graph does not have (reflection, events, proxies, missed resolution)
  const known = new Set();
  for (const [from, es] of graph.edges) for (const e of es) for (const t of e.targets) known.add(from + '>' + t.id);

  // spans skip methods nobody instrumented, so only complain when no static path connects the two at all
  const reaches = (a, b) => { const seenM = new Set([a]), q = [a]; while (q.length) { const x = q.shift(); for (const e of graph.edges.get(x) || []) for (const t of e.targets) { if (t.id === b) return true; if (!seenM.has(t.id)) { seenM.add(t.id); q.push(t.id); } } } return false; };
  const extra = new Set(); let matched = 0;
  for (const s of spans) {
    const m = methodOf(s); if (!m) continue; matched++;
    const p = ancestors(s).map(a => ({ a, m: methodOf(a) })).find(x => x.m);
    if (p && p.m.id !== m.id && !known.has(p.m.id + '>' + m.id) && !reaches(p.m.id, m.id)) extra.add(`${p.m.display} -> ${m.display}`);
  }

  return {
    status,
    get summary() {
      let s = `trace: ${spans.length} spans, ${matched} matched to methods.`;
      if (extra.size) s += `\nseen in the trace but not in the static call graph (shown as a note only): ${[...extra].slice(0, 10).join('; ')}`;
      return s;
    },
  };
}
