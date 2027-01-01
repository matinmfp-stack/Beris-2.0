import type { NextFunction, Request, Response } from 'express';
import { isWithinShiftWindow } from '../../src/engine/policies.ts';
import { readSession } from '../auth.ts';
import { db, loadUserPolicyRow } from '../db.ts';
import { resolveEffectiveAuthContext } from './authorizationService.ts';

/**
 * What reaches the books, the stock or payroll. The hours the owner sets for a person hold for all of it,
 * not for invoices alone. Reading, asking the assistant, notes and contacts stay open; approvals in the work
 * centre check the hours themselves, because they also depend on the document.
 */
const RECORDED: RegExp[] = [
  /^\/(invoices|settlements|expenses|checks|journal|accounting|assets|loans|products|inventory|contracts)(\/|$)/,
  /^\/hr\/payroll-runs(\/|$)/,
  /^\/parties\/merge$/,
  /^\/onboarding\/import(\/|$)/,
  /^\/enterprise\/(settlements|procurement|deliveries|sales-orders|treasury|support\/returns)(\/|$)/,
];

export function refuseOutsideWorkHours(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || !RECORDED.some((route) => route.test(req.path))) return next();
  const session = readSession(req);
  // The route itself answers people who are not signed in.
  if (!session) return next();
  const ctx = resolveEffectiveAuthContext(db, session);
  if (!ctx.active || ctx.limits.canOverrideAfterHours) return next();
  const policy = loadUserPolicyRow(db, session.businessId, session.userId);
  if (policy && isWithinShiftWindow(policy.shift)) return next();
  res.status(403).json({
    error: policy
      ? 'خارج از ساعت شیفت مجاز است؛ نیاز به تایید مدیر دارید.'
      : 'سیاست دسترسی شما هنوز تعیین نشده است؛ مالک کسب‌وکار باید آن را ثبت کند.',
  });
}
