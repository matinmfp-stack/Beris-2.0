import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addMember, BIZ, lastAudit, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';

const snap: { value: Record<string, unknown> } = { value: {} };
vi.mock('../../db.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../db.ts')>()),
  getInternalBusinessSnapshot: () =>
    new Proxy({ business: { id: 'biz_team', name: 'تست', settings: {} }, ...snap.value } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : []) }),
}));

import { createAutomationTx, runAutomation, setAutomationEnabled } from '../automationService.ts';
import { getWorkCenterInbox } from '../workCenterService.ts';

let db: DatabaseSync;
let owner: TeamActor;
beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  snap.value = {};
});
const low = { products: [{ id: 'p', name: 'ماکارونی', sku: 'M', unit: 'بسته', stockQty: 1, minStockThreshold: 5, unitPriceRial: 1, costPriceRial: 1 }] };
const rules = () => db.prepare('SELECT id, title, last_result_summary AS r FROM automations').all() as Array<{ id: string; title: string; r: string | null }>;
const card = () => getWorkCenterInbox(db, owner, { pageSize: 50 }).items.find((i) => i.kind === 'ai_mission');

describe('WRK-47, WRK-49: a rule says only what it does', () => {
  it('makes no rule from a sentence it did not understand', () => {
    expect(statusOf(() => createAutomationTx(db, owner, { promptText: 'وقتی فاکتور بالای صد میلیون ثبت شد به من خبر بده' }))).toBe(400);
    expect(statusOf(() => createAutomationTx(db, owner, { promptText: 'هر ماه حقوق کارکنان را پرداخت کن' }))).toBe(400);
    expect(rules()).toHaveLength(0);
  });

  it('says a new rule runs only when the button is pressed', () => {
    const made = createAutomationTx(db, owner, { promptText: 'کالاهای کم‌موجود را نشان بده' });
    expect(made.statusMessage).toContain('فقط با زدن دکمه');
    expect(lastAudit(db).summary).not.toContain('فعال شد');
  });

  it('calls a check a check, with what it found', () => {
    snap.value = low;
    const { automation } = createAutomationTx(db, owner, { promptText: 'کالاهای کم‌موجود را نشان بده' });
    const ran = runAutomation(db, owner, automation.id);
    expect(ran.lastResultSummary).toMatch(/^بررسی انجام شد: ۱ /);
    expect(ran.lastResultSummary).toContain('ماکارونی');
    expect(card()!.statusLabelFa).toBe('بررسی انجام شد');
  });

  it('says there was nothing, instead of completed', () => {
    const { automation } = createAutomationTx(db, owner, { promptText: 'کالاهای کم‌موجود را نشان بده' });
    expect(runAutomation(db, owner, automation.id).lastResultSummary).toMatch(/^موردی نبود/);
    expect(card()!.statusLabelFa).toBe('موردی نبود');
  });

  it('does not run an old rule that asks for something it cannot do', () => {
    snap.value = low;
    db.prepare(
      `INSERT INTO automations (id, business_id, title, prompt_text, trigger_type, action_summary, enabled, created_at)
       VALUES ('a_old', ?, 'هر ماه حقوق کارکنان را پرداخت کن', 'هر ماه حقوق کارکنان را پرداخت کن', 'daily_briefing', 'گزارش', 1, ?)`
    ).run(BIZ, NOW);
    expect(() => runAutomation(db, owner, 'a_old')).toThrow(/انجام نشد/);
    expect(card()).toBeUndefined();
    expect(rules()[0].r).toMatch(/^انجام نشد/);
  });

  it('does not run a rule that was set aside', () => {
    const { automation } = createAutomationTx(db, owner, { promptText: 'کالاهای کم‌موجود را نشان بده' });
    setAutomationEnabled(db, owner, automation.id, false);
    expect(statusOf(() => runAutomation(db, owner, automation.id))).toBe(409);
  });
});
