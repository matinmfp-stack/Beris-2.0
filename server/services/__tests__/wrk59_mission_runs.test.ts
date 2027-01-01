import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { addMember, BIZ, lastAudit, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { getWorkCenterInbox, decideAiMissionTx, listAiMissions } from '../workCenterService.ts';

let db: DatabaseSync;
let owner: TeamActor;
let acc: TeamActor;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  acc = addMember(db, { id: 'u_acc', role: 'accountant' });
});

/** A purchase request the assistant prepared for what runs low, as the command centre stores it. */
const ask = () => {
  const lines = [{ productId: 'prd_x', description: 'کالا', qty: 30, unit: 'عدد', unitPriceRial: 700_000 }];
  const draftPayload = { partyId: 'pty_sup', dueDateIso: '2027-01-10', notes: 'کم‌موجودها', lines };
  const step = { stepId: 's1', operation: 'draft', toolRef: 'submit_purchase_order_draft', titleFa: 'ایجاد پیش‌نویس', input: draftPayload, status: 'pending', riskLevel: 3, dependencies: [] };
  const preview = {
    kind: 'purchase_request_draft', titleFa: 'درخواست خرید', draftPayload,
    editableFields: [{ key: 'partyId', labelFa: 'تأمین‌کننده', type: 'select', value: 'pty_sup', options: [{ value: 'pty_sup', labelFa: 'کارخانهٔ نمونه' }] }],
    summary: { lines: [{ description: 'کالا', qty: 30, unit: 'عدد', unitPriceFormatted: '۷۰٬۰۰۰ تومان' }] },
  };
  db.prepare(
    `INSERT INTO ai_missions (id, business_id, agent_name, mission_type, title, goal, initiated_by_user_id, initiated_by_name,
      authorized_scope_json, input_refs_json, planned_actions_json, executed_steps_json, status, requires_approval, output_refs_json,
      retry_count, ai_usage_json, command_plan_json, command_preview_json, command_state, started_at_iso, updated_at_iso)
     VALUES ('m_buy', ?, 'x', 'command_purchase_draft', 'درخواست خرید', 'خرید', 'u_owner', 'مالک', '{}', '[]', '[]', '[]',
      'waiting_approval', 1, '[]', 0, '{}', ?, ?, 'awaiting_approval', ?, ?)`
  ).run(BIZ, JSON.stringify([step]), JSON.stringify(preview), NOW, NOW);
  return 'm_buy';
};
const orders = () => db.prepare("SELECT number, status FROM invoices WHERE doc_kind = 'order'").all() as Array<{ number: string; status: string }>;
const mission = (id: string, actor = owner) => listAiMissions(db, actor).find((m) => m.id === id)!;
const actions = (id: string, actor: TeamActor) =>
  getWorkCenterInbox(db, actor, { pageSize: 50 } as never).items.find((i) => i.sourceRecordId === id)!.allowedActions;

describe('WRK-59: confirming an assistant card does the work it promises', () => {
  it('shows what will be made before the button is pressed', () => {
    const id = ask();
    const shown = mission(id);
    expect(shown.canExecute).toBe(true);
    expect(shown.preview!.rows.join(' ')).toContain('تأمین‌کننده: کارخانهٔ نمونه');
    expect(shown.preview!.rows.join(' ')).toContain('کالا: ۳۰ عدد');
    expect(actions(id, owner)).toEqual(['approve', 'reject']);
  });

  it('makes the document and says its number', () => {
    const id = ask();
    const result = decideAiMissionTx(db, owner, { missionId: id, decision: 'approve' });
    expect(orders()).toHaveLength(1);
    expect(orders()[0].status).toBe('draft');
    expect(result.mission.status).toBe('completed');
    expect(result.statusMessage).toContain(orders()[0].number);
    expect(result.mission.outputRefs[0].label).toContain(orders()[0].number);
    expect(lastAudit(db).summary).toContain(orders()[0].number);
    // A second press does not make a second document.
    expect(statusOf(() => decideAiMissionTx(db, owner, { missionId: id, decision: 'approve' }))).toBe(409);
    expect(orders()).toHaveLength(1);
  });

  it('says what failed and leaves the card waiting when the work cannot be done', () => {
    const id = ask();
    db.prepare("DELETE FROM parties WHERE id = 'pty_sup'").run();
    expect(() => decideAiMissionTx(db, owner, { missionId: id, decision: 'approve' })).toThrow();
    expect(orders()).toHaveLength(0);
    expect(mission(id).status).toBe('waiting_approval');
  });

  it('is offered only to somebody who can run it', () => {
    const id = ask();
    expect(actions(id, acc)).toEqual(['reject']);
    expect(statusOf(() => decideAiMissionTx(db, acc, { missionId: id, decision: 'approve' }))).toBe(403);
  });

  it('never calls a card without any work completed', () => {
    db.prepare(
      `INSERT INTO ai_missions (id, business_id, agent_name, mission_type, title, goal, initiated_by_user_id, initiated_by_name,
        authorized_scope_json, input_refs_json, planned_actions_json, executed_steps_json, status, requires_approval, output_refs_json,
        retry_count, ai_usage_json, started_at_iso, updated_at_iso)
       VALUES ('m_old', ?, 'a', 'overdue_check', 'پایش', 'پایش', 'u_owner', 'مالک', '{}', '[]', '[]', '[]', 'waiting_approval', 1, '[]', 0, '{}', ?, ?)`
    ).run(BIZ, NOW, NOW);
    expect(actions('m_old', owner)).toEqual(['reject']);
    expect(() => decideAiMissionTx(db, owner, { missionId: 'm_old', decision: 'approve' })).toThrow(/کاری برای اجرا ندارد/);
    expect(mission('m_old').status).toBe('waiting_approval');
    expect(decideAiMissionTx(db, owner, { missionId: 'm_old', decision: 'reject', reason: 'لازم نیست' }).mission.status).toBe('cancelled');
  });
});
