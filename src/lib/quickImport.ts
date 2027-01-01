import { parsePersianInteger, toAsciiDigits, toPersianDigits } from '../engine/persian.ts';

export function detectDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
  const candidates = ['\t', '،', ';', ','];
  let best = ',';
  let bestCount = 0;
  for (const delim of candidates) {
    const count = firstLine.split(delim).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

/** Quote-aware CSV reader: a quoted cell may contain delimiters and line breaks. */
export function parseCsvRows(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;
  const endRow = () => {
    row.push(current.trim());
    current = '';
    // Skip blank lines (a lone empty cell), keep rows like ",,".
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delim && !inQuotes) {
      row.push(current.trim());
      current = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      current += ch;
    }
  }
  endRow();
  return rows;
}

export type QuickImportKind = 'parties' | 'products';

const HEADINGS = new Set(['نام', 'نام کالا', 'نام مشتری', 'name']);
/** In a comma-separated line, "450,000" is either one number or a price and a stock; nobody can tell which. */
const SPLIT_THOUSANDS = /(^|[^\d])\d{1,3},\d{3}(?!\d)/;

/** One line with its own delimiter: a tab or «;» or «،» anywhere means plain commas belong to the numbers. */
function splitLine(line: string): { cells: string[]; byComma: boolean } {
  const delim = ['\t', ';', '،'].find((d) => line.includes(d)) ?? ',';
  return { cells: parseCsvRows(line, delim)[0] ?? [], byComma: delim === ',' };
}

/**
 * Rows typed or pasted in the settings page. A number that cannot be read, or can be read in two ways, is an
 * error for that row: a guess would become a wrong price or stock in the books.
 */
export function parseQuickImport(
  kind: QuickImportKind,
  text: string
): { rows: Array<Record<string, unknown>>; errors: string[] } {
  const rows: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\uFEFF/, '').replace(/^ +| +$/g, '')).filter((l) => l.trim());
  lines.forEach((line, index) => {
    const { cells, byComma } = splitLine(line);
    const fail = (reason: string) => errors.push(`ردیف ${toPersianDigits(index + 1)}: ${reason}`);
    const name = cells[0] ?? '';
    if (index === 0 && HEADINGS.has(name.toLowerCase())) return;
    if (!name) return fail('نام خالی است.');
    if (kind === 'parties') {
      rows.push({
        name,
        phone: toAsciiDigits(cells[1] ?? ''),
        type: /^تا?[أا]?مین/.test(cells[2] ?? '') ? 'supplier' : 'customer',
      });
      return;
    }
    const unquoted = toAsciiDigits(line.replace(/"[^"]*"/g, '""'));
    if (byComma && (cells.length > 4 || SPLIT_THOUSANDS.test(unquoted))) {
      return fail('ویرگول هم جداکنندهٔ ستون‌هاست و هم هزارگان؛ عددها را بدون ویرگول بنویسید یا ستون‌ها را با «;» یا Tab جدا کنید.');
    }
    const number = (cell: string | undefined) => (cell ? parsePersianInteger(cell) : 0);
    const priceToman = number(cells[1]);
    const stockQty = number(cells[2]);
    if (priceToman === null || priceToman < 0 || !Number.isSafeInteger(priceToman * 10)) return fail(`قیمت «${cells[1]}» خوانا نیست.`);
    if (stockQty === null || stockQty < 0) return fail(`موجودی «${cells[2]}» خوانا نیست؛ عدد صحیح بنویسید.`);
    rows.push({ name, unitPriceRial: priceToman * 10, stockQty, unit: cells[3] || 'عدد' });
  });
  return { rows, errors };
}
