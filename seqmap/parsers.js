// Loads tree-sitter and the language grammars. Works in the browser (URLs) and in Node (file paths).
import { Parser, Language } from './vendor/tree-sitter.js';

const GRAMMARS = { java: 'tree-sitter-java.wasm', kotlin: 'tree-sitter-kotlin.wasm', python: 'tree-sitter-python.wasm', cpp: 'tree-sitter-cpp.wasm', ts: 'tree-sitter-typescript.wasm', tsx: 'tree-sitter-tsx.wasm' };
export const EXT = { '.java': 'java', '.kt': 'kotlin', '.py': 'python',
  '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.c++': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp', '.h++': 'cpp', '.h': 'cpp', '.ipp': 'cpp', '.tpp': 'cpp', '.inl': 'cpp',
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'tsx', '.jsx': 'tsx', '.mjs': 'tsx', '.cjs': 'tsx' };
// declaration files and minified bundles hold no code to follow
export const langOf = path => { if (/\.d\.[mc]?ts$|\.min\.[mc]?js$|[.-]bundle\.js$/.test(path)) return null; const m = /\.[^./]+$/.exec(path); return m ? EXT[m[0]] || null : null; };

let ready = null;
const langs = {};

// where(name) turns a vendor file name into something Language.load / locateFile accepts
export async function loadParsers(where, wanted = Object.keys(GRAMMARS)) {
  if (!ready) ready = Parser.init({ locateFile: name => where(name) });
  await ready;
  for (const l of wanted) if (!langs[l]) langs[l] = await Language.load(where(GRAMMARS[l]));
  const parsers = {};
  for (const l of wanted) { const p = new Parser(); p.setLanguage(langs[l]); parsers[l] = p; }
  return parsers;
}
