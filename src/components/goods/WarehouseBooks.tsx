import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { ageWords } from '../../lib/invoiceCopies.ts';
import { movementRows, narrowMovements, stockRows, type MovementKind, type MovementRow } from '../../lib/warehouseDesk.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { count } from './productFacts.tsx';

const STEP = 40;
/** As many movements as the server sends; at that many, older ones exist and are not here. */
const MOVEMENTS_SENT = 250;

const MORE_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium';

interface BooksProps {
  workspace: WorkspaceSnapshot;
  /** The warehouse whose card is pressed; every warehouse when none is. */
  warehouseId: string;
}

/** What is on the shelves, as a list a person reads: the goods by name, how many, and where. */
export function WarehouseHoldings({ workspace, warehouseId }: BooksProps) {
  const [typed, setTyped] = useState('');
  const [shown, setShown] = useState(STEP);
  useEffect(() => setShown(STEP), [typed, warehouseId]);
  const { rows, none } = useMemo(
    () => stockRows(workspace.products, workspace.warehouses, workspace.warehouseStock, { warehouseId: warehouseId || undefined, typed }),
    [workspace.products, workspace.warehouses, workspace.warehouseStock, warehouseId, typed],
  );
  const place = workspace.warehouses.find((w) => w.id === warehouseId);
  const rest = rows.length - shown;

  return (
    <section role="region" aria-label="موجودی انبار" className="soft-card space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-bold">{place ? `موجودی ${place.name}` : workspace.warehouses.length > 1 ? 'موجودی همهٔ انبارها' : 'موجودی انبار'}</h2>
        <label className="relative min-w-0 flex-1 basis-56 sm:max-w-xs">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
          <input
            type="search"
            aria-label="پیدا کردن کالا در موجودی"
            placeholder="نام کالا، کد یا بارکد"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
          />
        </label>
      </div>

      {rows.length === 0 ? (
        <p className="px-1 py-2 text-[13px] leading-6 text-[var(--text-secondary)]">{typed.trim() ? 'کالایی با این نام پیدا نشد.' : place ? 'این انبار خالی است.' : 'هنوز کالایی در انبار نیست.'}</p>
      ) : (
        <div className="divide-y divide-[var(--border-hairline)]">
          {rows.slice(0, shown).map((row) => (
            <div key={row.id} data-stock-row className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold">{row.name}</div>
                {row.places.length > 0 && (
                  <div className="truncate text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{row.places.map((p) => `${p.name} ${count(p.qty)}`).join('، ')}</div>
                )}
              </div>
              <div className={`shrink-0 text-[14px] font-bold tabular-nums ${row.qty < 0 ? 'text-[var(--status-danger)]' : row.qty === 0 ? 'font-normal text-[var(--text-tertiary)]' : ''}`}>
                {row.qty === 0 ? 'ناموجود' : row.qty < 0 ? `منفی ${count(-row.qty)} ${row.unit}` : `${count(row.qty)} ${row.unit}`}
              </div>
            </div>
          ))}
        </div>
      )}

      {rest > 0 && (
        <div className="flex justify-center">
          <button type="button" onClick={() => setShown((n) => n + STEP)} className={MORE_BUTTON}>
            {`${count(Math.min(STEP, rest))} کالای دیگر`}
          </button>
        </div>
      )}
      {none > 0 && rest <= 0 && <p className="px-1 text-[12px] leading-5 text-[var(--text-secondary)]">{`${count(none)} کالا موجودی ندارد.`}</p>}
    </section>
  );
}

const KINDS: Array<{ id: MovementKind | ''; label: string }> = [
  { id: '', label: 'همه' },
  { id: 'in', label: 'ورود' },
  { id: 'out', label: 'خروج' },
  { id: 'move', label: 'انتقال' },
  { id: 'count', label: 'شمارش و اصلاح' },
];

/** The amount of a movement: signed, except a transfer told as one line, which only moved. */
function Amount({ row }: { row: MovementRow }) {
  const whole = row.kind === 'move' && row.warehouseIds.length > 1;
  const tone = whole || row.qty === 0 ? '' : row.qty > 0 ? 'text-[var(--status-success)]' : 'text-[var(--status-danger)]';
  return (
    <div className={`shrink-0 text-[14px] font-bold tabular-nums ${tone}`}>
      <span dir="ltr">{`${whole || row.qty === 0 ? '' : row.qty > 0 ? '+' : '−'}${count(Math.abs(row.qty))}`}</span>
      {row.unit ? ` ${row.unit}` : ''}
    </div>
  );
}

/** What came in, went out, moved or was counted, each in one line of plain words. */
export function StockMoves({ workspace, warehouseId }: BooksProps) {
  const [kind, setKind] = useState<MovementKind | ''>('');
  const [shown, setShown] = useState(STEP);
  useEffect(() => setShown(STEP), [kind, warehouseId]);
  const all = useMemo(
    () => movementRows(workspace.inventoryMovements, workspace.products, workspace.warehouses, workspace.transferTargets),
    [workspace.inventoryMovements, workspace.products, workspace.warehouses, workspace.transferTargets],
  );
  const rows = useMemo(() => narrowMovements(all, { warehouseId: warehouseId || undefined, kind: kind || undefined }), [all, warehouseId, kind]);
  const rest = rows.length - shown;
  const now = Date.now();

  return (
    <section role="region" aria-label="گردش انبار" className="soft-card space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-bold">گردش انبار</h2>
        {all.length > 0 && (
          <div role="group" aria-label="نوع گردش" className="flex max-w-full items-center gap-1.5 overflow-x-auto py-0.5">
            {KINDS.map((k) => (
              <button
                key={k.id || 'all'}
                type="button"
                aria-pressed={kind === k.id}
                onClick={() => setKind(k.id)}
                className={`min-h-11 shrink-0 cursor-pointer rounded-full px-3.5 text-[13px] sm:min-h-9 ${kind === k.id ? 'bg-[var(--brand-primary)] font-bold text-[var(--text-on-brand)]' : 'bg-[var(--bg-surface-muted)]'}`}
              >
                {k.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="px-1 py-2 text-[13px] leading-6 text-[var(--text-secondary)]">{all.length === 0 ? 'هنوز گردشی ثبت نشده است.' : 'گردشی با این نشانه نیست.'}</p>
      ) : (
        <div className="divide-y divide-[var(--border-hairline)]">
          {rows.slice(0, shown).map((row) => (
            <div key={row.id} data-move-row className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold">{row.name}</div>
                <div className="text-[12px] leading-5 text-[var(--text-secondary)]">{[row.words, row.where, row.notes, ageWords(row.at, now)].filter(Boolean).join('، ')}</div>
              </div>
              <Amount row={row} />
            </div>
          ))}
        </div>
      )}

      {rest > 0 && (
        <div className="flex justify-center">
          <button type="button" onClick={() => setShown((n) => n + STEP)} className={MORE_BUTTON}>
            {`${count(Math.min(STEP, rest))} گردش دیگر`}
          </button>
        </div>
      )}
      {workspace.inventoryMovements.length >= MOVEMENTS_SENT && (
        <p className="px-1 text-[12px] leading-5 text-[var(--text-secondary)]">{`فقط ${count(MOVEMENTS_SENT)} گردش تازه‌تر اینجاست.`}</p>
      )}
    </section>
  );
}
