// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeKpiItem } from '../../../services/homeAggregation';
import { roleDesk, type WaitingRow } from '../../../lib/roleDesk';
import type { RoleId } from '../../../engine/osContracts';
import { CalmHome } from '../CalmHome';

const kpi = (over: Partial<HomeKpiItem>): HomeKpiItem =>
  ({
    id: 'k', labelFa: 'نقدینگی', labelEn: 'Liquidity', value: 12_000_000, valueType: 'money_rial',
    formattedFa: '۱٬۲۰۰٬۰۰۰ تومان', formattedEn: '1,200,000 Toman', tone: 'neutral', ...over,
  }) as HomeKpiItem;

const nothing = () => undefined;
function show(isEn: boolean, kpis: HomeKpiItem[], over: Partial<Parameters<typeof CalmHome>[0]> = {}, role: RoleId = 'admin') {
  render(
    <CalmHome
      greeting="سلام" dateLabel="شنبه ۱۲ دی ۱۴۰۵" roleLabel="کارشناس فروش" asOfIso="2026-12-19" isEn={isEn}
      desk={roleDesk(role, () => true)} waiting={[]} onDeskAction={nothing} onOpenWaiting={nothing}
      priorities={[]} kpis={kpis} insights={[]} activities={[]} invoices={[]} partyBalances={[]}
      formatMoney={(rial) => `${rial.toLocaleString('en-US')} IRR`}
      onOpenTarget={nothing} onOpenAllAttention={nothing} onInspectKpi={nothing} onInspectInsight={nothing}
      {...over}
    />
  );
}

describe('calm home: the two money figures', () => {
  afterEach(cleanup);

  it('shows money in English the way the detailed figures below do, in the unit the business chose', () => {
    show(true, [kpi({ id: 'cash' }), kpi({ id: 'due', labelEn: 'Receivables', value: 5_000_000, formattedEn: '500,000 Toman' })]);
    expect(screen.getByRole('button', { name: /Liquidity/ }).textContent).toContain('12,000,000 IRR');
    expect(screen.getByRole('button', { name: /Receivables/ }).textContent).toContain('5,000,000 IRR');
  });

  it('keeps counts and the Persian wording as the detailed figures have them', () => {
    show(true, [kpi({ id: 'n', labelEn: 'Open orders', value: 3, valueType: 'count', formattedEn: '3' })]);
    expect(screen.getByRole('button', { name: /Open orders/ }).textContent).toContain('3');
    cleanup();
    show(false, [kpi({ id: 'cash' }), kpi({ id: 'due', labelFa: 'مطالبات' })]);
    expect(screen.getByRole('button', { name: /نقدینگی/ }).textContent).toContain('۱٬۲۰۰٬۰۰۰ تومان');
  });
});

describe('calm home: the desk of each job', () => {
  afterEach(cleanup);
  const actions = () => within(screen.getByRole('group', { name: 'کارهای من' })).getAllByRole('button').map((button) => button.textContent);

  it('puts the buttons of that job at the top, its own work first', () => {
    const onDeskAction = vi.fn();
    show(false, [], { onDeskAction }, 'sales');
    expect(actions()).toEqual(['فاکتور فروش جدید', 'دریافت از مشتری', 'مشتری جدید', 'برگشت از فروش']);
    fireEvent.click(screen.getByRole('button', { name: 'دریافت از مشتری' }));
    expect(onDeskAction).toHaveBeenCalledWith('settlement');
    cleanup();
    show(false, [], {}, 'warehouse');
    expect(actions()).toEqual(['موجودی و انبار', 'اسکن فاکتور خرید', 'کالای جدید']);
  });

  it('shows no buttons to somebody who may do none of it', () => {
    show(false, [], { desk: roleDesk('sales', () => false) });
    expect(screen.queryByRole('group', { name: 'کارهای من' })).toBeNull();
  });

  it('says what waits for this person before anything else, and opens it', () => {
    const row: WaitingRow = { id: 'approve', textFa: '۳ فاکتور منتظر تأیید شما', textEn: '', tone: 'act', open: 'approvals' };
    const onOpenWaiting = vi.fn();
    show(false, [], {
      waiting: [row], onOpenWaiting,
      priorities: [{ id: 'low', titleFa: '۸۰ کالا زیر حد سفارش', titleEn: '', reasonFa: '', reasonEn: '', severity: 'warning', target: { pillar: 'workflow', subTarget: 'inventory' } } as never],
    });
    const card = screen.getByRole('region', { name: 'منتظر من' });
    expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual([expect.stringContaining('۳ فاکتور منتظر تأیید شما'), expect.stringContaining('۸۰ کالا زیر حد سفارش')]);
    fireEvent.click(within(card).getByRole('button', { name: /منتظر تأیید شما/ }));
    expect(onOpenWaiting).toHaveBeenCalledWith(row);
  });

  it('names the figures for the job, and shows how sales went only to a desk that sells', () => {
    show(false, [kpi({ id: 'n', labelFa: 'اقلام کم‌موجودی', value: 80, valueType: 'count', formattedFa: '۸۰' })], {}, 'warehouse');
    expect(screen.getByRole('region', { name: 'انبار امروز' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('نبض مالی');
    expect(document.body.textContent).not.toContain('فروش ثبت‌شده‌ای نیست');
    cleanup();
    show(false, [], {}, 'sales');
    expect(screen.getByRole('region', { name: 'فروش من' }).textContent).toContain('فروش ثبت‌شده‌ای نیست');
  });

  it('does not list people signing in as the latest work of the business', () => {
    const event = (id: string, eventType: string, titleFa: string) =>
      ({ id, eventType, titleFa, summary: '', actorName: 'کاربر فروش', actorType: 'human', targetType: '', targetId: '', timestampIso: '2026-12-19T08:00:00Z', sourceLabelFa: '' }) as never;
    show(false, [], { activities: [event('1', 'ورود به سیستم', 'ورود به سیستم'), event('2', 'ایجاد پیش‌نویس فاکتور', 'ایجاد پیش‌نویس فاکتور'), event('3', 'خروج از سیستم', 'خروج از سیستم')] });
    expect(document.body.textContent).toContain('ایجاد پیش‌نویس فاکتور');
    expect(document.body.textContent).not.toContain('ورود به سیستم');
    expect(document.body.textContent).not.toContain('خروج از سیستم');
  });

  it('never puts the separating dot beside a number', () => {
    const event = { id: '1', eventType: 'invoice.draft', titleFa: 'ایجاد پیش‌نویس فاکتور', summary: '', actorName: 'کاربر فروش', actorType: 'human', targetType: '', targetId: '', timestampIso: '2026-12-19T08:00:00Z', sourceLabelFa: '' } as never;
    show(false, [kpi({})], { activities: [event] }, 'sales');
    expect(document.body.textContent).not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
  });
});
