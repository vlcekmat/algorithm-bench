// Loads tree-sitter and the language grammars. Works in the browser (URLs) and in Node (file paths).
import { Parser, Language } from './vendor/tree-sitter.js';

const GRAMMARS = { java: 'tree-sitter-java.wasm', kotlin: 'tree-sitter-kotlin.wasm', python: 'tree-sitter-python.wasm' };
export const EXT = { '.java': 'java', '.kt': 'kotlin', '.py': 'python' };
export const langOf = path => { const m = /\.[^./]+$/.exec(path); return m ? EXT[m[0]] || null : null; };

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
