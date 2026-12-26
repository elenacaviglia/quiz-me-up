// Reads a quiz from an Excel or CSV file. Columns, in order:
// number, question, answer A, answer B, answer C, answer D, letter of the correct answer.
const MAX = 300;

export class QuizFileError extends Error {}

export async function readQuiz(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b, oldExcel = bytes[0] === 0xd0 && bytes[1] === 0xcf;
  let rows;
  try { rows = zip || oldExcel ? await excelRows(bytes) : csvRows(decode(bytes)); }
  catch (e) { console.error(e); throw new QuizFileError('read'); }
  return { name: file.name, ...toQuiz(rows) };
}

let xlsx;
async function excelRows(bytes) {
  xlsx ??= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'vendor/xlsx.core.min.js';
    s.onload = () => ok(window.XLSX); s.onerror = () => { xlsx = null; no(new Error('spreadsheet reader did not load')); };
    document.head.append(s);
  });
  const X = await xlsx, book = X.read(bytes, { type: 'array' });
  for (const name of book.SheetNames) {
    // raw:false gives cells as Excel shows them, so 25% stays "25%" and dates stay dates
    const rows = X.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: '', blankrows: true });
    if (rows.some(r => r.some(c => String(c).trim()))) return rows;
  }
  return [];
}

// Excel saves CSV as UTF-8, UTF-16 or (often, in Europe) Windows-1252.
export function decode(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
  catch { return new TextDecoder('windows-1252').decode(b); }
}

// Italian Excel separates with semicolons, English Excel with commas: take whichever fits.
export function csvRows(text) {
  text = text.replace(/^\ufeff/, '');
  const hint = text.match(/^sep=(.)\r?\n/i);
  if (hint) return parseCsv(text.slice(hint[0].length), hint[1]);
  const fit = d => { const rows = parseCsv(text, d); return { rows, n: rows.filter(r => r.length === 7).length * 1000 + rows.filter(r => r.length > 7).length }; };
  return [';', ',', '\t', '|'].map(fit).reduce((a, b) => b.n > a.n ? b : a).rows;
}

function parseCsv(text, sep) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// Problems name only the row, never its text: whoever loads the file is playing too.
export function toQuiz(rows) {
  const found = [], problems = [];
  rows.forEach((raw, k) => {
    const r = Array.from({ length: 7 }, (_, i) => String(raw[i] ?? '').trim());
    if (!r.some(Boolean)) return;
    const [num, q, a, b, c, d, key] = r, o = [a, b, c, d];
    const letter = key.toUpperCase().match(/^[^A-Z0-9]*([ABCD])[^A-Z0-9]*$/)?.[1];
    if (!found.length && !problems.length && !letter && !/^\d/.test(num)) return;   // title and header rows
    const right = 'ABCD'.indexOf(letter);
    const why = !q ? 'question' : o.filter(Boolean).length < 2 ? 'answers' : !letter ? 'letter' : !o[right] ? 'empty'
      : q.length > 1000 || o.some(x => x.length > 400) ? 'long' : null;
    if (why) problems.push({ row: k + 1, why });
    else found.push({ num: /^\d+([.,]0+)?$/.test(num) ? parseInt(num, 10) : NaN, q, o, c: right });
  });
  if (!found.length) throw new QuizFileError('none');
  if (found.length > MAX) throw new QuizFileError('many');
  if (found.every(x => !Number.isNaN(x.num))) found.sort((x, y) => x.num - y.num);
  return { qs: found.map(({ q, o, c }) => ({ q, o, c })), problems };
}
