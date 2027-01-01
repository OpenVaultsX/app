// What the contract-sync parts read from Foundry's output in ../contracts/out: the artifacts (ABI, userdoc, devdoc) and
// the solc AST of every source with the text it was compiled from (out/build-info, `ast` and `build_info` in
// foundry.toml). Nothing here parses Solidity: names, kinds and positions come from the AST nodes, comments from
// their `documentation`.
import fs from 'node:fs';
import path from 'node:path';

export const web = path.resolve(import.meta.dirname, '../..');
export const contracts = path.resolve(web, '../contracts');
export const generated = path.join(web, 'lib/contracts/generated');
const out = path.join(contracts, 'out');

/** The artifact of contract `name` declared in `file` (a path under contracts/, e.g. src/OpenVault.sol). */
export function artifact(file, name) {
  const data = JSON.parse(fs.readFileSync(path.join(out, path.basename(file), `${name}.json`), 'utf8'));
  const meta = typeof data.metadata === 'string' ? JSON.parse(data.metadata) : data.metadata;
  return { abi: data.abi, userdoc: meta.output.userdoc ?? {}, devdoc: meta.output.devdoc ?? {} };
}

/**
 * A compiled source: its AST, the bytes of the file on disk (the AST's `src` offsets count bytes) and the start of
 * each line. Forge compiles tests with `new X(...)` rewritten for dynamic linking and helpers appended
 * (`source_edits` in the build-info, each an original [start, end) replaced by `len` bytes): an offset in the compiled
 * text is moved back past the edits before it, and a node the preprocessor added has no place in the file.
 */
class Unit {
  constructor(file, bytes, ast, edits) {
    this.file = file;
    this.ast = ast;
    this.bytes = bytes;
    this.edits = [...edits].sort((a, b) => a.start - b.start);
    this.lineStarts = [0];
    for (let i = 0; i < this.bytes.length; i++) if (this.bytes[i] === 0x0a) this.lineStarts.push(i + 1);
  }

  /** The offset in the file on disk of an offset in the compiled text, or null inside text the preprocessor wrote. */
  original(offset) {
    let delta = 0;
    for (const edit of this.edits) {
      const start = edit.start + delta;
      if (offset < start) break;
      if (offset < start + edit.len) return null;
      delta += edit.len - (edit.end - edit.start);
    }
    return offset - delta;
  }

  /** [start, end) byte offsets of a node in the file on disk, or null for a node the preprocessor added. */
  range(node) {
    const [start, length] = node.src.split(':').map(Number);
    const from = this.original(start);
    const last = length ? this.original(start + length - 1) : from;
    return from === null || last === null ? null : [from, length ? last + 1 : from];
  }

  /** Whether a node is in the file on disk. */
  has(node) {
    return this.range(node) !== null;
  }

  /** 1-based line of a node's first byte. */
  line(node) {
    const [start] = this.range(node);
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= start) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  /** The text from byte `start` to `end`. */
  text(start, end) {
    return this.bytes.subarray(start, end).toString('utf8');
  }

  /**
   * The `///` lines right above a node, as solc would give them in `documentation`: solc attaches none to a file-level
   * constant (types/Constants.sol), so its comment is read at the node's place in the file.
   */
  commentAbove(node) {
    const lines = [];
    for (let i = this.line(node) - 2; i >= 0; i--) {
      const text = this.text(this.lineStarts[i], this.lineStarts[i + 1] - 1);
      if (!/^\s*\/\/\//.test(text)) break;
      lines.unshift(text.replace(/^\s*\/\/\//, ''));
    }
    return lines.length ? { text: lines.join('\n') } : undefined;
  }

  /** The whole source line a node starts on, trimmed. */
  lineText(node) {
    const i = this.line(node) - 1;
    return this.text(this.lineStarts[i], (this.lineStarts[i + 1] ?? this.bytes.length + 1) - 1).trim();
  }
}

let units;

/** Whether the compiled text is the file on disk with the edits applied: every unedited stretch the same. */
function current(compiled, bytes, edits) {
  let from = 0;
  let delta = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    if (!compiled.subarray(from + delta, edit.start + delta).equals(bytes.subarray(from, edit.start))) return false;
    from = edit.end;
    delta += edit.len - (edit.end - edit.start);
  }
  return compiled.length - delta === bytes.length && compiled.subarray(from + delta).equals(bytes.subarray(from));
}

/**
 * Every source forge compiled (src, test, script and libraries) by path, from the build-info files whose copy of the
 * source is the one on disk: an incremental build leaves older build-info files behind, and only a current copy's
 * offsets point at the right lines.
 */
export function sources() {
  if (units) return units;
  units = new Map();
  const dir = path.join(out, 'build-info');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  for (const file of files) {
    const info = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const ids = Object.fromEntries(Object.entries(info.source_id_to_path ?? {}).map(([id, rel]) => [rel, id]));
    for (const [rel, { ast } = {}] of Object.entries(info.output?.sources ?? {})) {
      const content = info.input?.sources?.[rel]?.content;
      const disk = path.join(contracts, rel);
      if (!ast || content === undefined || units.has(rel) || !fs.existsSync(disk)) continue;
      const edits = info.source_edits?.[ids[rel]] ?? [];
      const bytes = fs.readFileSync(disk);
      if (current(Buffer.from(content, 'utf8'), bytes, edits)) units.set(rel, new Unit(rel, bytes, ast, edits));
    }
  }
  return units;
}

/** The compiled source of `file`; throws when out/ has none or an older copy. */
export function unit(file) {
  const found = sources().get(file);
  if (!found) throw new Error(`no current AST of ${file} in contracts/out/build-info: run forge build in contracts/`);
  return found;
}

/** The Solidity files under contracts/`dir`, sorted; `unit` of each throws if forge has not compiled its current text. */
export const filesUnder = (dir) =>
  fs
    .readdirSync(path.join(contracts, dir), { recursive: true })
    .filter((file) => file.endsWith('.sol'))
    .map((file) => `${dir}/${file.split(path.sep).join('/')}`)
    .sort();

/** The contract, library or interface `name` declared in `file`. */
export function contractNode(file, name) {
  const node = unit(file).ast.nodes.find((n) => n.nodeType === 'ContractDefinition' && n.name === name);
  if (!node) throw new Error(`${file} declares no ${name}`);
  return node;
}

export const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

/** A NatSpec comment's lines, as written after `///` and one space. */
const docLines = (node) => (node?.documentation?.text ?? '').split('\n').map((line) => line.replace(/^\s/, ''));

/** The `@notice` (or the untagged text) and `@dev` of a node's NatSpec comment. */
export function natspec(node) {
  const text = docLines(node).join(' ');
  return {
    notice: clean(/@notice/.test(text) ? text.match(/@notice\s*([^@]*)/)?.[1] : text.split('@')[0]),
    details: clean(text.match(/@dev\s*([^@]*)/)?.[1]),
  };
}

/** A node's NatSpec comment as one sentence, with the leading `@dev`/`@notice` tags dropped. */
export const docText = (node) =>
  clean(
    docLines(node)
      .map((line) => line.replace(/^@(dev|notice)\s+/, ''))
      .join(' '),
  );

/** The canonical ABI type of a parameter: tuples spelled out, as in a selector's signature. */
const canonical = (param) =>
  param.type.startsWith('tuple')
    ? `(${param.components.map(canonical).join(',')})${param.type.slice('tuple'.length)}`
    : param.type;

/** `name(type,…)` of an ABI item, the key of its userdoc/devdoc entry. */
export const signatureOf = (item) => `${item.name}(${item.inputs.map(canonical).join(',')})`;
