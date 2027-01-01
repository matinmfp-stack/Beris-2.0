import { useEffect, useMemo, useRef, useState } from 'react';
import { detectDelimiter, parseCsvRows } from '../lib/quickImport.ts';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Upload, X } from 'lucide-react';
import { normalizePersianText, toAsciiDigits, toPersianDigits } from '../engine/persian.ts';
import { formatToman } from '../engine/money.ts';
import type { Party, Product } from '../engine/types.ts';
import { useI18n } from '../i18n/index.tsx';
import { readTypedNumber } from '../lib/typedNumber.ts';
import { PagedItems } from './os/ListPager.tsx';

export type ImportEntityKind = 'parties' | 'products';

export interface ImportStagePreviewRow {
  rowIndex: number;
  name: string;
  status: 'ready' | 'duplicate' | 'invalid' | 'imported' | 'imported_review_required';
  warnings: string[];
  errors: string[];
}

export interface ImportStageResult {
  batchId: string;
  kind: ImportEntityKind;
  status: 'staged' | 'committed';
  sourceName?: string;
  sourceFormat?: string;
  importedRows?: number;
  reviewRequiredRows?: number;
  createdAtIso?: string;
  committedAtIso?: string | null;
  totalRows: number;
  readyRows: number;
  duplicateRows: number;
  invalidRows: number;
  previewRows: ImportStagePreviewRow[];
  /** Goods only: what saving the list would post as opening stock, and how many rows are left out for want of a cost. */
  openingStock?: { rows: number; valueRial: number; withoutCost: number };
}

export interface ImportBatchHistoryItem {
  batchId: string;
  sourceName: string;
  sourceFormat: string;
  kind: ImportEntityKind;
  status: string;
  totalRows: number;
  readyRows: number;
  duplicateRows: number;
  invalidRows: number;
  importedRows: number;
  reviewRequiredRows: number;
  createdAtIso: string;
  committedAtIso: string | null;
}

export interface ImportCommitResult {
  batchId: string;
  status: 'committed';
  importedCount: number;
  duplicatesSkipped: number;
  invalidSkipped: number;
  reviewRequiredCount: number;
  reviewRows?: Array<{ rowIndex: number; name: string; openingStockQty: number; reason: string[] }>;
  openingStock?: { products: number; valueRial: number };
  replayed: boolean;
}

interface ImportWizardModalProps {
  open: boolean;
  defaultKind?: ImportEntityKind;
  existingParties: Party[];
  existingProducts: Product[];
  onClose: () => void;
  onOpenHistoricalDocument?: () => void;
  onOpenWorkbookIntelligence?: () => void;
  onImportRows: (
    kind: ImportEntityKind,
    rows: Array<Record<string, unknown>>,
    sourceName: string,
    /** Goods only: the person wants the stock of the list entered with it. */
    options?: { postOpeningStock: boolean }
  ) => Promise<ImportStageResult>;
  onCommitImport: (batchId: string) => Promise<ImportCommitResult>;
  onListBatches: () => Promise<ImportBatchHistoryItem[]>;
  onGetBatch: (batchId: string) => Promise<ImportStageResult>;
}

/** One thing a list can say about a row, and what a row gets when the list has no such column. */
interface ColumnField<K extends string> {
  key: K;
  label: string;
  absent: string | null;
  money?: boolean;
}

interface PartyColumns { nameCol: number; phoneCol: number; typeCol: number }
interface ProductColumns {
  nameCol: number; priceCol: number; costCol: number; qtyCol: number; unitCol: number;
  categoryCol: number; brandCol: number; barcodeCol: number; skuCol: number;
}

const PARTY_FIELDS: Array<ColumnField<keyof PartyColumns>> = [
  { key: 'nameCol', label: 'نام', absent: null },
  { key: 'phoneCol', label: 'تلفن', absent: 'ندارد' },
  { key: 'typeCol', label: 'نوع', absent: 'همه مشتری' },
];
const PRODUCT_FIELDS: Array<ColumnField<keyof ProductColumns>> = [
  { key: 'nameCol', label: 'نام کالا', absent: null },
  { key: 'priceCol', label: 'قیمت فروش', absent: 'ندارد', money: true },
  { key: 'costCol', label: 'بهای خرید', absent: 'ندارد', money: true },
  { key: 'qtyCol', label: 'موجودی اولیه', absent: 'ندارد' },
  { key: 'unitCol', label: 'واحد', absent: 'همه «عدد»' },
  { key: 'categoryCol', label: 'دسته', absent: 'ندارد' },
  { key: 'brandCol', label: 'برند', absent: 'ندارد' },
  { key: 'barcodeCol', label: 'بارکد', absent: 'ندارد' },
  { key: 'skuCol', label: 'کد کالا', absent: 'خودکار' },
];

const headingText = (cell: string) => normalizePersianText(cell).toLowerCase();

function partyFieldOf(heading: string): keyof PartyColumns | null {
  const n = headingText(heading);
  if (n.includes('تلفن') || n.includes('موبایل') || n.includes('شماره') || n.includes('phone')) return 'phoneCol';
  if (n.includes('نوع') || n.includes('گروه') || n.includes('type')) return 'typeCol';
  if (n.includes('نام') || n.includes('مشتری') || n.includes('طرف') || n.includes('name')) return 'nameCol';
  return null;
}

/**
 * Which column a heading names. The narrow words are asked first: «بارکد» holds «کد», «کد کالا» holds «کالا»,
 * «قیمت واحد» holds «واحد», and «تخفیف» holds «فی».
 */
function productFieldOf(heading: string): keyof ProductColumns | null {
  const n = headingText(heading);
  if (n.includes('بارکد') || n.includes('barcode')) return 'barcodeCol';
  if (n.includes('کد') || n.includes('sku') || n.includes('code')) return 'skuCol';
  if (n.includes('بهای') || n.includes('قیمت خرید') || n.includes('هزینه خرید') || n.includes('cost') || n.includes('purchase price') || n.includes('buy price')) return 'costCol';
  if (n.includes('قیمت') || /(^|\s)فی(\s|$)/.test(n) || n.includes('price') || (n.includes('فروش') && !n.includes('تعداد'))) return 'priceCol';
  // «تعداد در کارتن» is how the goods are packed, not how many there are.
  if ((n.includes('موجودی') || n.includes('تعداد') || n.includes('qty') || n.includes('stock')) && !/کارتن|بسته|جعبه/.test(n)) return 'qtyCol';
  if (n.includes('واحد') || n.includes('unit')) return 'unitCol';
  if (n.includes('دسته') || n.includes('گروه') || n.includes('category')) return 'categoryCol';
  if (n.includes('برند') || n.includes('مارک') || n.includes('brand')) return 'brandCol';
  if (n.includes('نام') || n.includes('کالا') || n.includes('شرح') || n.includes('name')) return 'nameCol';
  return null;
}

/** The first heading that names a column takes it; a column no heading names is absent, never guessed from its place. */
function columnsByHeading<K extends string>(headers: string[], keys: K[], fieldOf: (heading: string) => K | null): { cols: Record<K, number>; known: boolean } {
  const cols = Object.fromEntries(keys.map((key) => [key, -1])) as Record<K, number>;
  let known = false;
  headers.forEach((heading, idx) => {
    const field = fieldOf(heading);
    if (field && cols[field] < 0) {
      cols[field] = idx;
      known = true;
    }
  });
  return { cols, known };
}

function guessPartyColumnMap(headers: string[]): PartyColumns {
  const { cols, known } = columnsByHeading(headers, PARTY_FIELDS.map((f) => f.key), partyFieldOf);
  // A list without headings: name, phone, kind, as the example in the box shows.
  if (!known) return { nameCol: 0, phoneCol: headers.length > 1 ? 1 : -1, typeCol: headers.length > 2 ? 2 : -1 };
  return { ...cols, nameCol: cols.nameCol < 0 ? firstFree(headers, cols) : cols.nameCol };
}

function guessProductColumnMap(headers: string[]): ProductColumns {
  const { cols, known } = columnsByHeading(headers, PRODUCT_FIELDS.map((f) => f.key), productFieldOf);
  // A list without headings: name, sale price, stock, unit, as the example in the box shows.
  if (!known) return { ...cols, nameCol: 0, priceCol: headers.length > 1 ? 1 : -1, qtyCol: headers.length > 2 ? 2 : -1, unitCol: headers.length > 3 ? 3 : -1 };
  return { ...cols, nameCol: cols.nameCol < 0 ? firstFree(headers, cols) : cols.nameCol };
}

/** The first column no heading claimed: where the name is when its own heading says nothing. */
function firstFree(headers: string[], cols: Record<string, number>): number {
  const taken = new Set(Object.values(cols));
  const free = headers.findIndex((_, idx) => !taken.has(idx));
  return free < 0 ? 0 : free;
}

const isPlainNumber = (cell: string) => /^[+-]?[\d\s.,٬٫/]+$/.test(toAsciiDigits(cell).trim());

/** A first row is headings when it names a column and holds no number; a list copied without its headings keeps its first row. */
function looksLikeHeadings(row: string[], kind: ImportEntityKind): boolean {
  if (row.some((cell) => cell.trim() !== '' && isPlainNumber(cell))) return false;
  return row.some((cell) => (kind === 'products' ? productFieldOf(cell) : partyFieldOf(cell)) !== null);
}

/** What a cell holds: a number, nothing (`null`), or text nobody should guess at, which the server refuses by name. */
interface CellNumber {
  value: number | string | null;
  problem?: string;
}

/** Spreadsheets write whole numbers as «12.0» and «95000.00». */
const withoutEmptyDecimals = (raw: string) => raw.trim().replace(/[.٫](?:0|۰){1,2}$/, '');

function readCount(raw: string): CellNumber {
  const read = readTypedNumber(withoutEmptyDecimals(raw));
  return read.problem ? { value: raw, problem: read.problem[0] } : { value: read.value };
}

const RIAL = /ریال|rial|irr/i;
const unitOfColumn = (header = '') => (RIAL.test(header) ? 'ریال' : 'تومان');

/** An amount in rial. It is toman in the file unless its column or the cell itself says rial. */
function readAmount(raw: string, header: string): CellNumber {
  const inRial = RIAL.test(header) || RIAL.test(raw);
  const text = withoutEmptyDecimals(raw.replace(/\s*(?:ریال|rial|irr)\s*$/i, ''));
  const read = readTypedNumber(text, { decimals: inRial ? 0 : 1 });
  if (read.problem) return { value: raw, problem: read.problem[0] };
  return { value: read.value === null ? null : inRial ? read.value : Math.round(read.value * 10) };
}

const amountText = (cell: CellNumber, empty: string) =>
  typeof cell.value === 'number' ? formatToman(cell.value) : cell.value === null ? empty : `«${cell.value}»`;

const fa = (n: number) => toPersianDigits(n);
const SCRIM = 'overlay-scrim scrim-blur fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4';
const PANEL = 'overlay-surface soft-card w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden';
const QUIET_BUTTON = 'min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer disabled:opacity-40';
const MAIN_BUTTON = 'min-h-[44px] px-5 rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-40';
const LINK_BUTTON = 'min-h-[44px] px-2 text-xs text-[var(--brand-primary)] font-medium cursor-pointer disabled:opacity-40';

/** The same note on many rows is said once, with how many rows and the first few names. */
function groupNotes(rows: ImportStagePreviewRow[], pick: (row: ImportStagePreviewRow) => string[]): Array<{ text: string; count: number; names: string[] }> {
  const groups = new Map<string, { text: string; count: number; names: string[] }>();
  for (const row of rows) {
    for (const text of pick(row)) {
      const group = groups.get(text) ?? { text, count: 0, names: [] };
      group.count += 1;
      if (group.names.length < 3 && row.name) group.names.push(row.name);
      groups.set(text, group);
    }
  }
  return [...groups.values()];
}

export function ImportWizardModal({
  open,
  defaultKind = 'parties',
  existingParties,
  existingProducts,
  onClose,
  onOpenHistoricalDocument,
  onOpenWorkbookIntelligence,
  onImportRows,
  onCommitImport,
  onListBatches,
  onGetBatch,
}: ImportWizardModalProps) {
  const { t } = useI18n();
  const [kind, setKind] = useState<ImportEntityKind>(defaultKind);
  const [rawText, setRawText] = useState('');
  /** `null`: nobody said, so the first row is looked at. */
  const [headingChoice, setHeadingChoice] = useState<boolean | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [postStock, setPostStock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState('manual-entry.csv');
  const [stagedBatch, setStagedBatch] = useState<ImportStageResult | null>(null);
  const [allRowsOpen, setAllRowsOpen] = useState(false);
  const [done, setDone] = useState<ImportCommitResult | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState<ImportBatchHistoryItem[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Columns a person chose by hand; the rest follow the headings.
  const [partyColsOverride, setPartyColsOverride] = useState<Partial<PartyColumns>>({});
  const [productColsOverride, setProductColsOverride] = useState<Partial<ProductColumns>>({});

  const chooseKind = (next: ImportEntityKind) => {
    setKind(next);
    setPartyColsOverride({});
    setProductColsOverride({});
    setColumnsOpen(false);
  };

  // Opened from the goods page it is a list of goods, from the customers a list of parties: each time it opens.
  // A list pasted for the other kind does not follow.
  useEffect(() => {
    if (!open) return;
    setKind((current) => {
      if (current === defaultKind) return current;
      setRawText('');
      setStagedBatch(null);
      setPartyColsOverride({});
      setProductColsOverride({});
      return defaultKind;
    });
  }, [open, defaultKind]);

  const parsedGrid = useMemo(() => {
    if (!open) return { headers: [] as string[], dataRows: [] as string[][], hasHeadings: false };
    const text = rawText.replace(/^\uFEFF/, '');
    const delim = detectDelimiter(text);
    const allRows = parseCsvRows(text, delim);
    if (allRows.length === 0) return { headers: [] as string[], dataRows: [] as string[][], hasHeadings: false };
    // A loop, not Math.max(...spread): spreading a huge array overflows the call stack.
    let maxCols = 0;
    for (const r of allRows) if (r.length > maxCols) maxCols = r.length;
    const firstRow = allRows[0] ?? [];
    const hasHeadings = headingChoice ?? looksLikeHeadings(firstRow, kind);
    const headers = hasHeadings
      ? firstRow.map((c, idx) => c || `ستون ${fa(idx + 1)}`)
      : Array.from({ length: maxCols }, (_, idx) => `ستون ${fa(idx + 1)}`);
    const dataRows = hasHeadings ? allRows.slice(1) : allRows;
    return { headers, dataRows, hasHeadings };
  }, [open, rawText, headingChoice, kind]);

  const partyMapping = useMemo<PartyColumns>(
    () => ({ ...guessPartyColumnMap(parsedGrid.headers), ...partyColsOverride }),
    [parsedGrid.headers, partyColsOverride]
  );
  const productMapping = useMemo<ProductColumns>(
    () => ({ ...guessProductColumnMap(parsedGrid.headers), ...productColsOverride }),
    [parsedGrid.headers, productColsOverride]
  );

  const previewRows = useMemo(() => {
    // The modal stays mounted while closed; do not rebuild the duplicate-lookup Sets for it.
    if (!open) return [];
    const existingPartyNames = new Set(existingParties.map((p) => normalizePersianText(p.name)));
    const existingPartyPhones = new Set(
      existingParties.map((p) => toAsciiDigits(p.phone).replace(/\D/g, '')).filter((d) => d.length >= 7)
    );
    const existingProductNames = new Set(existingProducts.map((p) => normalizePersianText(p.name)));
    const existingProductSkus = new Set(
      existingProducts.map((p) => p.sku.trim().toLowerCase()).filter(Boolean)
    );

    if (kind === 'parties') {
      return parsedGrid.dataRows.map((cols, idx) => {
        const name = (cols[partyMapping.nameCol] ?? '').trim();
        const phone = partyMapping.phoneCol >= 0 ? toAsciiDigits(cols[partyMapping.phoneCol] ?? '').trim() : '';
        const typeRaw = partyMapping.typeCol >= 0 ? normalizePersianText(cols[partyMapping.typeCol] ?? '') : '';
        const partyType =
          typeRaw.includes('تامین') || typeRaw.includes('فروشنده') || typeRaw.includes('supplier')
            ? 'supplier'
            : 'customer';
        const cleanDigits = phone.replace(/\D/g, '');
        const isDuplicate =
          (name.length > 0 && existingPartyNames.has(normalizePersianText(name))) ||
          (cleanDigits.length >= 7 && existingPartyPhones.has(cleanDigits));
        return {
          rowIndex: idx + 1,
          name,
          phone,
          type: partyType,
          isDuplicate,
          isValid: name.length >= 2,
        };
      });
    }

    return parsedGrid.dataRows.map((cols, idx) => {
      const cell = (col: number) => (col >= 0 ? (cols[col] ?? '') : '');
      const name = cell(productMapping.nameCol).trim();
      const price = readAmount(cell(productMapping.priceCol), parsedGrid.headers[productMapping.priceCol] ?? '');
      const cost = readAmount(cell(productMapping.costCol), parsedGrid.headers[productMapping.costCol] ?? '');
      const qty = readCount(cell(productMapping.qtyCol));
      const unit = cell(productMapping.unitCol).trim() || 'عدد';
      const sku = cell(productMapping.skuCol).trim();
      const isDuplicate =
        (name.length > 0 && existingProductNames.has(normalizePersianText(name))) ||
        (sku.length > 0 && existingProductSkus.has(sku.toLowerCase()));
      return {
        rowIndex: idx + 1,
        name,
        sku,
        barcode: cell(productMapping.barcodeCol).trim(),
        category: cell(productMapping.categoryCol).trim(),
        brand: cell(productMapping.brandCol).trim(),
        price,
        cost,
        qty,
        unit,
        problem: price.problem ?? cost.problem ?? qty.problem,
        isDuplicate,
        isValid: name.length >= 2 && !price.problem && !cost.problem && !qty.problem,
      };
    });
  }, [open, kind, parsedGrid.dataRows, parsedGrid.headers, partyMapping, productMapping, existingParties, existingProducts]);

  // Preserve every parsed source row for server-side validation and provenance.
  // Client preview is advisory; it never decides which source rows disappear.
  const rowsToSubmit = previewRows;
  const duplicateCount = previewRows.filter((r) => r.isDuplicate).length;
  const troubleCount = previewRows.filter((r) => !r.isValid).length;
  const stockRowCount = previewRows.filter((r) => 'qty' in r && typeof r.qty.value === 'number' && r.qty.value > 0).length;

  if (!open) return null;

  const isGoods = kind === 'products';
  const fields: Array<ColumnField<string>> = isGoods ? PRODUCT_FIELDS : PARTY_FIELDS;
  const mapping = (isGoods ? productMapping : partyMapping) as unknown as Record<string, number>;
  const setColumn = (key: string, col: number) =>
    isGoods ? setProductColsOverride((prev) => ({ ...prev, [key]: col })) : setPartyColsOverride((prev) => ({ ...prev, [key]: col }));
  const fieldLabel = (field: ColumnField<string>) =>
    field.money && mapping[field.key] >= 0 ? `${field.label} (${unitOfColumn(parsedGrid.headers[mapping[field.key]])})` : field.label;

  const handleFilePick = async (file: File) => {
    setErrorMsg(null);
    setStagedBatch(null);
    setSourceName(file.name || 'uploaded-file.csv');
    try {
      const text = await file.text();
      setRawText(text);
    } catch {
      setErrorMsg(t('خواندن فایل ناموفق بود. لطفاً خروجی CSV (UTF-8) انتخاب کنید.', 'Could not read file.'));
    }
  };

  const handleConfirmImport = async () => {
    if (rowsToSubmit.length === 0 || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const payload = rowsToSubmit.map((r) => {
        if ('phone' in r) {
          return { name: r.name, phone: r.phone, type: r.type };
        }
        return {
          name: r.name,
          sku: r.sku || undefined,
          barcode: r.barcode || undefined,
          category: r.category || undefined,
          brand: r.brand || undefined,
          unitPriceRial: r.price.value ?? 0,
          costPriceRial: r.cost.value,
          stockQty: r.qty.value ?? 0,
          unit: r.unit,
        };
      });
      const staged = await onImportRows(kind, payload, sourceName, isGoods ? { postOpeningStock: postStock && stockRowCount > 0 } : undefined);
      setAllRowsOpen(false);
      setStagedBatch(staged);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('خطا در ورود داده‌ها', 'Import failed'));
    } finally {
      setBusy(false);
    }
  };

  const finish = () => {
    setRawText('');
    setStagedBatch(null);
    setDone(null);
    onClose();
  };

  const handleCommitImport = async () => {
    if (!stagedBatch || busy || stagedBatch.readyRows === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const committed = await onCommitImport(stagedBatch.batchId);
      // What is left to complete is named before the window goes; with nothing left, it just closes.
      if (committed?.reviewRows?.length) {
        setRawText('');
        setDone(committed);
      } else {
        finish();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('ثبت قطعی بسته ورود ناموفق بود.', 'Import commit failed.'));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadHistory = async () => {
    setHistoryBusy(true);
    setErrorMsg(null);
    try {
      const batches = await onListBatches();
      setHistoryRows(batches);
      setHistoryOpen(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'بازیابی تاریخچه ورود ناموفق بود.');
    } finally {
      setHistoryBusy(false);
    }
  };

  const handleOpenHistoryBatch = async (batchId: string) => {
    setHistoryBusy(true);
    setErrorMsg(null);
    try {
      const batch = await onGetBatch(batchId);
      setSourceName(batch.sourceName ?? batch.batchId);
      setAllRowsOpen(false);
      setStagedBatch(batch);
      setHistoryOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'بازیابی جزئیات بسته ورود ناموفق بود.');
    } finally {
      setHistoryBusy(false);
    }
  };

  if (done) {
    const goods = stagedBatch?.kind !== 'parties';
    const stock = done.openingStock;
    return (
      <div className={SCRIM}>
        <div role="dialog" aria-modal="true" aria-labelledby="import-done-title" className={PANEL}>
          <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-[var(--status-success)]" />
            <h2 id="import-done-title" className="text-base font-bold">{`${fa(done.importedCount)} ${goods ? 'کالا' : 'طرف‌حساب'} ثبت شد`}</h2>
          </div>
          <div className="scroll-edge-fade p-5 overflow-y-auto space-y-4 text-xs">
            {stock && stock.products > 0 && (
              <p className="leading-relaxed">{`موجودی اولیهٔ ${fa(stock.products)} کالا به ارزش ${formatToman(stock.valueRial)} وارد انبار شد.`}</p>
            )}
            <div className="space-y-2">
              <div className="font-semibold">{`${fa(done.reviewRows?.length ?? 0)} مورد را بعداً کامل کنید`}</div>
              <div className="rounded-2xl border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)] overflow-hidden">
                <PagedItems items={done.reviewRows ?? []} pageSize={8} resetKey={done.batchId} pagerClassName="px-4 pb-3">{(row) => (
                  <div key={row.rowIndex} className="p-3 space-y-1">
                    <span className="font-semibold">{row.name}</span>
                    <div className="text-[var(--text-secondary)] leading-relaxed">{row.reason.join(' ')}</div>
                  </div>
                )}</PagedItems>
              </div>
            </div>
          </div>
          <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] flex justify-end">
            <button type="button" onClick={finish} className={MAIN_BUTTON}>بستن</button>
          </div>
        </div>
      </div>
    );
  }

  if (historyOpen) {
    return (
      <div className={SCRIM}>
        <div role="dialog" aria-modal="true" aria-labelledby="import-history-title" className={PANEL}>
          <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
            <div>
              <h2 id="import-history-title" className="text-base font-bold">ورودهای پیشین</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">فهرست‌هایی که پیش‌تر به همین کسب‌وکار داده شده است</p>
            </div>
            <button type="button" onClick={() => setHistoryOpen(false)} aria-label="بازگشت" className="w-11 h-11 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="scroll-edge-fade p-5 overflow-y-auto space-y-2 text-xs">
            {historyRows.length === 0 && (
              <div className="p-5 rounded-xl bg-[var(--bg-canvas)] text-center text-[var(--text-secondary)]">هنوز فهرستی وارد نشده است.</div>
            )}
            <PagedItems items={historyRows}>{(batch) => (
              <button
                key={batch.batchId}
                type="button"
                disabled={historyBusy}
                onClick={() => handleOpenHistoryBatch(batch.batchId)}
                className="w-full p-3 rounded-xl border border-[var(--border-hairline)] hover:border-[var(--brand-primary)]/40 bg-[var(--bg-canvas)] text-start flex items-center justify-between gap-3 cursor-pointer disabled:opacity-40"
              >
                <div className="min-w-0 space-y-1">
                  <div className="font-semibold truncate">{batch.kind === 'parties' ? 'مشتریان و تأمین‌کنندگان' : 'کالاها'}</div>
                  <div className="text-[var(--text-secondary)]">{`${fa(batch.totalRows)} ردیف، ${new Date(batch.createdAtIso).toLocaleDateString('fa-IR')}`}</div>
                </div>
                <div className="shrink-0 text-end">
                  <div className={batch.status === 'committed' ? 'text-[var(--status-success)]' : 'text-[var(--status-warning)]'}>
                    {batch.status === 'committed' ? `${fa(batch.importedRows)} ردیف ثبت شد` : 'هنوز ثبت نشده'}
                  </div>
                </div>
              </button>
            )}</PagedItems>
            {errorMsg && <div role="alert" className="text-[var(--status-danger)]">{errorMsg}</div>}
          </div>
          <div className="px-5 py-3 border-t border-[var(--border-hairline)] flex justify-between items-center">
            <button type="button" onClick={() => setHistoryOpen(false)} className={QUIET_BUTTON}>بازگشت</button>
            <button type="button" disabled={historyBusy} onClick={handleLoadHistory} className={QUIET_BUTTON}>
              {historyBusy ? 'در حال بارگذاری...' : 'به‌روزرسانی'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (stagedBatch) {
    const goods = stagedBatch.kind !== 'parties';
    const thing = goods ? 'کالا' : 'طرف‌حساب';
    const stock = stagedBatch.openingStock;
    const committed = stagedBatch.status === 'committed';
    const statusLabel = (status: ImportStagePreviewRow['status']) => {
      if (status === 'ready') return 'آماده';
      if (status === 'duplicate') return 'تکراری';
      if (status === 'invalid') return 'نامعتبر';
      if (status === 'imported_review_required') return 'ثبت‌شده، ناتمام';
      return 'ثبت‌شده';
    };
    const refused = groupNotes(stagedBatch.previewRows.filter((row) => row.status === 'invalid'), (row) => (row.errors.length ? row.errors : ['خوانده نشد.']));
    const doubles = stagedBatch.previewRows.filter((row) => row.status === 'duplicate');
    const notes = groupNotes(stagedBatch.previewRows.filter((row) => row.status === 'ready'), (row) => row.warnings);
    const namesOf = (names: string[], count: number) =>
      count > names.length ? `${names.join('، ')} و ${fa(count - names.length)} ردیف دیگر` : names.join('، ');
    return (
      <div className={SCRIM}>
        <div role="dialog" aria-modal="true" aria-labelledby="import-review-title" className={PANEL}>
          <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-3">
            <div>
              <h2 id="import-review-title" className="text-base font-bold">{committed ? 'این فهرست ثبت شده است' : 'پیش از ثبت، یک نگاه'}</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">{committed ? 'چیزی برای ثبت دوباره نمانده است.' : 'هنوز چیزی ثبت نشده است.'}</p>
            </div>
            <button type="button" onClick={onClose} aria-label="بستن" className="w-11 h-11 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="scroll-edge-fade p-5 overflow-y-auto space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { label: 'همهٔ ردیف‌ها', value: stagedBatch.totalRows },
                { label: 'آمادهٔ ثبت', value: stagedBatch.readyRows },
                { label: 'تکراری', value: stagedBatch.duplicateRows },
                { label: 'نامعتبر', value: stagedBatch.invalidRows },
              ].map((item) => (
                <div key={item.label} className="rounded-2xl bg-[var(--bg-canvas)] p-3">
                  <div className="text-[var(--text-secondary)]">{item.label}</div>
                  <div className="text-xl font-bold tabular-nums mt-1">{fa(item.value)}</div>
                </div>
              ))}
            </div>

            {goods && stock && (stock.rows > 0 || stock.withoutCost > 0) && (
              <div className="rounded-2xl bg-[var(--brand-primary-soft)] p-3.5 space-y-1.5 leading-relaxed">
                {stock.rows > 0 && (
                  <p className="font-semibold">{`موجودی اولیهٔ ${fa(stock.rows)} کالا به ارزش ${formatToman(stock.valueRial)} در انبار پیش‌فرض ثبت می‌شود و سندش زده می‌شود.`}</p>
                )}
                {stock.withoutCost > 0 && (
                  <p>{`${fa(stock.withoutCost)} کالا بهای خرید ندارد؛ خودش ثبت می‌شود ولی موجودی‌اش نه. بعداً از صفحهٔ همان کالا واردش کنید.`}</p>
                )}
              </div>
            )}

            {(refused.length > 0 || doubles.length > 0 || notes.length > 0) && (
              <div className="space-y-2">
                {refused.map((group) => (
                  <div key={`e-${group.text}`} className="rounded-2xl border border-[var(--border-hairline)] p-3 space-y-1">
                    <div className="font-semibold text-[var(--status-danger)]">{`${fa(group.count)} ردیف ثبت نمی‌شود: ${group.text}`}</div>
                    {group.names.length > 0 && <div className="text-[var(--text-secondary)]">{namesOf(group.names, group.count)}</div>}
                  </div>
                ))}
                {doubles.length > 0 && (
                  <div className="rounded-2xl border border-[var(--border-hairline)] p-3 space-y-1">
                    <div className="font-semibold text-[var(--brand-gold)]">{`${fa(doubles.length)} ردیف تکراری است و ثبت نمی‌شود`}</div>
                    <div className="text-[var(--text-secondary)]">{namesOf(doubles.slice(0, 3).map((row) => row.name).filter(Boolean), doubles.length)}</div>
                  </div>
                )}
                {notes.map((group) => (
                  <div key={`w-${group.text}`} className="rounded-2xl border border-[var(--border-hairline)] p-3 space-y-1">
                    <div className="font-semibold">{`${fa(group.count)} ردیف: ${group.text}`}</div>
                    {group.names.length > 0 && <div className="text-[var(--text-secondary)]">{namesOf(group.names, group.count)}</div>}
                  </div>
                ))}
              </div>
            )}

            <button type="button" aria-expanded={allRowsOpen} onClick={() => setAllRowsOpen((v) => !v)} className={LINK_BUTTON}>
              {allRowsOpen ? 'بستن فهرست ردیف‌ها' : 'دیدن همهٔ ردیف‌ها'}
            </button>
            {allRowsOpen && (
              <div className="rounded-2xl border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)] overflow-hidden">
                <PagedItems items={stagedBatch.previewRows} pageSize={8} resetKey={stagedBatch.batchId} pagerClassName="px-4 pb-3">{(row) => (
                  <div key={row.rowIndex} className="p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-semibold min-w-0 truncate">{row.name || 'بدون نام'}</span>
                      <span className={row.status === 'ready' ? 'text-[var(--status-success)]' : row.status === 'duplicate' ? 'text-[var(--brand-gold)]' : 'text-[var(--status-danger)]'}>
                        {statusLabel(row.status)}
                      </span>
                    </div>
                    {row.warnings.length > 0 && <div className="text-[var(--text-secondary)]">{row.warnings.join(' ')}</div>}
                    {row.errors.length > 0 && <div className="text-[var(--status-danger)]">{row.errors.join(' ')}</div>}
                  </div>
                )}</PagedItems>
              </div>
            )}
            {errorMsg && <div role="alert" className="text-[var(--status-danger)] font-medium">{errorMsg}</div>}
          </div>
          <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3">
            <button type="button" disabled={busy} onClick={() => { setStagedBatch(null); setErrorMsg(null); }} className={QUIET_BUTTON}>
              بازگشت و اصلاح
            </button>
            {committed ? (
              <button type="button" onClick={onClose} className={MAIN_BUTTON}>بستن</button>
            ) : (
              <button type="button" disabled={busy || stagedBatch.readyRows === 0} onClick={handleCommitImport} className={MAIN_BUTTON}>
                {busy ? 'در حال ثبت...' : `ثبت ${fa(stagedBatch.readyRows)} ${thing}${goods && stock && stock.rows > 0 ? ' و موجودی اولیه' : ''}`}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const found = fields.filter((field) => mapping[field.key] >= 0);
  const absent = fields.filter((field) => mapping[field.key] < 0 && field.absent !== null);
  const hasRows = previewRows.length > 0;

  return (
    <div className={SCRIM} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="import-title" onClick={(e) => e.stopPropagation()} className={PANEL}>
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <FileSpreadsheet className="w-5 h-5 text-[var(--brand-gold)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <h2 id="import-title" className="text-base font-bold">ورود گروهی از فهرست</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                ستون‌ها را در اکسل انتخاب و کپی کنید و همین‌جا بچسبانید. پیش از ثبت، همه‌چیز را می‌بینید.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label={t('بستن', 'Close')} className="w-11 h-11 shrink-0 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="scroll-edge-fade p-5 overflow-y-auto space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 rounded-full bg-[var(--bg-surface-muted)]">
              {([['products', 'کالاها'], ['parties', 'مشتریان و تأمین‌کنندگان']] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={kind === value}
                  onClick={() => chooseKind(value)}
                  className={`min-h-[36px] px-4 rounded-full font-medium cursor-pointer ${
                    kind === value ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] font-medium cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
              <span>یا فایل CSV بدهید</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFilePick(file);
                e.target.value = '';
              }}
            />
          </div>

          <textarea
            rows={hasRows ? 3 : 6}
            aria-label="فهرست"
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={
              isGoods
                ? 'نام کالا، قیمت فروش، بهای خرید، موجودی، واحد، دسته\nچای لاهیجان، ۴۵۰۰۰۰، ۳۸۰۰۰۰، ۲۵، بسته، چای\nبرنج هاشمی، ۹۸۰۰۰۰، ۸۶۰۰۰۰، ۱۰، کیسه، برنج'
                : 'نام، تلفن، نوع\nآقای حسینی، ۰۹۱۲۳۳۳۴۴۵۵، مشتری\nپخش البرز، ۰۲۱۸۸۷۷۶۶۵۵، تامین'
            }
            className="w-full p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs leading-relaxed tabular-nums"
          />
          {!hasRows && (
            <p className="text-[var(--text-secondary)] leading-relaxed">
              {isGoods
                ? 'فقط نام لازم است. قیمت، بهای خرید، موجودی، واحد، دسته، برند، بارکد و کد را اگر در فهرست باشد برمی‌دارد؛ ترتیب ستون‌ها مهم نیست و قیمت‌ها تومان خوانده می‌شود مگر ستون بگوید ریال.'
                : 'فقط نام لازم است. تلفن و نوع (مشتری یا تأمین‌کننده) را اگر در فهرست باشد برمی‌دارد.'}
            </p>
          )}

          {hasRows && (
            <div className="rounded-2xl bg-[var(--bg-canvas)] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold">این ستون‌ها را شناخت</div>
                <button type="button" aria-expanded={columnsOpen} onClick={() => setColumnsOpen((v) => !v)} className="min-h-[36px] px-3 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-medium cursor-pointer">
                  {columnsOpen ? 'بستن' : 'تغییر ستون‌ها'}
                </button>
              </div>
              <ul role="list" aria-label="ستون‌های شناخته‌شده" className="flex flex-wrap gap-1.5">
                {found.map((field) => (
                  <li key={field.key} className="px-3 py-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)]">{fieldLabel(field)}</li>
                ))}
              </ul>
              {absent.length > 0 && (
                <p className="text-[var(--text-secondary)] leading-relaxed">
                  {`در فهرست نبود: ${absent.map((field) => (field.absent === 'ندارد' ? field.label : `${field.label} (${field.absent})`)).join('، ')}`}
                </p>
              )}
              {columnsOpen && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                  {fields.map((field) => (
                    <div key={field.key} className="space-y-1">
                      <span aria-hidden="true" className="text-[var(--text-secondary)]">{fieldLabel(field)}</span>
                      <select
                        aria-label={`ستون ${field.label}`}
                        value={mapping[field.key]}
                        onChange={(e) => setColumn(field.key, Number(e.target.value))}
                        className="w-full min-h-[40px] px-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                      >
                        {field.absent !== null && <option value={-1}>{field.absent === 'ندارد' ? 'در فهرست نیست' : field.absent}</option>}
                        {parsedGrid.headers.map((h, i) => (
                          <option key={i} value={i}>{h}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              )}
              <label className="flex items-center gap-2 cursor-pointer min-h-[32px]">
                <input type="checkbox" checked={parsedGrid.hasHeadings} onChange={(e) => setHeadingChoice(e.target.checked)} />
                <span>ردیف اول عنوان ستون‌هاست</span>
              </label>
            </div>
          )}

          {isGoods && stockRowCount > 0 && (
            <label className="flex items-start gap-2.5 rounded-2xl bg-[var(--brand-primary-soft)] p-3.5 cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={postStock} onChange={(e) => setPostStock(e.target.checked)} />
              <span className="space-y-1 leading-relaxed">
                <span className="block font-semibold">موجودی اولیه هم ثبت شود</span>
                <span className="block text-[var(--text-secondary)]">
                  {`${fa(stockRowCount)} کالا در این فهرست موجودی دارد. هر کدام که بهای خرید دارد در انبار پیش‌فرض می‌نشیند؛ جمعش را پیش از ثبت می‌بینید.`}
                </span>
              </span>
            </label>
          )}

          {hasRows && (
            <div className="rounded-2xl border border-[var(--border-hairline)] overflow-hidden">
              <div className="px-3.5 py-2.5 bg-[var(--bg-canvas)] flex flex-wrap items-center justify-between gap-2 font-semibold">
                <span>{`${fa(previewRows.length)} ردیف خوانده شد${troubleCount > 0 ? `، ${fa(troubleCount)} ردیف ایراد دارد` : ''}`}</span>
                {duplicateCount > 0 && (
                  <span className="text-[var(--brand-gold)] flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>{`${fa(duplicateCount)} ردیف شبیه چیزی است که در برنامه هست`}</span>
                  </span>
                )}
              </div>
              <div className="divide-y divide-[var(--border-hairline)]">
                <PagedItems<(typeof previewRows)[number]> items={previewRows} pageSize={6} pagerClassName="px-3.5 pb-2.5">{(row) => (
                  <div key={row.rowIndex} className="px-3.5 py-2.5 flex items-center justify-between gap-3 tabular-nums">
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold truncate">{row.name || '—'}</div>
                      <div className="text-[var(--text-secondary)] truncate">
                        {'phone' in row
                          ? `${row.type === 'supplier' ? 'تأمین‌کننده' : 'مشتری'}، ${row.phone ? toPersianDigits(row.phone) : 'بدون تلفن'}`
                          : [
                              `فروش ${amountText(row.price, 'بدون قیمت')}`,
                              `بهای ${amountText(row.cost, 'نامشخص')}`,
                              typeof row.qty.value === 'number' && row.qty.value > 0 ? `${fa(row.qty.value)} ${row.unit}` : `واحد ${row.unit}`,
                              row.category,
                              row.brand,
                            ].filter(Boolean).join('، ')}
                      </div>
                    </div>
                    <div className="shrink-0">
                      {!row.isValid ? (
                        <span className="text-[var(--status-danger)]">
                          نامعتبر{'problem' in row && row.problem ? `: ${row.problem}` : ''}
                        </span>
                      ) : row.isDuplicate ? (
                        <span className="text-[var(--brand-gold)]">تکراری</span>
                      ) : (
                        <span className="text-[var(--status-success)] inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>آماده</span>
                        </span>
                      )}
                    </div>
                  </div>
                )}</PagedItems>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-1 text-[var(--text-secondary)]">
            <span>راه‌های دیگر:</span>
            {onOpenWorkbookIntelligence && (
              <button type="button" onClick={onOpenWorkbookIntelligence} className={LINK_BUTTON}>فایل اکسل با کمک دستیار</button>
            )}
            {onOpenHistoricalDocument && (
              <button type="button" onClick={onOpenHistoricalDocument} className={LINK_BUTTON}>عکس یا PDF سند قدیمی</button>
            )}
            <button type="button" onClick={handleLoadHistory} disabled={historyBusy} className={LINK_BUTTON}>ورودهای پیشین</button>
          </div>

          {errorMsg && <div role="alert" className="text-[var(--status-danger)] font-medium">{errorMsg}</div>}
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} className={QUIET_BUTTON}>
            {t('انصراف', 'Cancel')}
          </button>
          <button type="button" disabled={busy || rowsToSubmit.length === 0} onClick={handleConfirmImport} className={MAIN_BUTTON}>
            {busy ? 'در حال بررسی...' : 'بررسی نهایی'}
          </button>
        </div>
      </div>
    </div>
  );
}
