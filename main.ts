// Fastest Nested JSON Flattener to Dotted CSV
// Reads /input/<id>.in, writes /output/<id>.out (or argv paths for local runs).
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const NEEDS_QUOTE = /[",\n\r]/;

function csvField(s: string): string {
  return NEEDS_QUOTE.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

let inPath: string;
let outPath: string;
if (process.argv[2]) {
  inPath = process.argv[2];
  outPath = process.argv[3];
} else {
  const name = readdirSync('/input')[0];
  inPath = '/input/' + name;
  outPath = '/output/' + name.replace(/\.in$/, '.out');
}

const rows = JSON.parse(readFileSync(inPath, 'utf8'));

// Intern column names to small integer ids; store cells sparsely in flat
// parallel arrays (ids + already-escaped cell text) with a start offset
// per row, so no per-row objects or dense arrays are allocated while parsing.
//
// Column paths live in a trie keyed by each raw key, so the dotted name is
// built and hashed only the first time a path is seen, not once per cell.
// A dotted key ({"a.b":1}) and a nested path ({"a":{"b":2}}) reach different
// trie nodes with the same name; the name->id map merges them into one column.
interface Node { name: string; id: number; kids: Map<string, Node> | null }
const root: Node = { name: '', id: -1, kids: null };
const colId = new Map<string, number>();
const colNames: string[] = [];
const cellIds: number[] = [];
const cellText: string[] = [];
const rowStart: number[] = [0];

function walk(obj: any, node: Node): void {
  let kids = node.kids;
  if (kids === null) kids = node.kids = new Map();
  for (const key in obj) {
    let child = kids.get(key);
    if (child === undefined) {
      child = { name: node.name === '' ? key : node.name + '.' + key, id: -1, kids: null };
      kids.set(key, child);
    }
    const v = obj[key];
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      walk(v, child);
    } else {
      if (child.id < 0) {
        const existing = colId.get(child.name);
        if (existing === undefined) {
          child.id = colNames.length;
          colId.set(child.name, child.id);
          colNames.push(child.name);
        } else {
          child.id = existing;
        }
      }
      cellIds.push(child.id);
      if (v === null) cellText.push('');
      else if (typeof v === 'string') cellText.push(csvField(v));
      else if (typeof v === 'number') cellText.push(String(v));
      else if (typeof v === 'boolean') cellText.push(v ? 'true' : 'false');
      else cellText.push(v.length === 0 ? '[]' : csvField(JSON.stringify(v))); // array cell
    }
  }
}

for (let i = 0; i < rows.length; i++) {
  walk(rows[i], root);
  rowStart.push(cellIds.length);
}

// Header order is JavaScript's default string sort (UTF-16 code units).
const sorted = colNames.slice().sort();
const ncols = sorted.length;
const posOfId = new Int32Array(ncols);
for (let i = 0; i < ncols; i++) posOfId[colId.get(sorted[i]) as number] = i;
// Resolve every cell's column position once, up front.
const cellPos = new Int32Array(cellIds.length);
for (let i = 0; i < cellIds.length; i++) cellPos[i] = posOfId[cellIds[i]];

const parts: string[] = new Array(rows.length + 1);
const header: string[] = new Array(ncols);
for (let i = 0; i < ncols; i++) header[i] = csvField(sorted[i]);
parts[0] = header.join(',');

// Two row builders. Dense rows reuse one buffer: fill, join, clear.
// Sparse rows (few cells in a wide table) sort their cells by column
// position and emit runs of commas for the empty fields between them,
// so the work tracks the output size instead of rows x columns.
const buf: string[] = new Array(ncols).fill('');
const idx: number[] = [];
const commas: string[] = [''];
const commaCap = Math.min(ncols, 8192);
for (let i = 1; i <= commaCap; i++) commas.push(commas[i - 1] + ',');
function commaRun(n: number): string {
  return n <= commaCap ? commas[n] : ','.repeat(n);
}
for (let r = 0; r < rows.length; r++) {
  const start = rowStart[r];
  const end = rowStart[r + 1];
  const count = end - start;
  if (count * 6 < ncols) {
    if (count === 0) {
      parts[r + 1] = ncols === 0 ? '' : commaRun(ncols - 1);
      continue;
    }
    idx.length = count;
    for (let i = 0; i < count; i++) idx[i] = start + i;
    idx.sort((a, b) => cellPos[a] - cellPos[b]);
    let line = '';
    let prev = 0;
    for (let i = 0; i < count; i++) {
      const pos = cellPos[idx[i]];
      line += commaRun(pos - prev + (i === 0 ? 0 : 1)) + cellText[idx[i]];
      prev = pos + 1;
    }
    parts[r + 1] = line + commaRun(ncols - prev);
  } else {
    for (let i = start; i < end; i++) buf[cellPos[i]] = cellText[i];
    parts[r + 1] = buf.join(',');
    for (let i = start; i < end; i++) buf[cellPos[i]] = '';
  }
}

writeFileSync(outPath, parts.join('\n') + '\n');
