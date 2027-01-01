import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { readAutomationRule, ruleTitle, RUNS_ON_BUTTON_FA } from '../../src/engine/automationRules.ts';
import type { AutomationRule } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { runAutomationCheck } from './automationCheck.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';
import { recordAutomationMissionTx } from './workCenterService.ts';
import { getUserScopedWorkspaceSnapshot } from './workspaceScopeService.ts';

interface RuleRow {
  id: string;
  title: string;
  prompt_text: string;
  enabled: number;
}

const ruleRow = (db: DatabaseSync, actor: LifecycleActor, id: string): RuleRow => {
  const row = db.prepare('SELECT id, title, prompt_text, enabled FROM automations WHERE id = ? AND business_id = ?').get(id, actor.businessId) as
    | RuleRow
    | undefined;
  if (!row) throw new HttpServiceError(404, 'این قانون یافت نشد.');
  return row;
};

export function createAutomationTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  input: { promptText: string; title?: string }
): { automation: AutomationRule; statusMessage: string } {
  const text = input.promptText.trim();
  if (text.length < 4) throw new HttpServiceError(400, 'بنویسید چه چیزی بررسی شود.');
  const reading = readAutomationRule(text);
  if (!reading.ok) throw new HttpServiceError(400, reading.reason);
  const automation: AutomationRule = {
    id: `auto_${crypto.randomUUID()}`,
    businessId: actor.businessId,
    title: ruleTitle(input.title?.trim() || text),
    promptText: text,
    triggerType: reading.triggerType,
    actionSummary: reading.actionSummary,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO automations (id, business_id, title, prompt_text, trigger_type, action_summary, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(automation.id, automation.businessId, automation.title, automation.promptText, automation.triggerType, automation.actionSummary, automation.createdAt);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ساخت قانون بررسی',
      targetType: 'automation',
      targetId: automation.id,
      summary: `قانون «${automation.title}» ساخته شد؛ ${RUNS_ON_BUTTON_FA}`,
    });
  });
  return { automation, statusMessage: `قانون ساخته شد: ${reading.actionSummary}. ${RUNS_ON_BUTTON_FA}` };
}

export function runAutomation(db: DatabaseSync, actor: LifecycleActor, id: string): { ok: true; lastRunAt: string; lastResultSummary: string } {
  const row = ruleRow(db, actor, id);
  if (row.enabled !== 1) throw new HttpServiceError(409, 'این قانون کنار گذاشته شده است. برای اجرا، اول آن را برگردانید.');
  // The snapshot is heavy, so it is read before the write lock is taken.
  const snapshot = getUserScopedWorkspaceSnapshot(db, actor, { includeWorkTasks: false });
  const lastRunAt = new Date().toISOString();
  const keep = (summary: string) =>
    db.prepare('UPDATE automations SET last_run_at = ?, last_result_summary = ? WHERE id = ? AND business_id = ?').run(lastRunAt, summary, row.id, actor.businessId);
  let lastResultSummary: string;
  try {
    lastResultSummary = runAutomationCheck(snapshot, row.prompt_text);
  } catch (err) {
    if (err instanceof HttpServiceError) keep(err.message);
    throw err;
  }
  runInTransaction(db, () => {
    keep(lastResultSummary);
    recordAutomationMissionTx(db, actor, row.id, lastResultSummary, 'completed');
  });
  return { ok: true, lastRunAt, lastResultSummary };
}

export function setAutomationEnabled(db: DatabaseSync, actor: LifecycleActor, id: string, enabled?: boolean): { ok: true; enabled: boolean } {
  const row = ruleRow(db, actor, id);
  const next = enabled ?? row.enabled !== 1;
  db.prepare('UPDATE automations SET enabled = ? WHERE id = ? AND business_id = ?').run(next ? 1 : 0, row.id, actor.businessId);
  return { ok: true, enabled: next };
}
