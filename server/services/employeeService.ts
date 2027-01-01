import type { DatabaseSync } from 'node:sqlite';
import { isIsoDate, jalaliDateLabel, todayIsoDate } from '../../src/engine/jalali.ts';
import type { EmployeeRecord } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { resolveActionDateIso } from './periodLock.ts';
import { runInTransaction } from './transaction.ts';

/** Staff files: added, corrected, ended and taken up again. Never deleted, because old payroll lists name them. */

type EmployeeFields = Pick<EmployeeRecord, 'fullName' | 'roleTitle' | 'phone' | 'baseSalaryRial' | 'advancesRial' | 'hireDateIso'>;

function readFields(input: Record<string, unknown>): EmployeeFields {
  const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const fullName = text(input.fullName, 120);
  if (fullName.length < 2) throw new HttpServiceError(400, 'نام و نام خانوادگی همکار الزامی است.');
  const rial = (value: unknown, whatFa: string): number => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new HttpServiceError(400, `${whatFa} باید عدد صحیح نامنفی (ریال) باشد.`);
    }
    return value;
  };
  const hireDateIso = input.hireDateIso ?? todayIsoDate();
  if (!isIsoDate(hireDateIso)) throw new HttpServiceError(400, 'تاریخ شروع به کار خوانا نیست.');
  return {
    fullName,
    roleTitle: text(input.roleTitle, 120) || 'کارمند',
    phone: text(input.phone, 40),
    baseSalaryRial: rial(input.baseSalaryRial, 'مبلغ حقوق پایه'),
    advancesRial: rial(input.advancesRial ?? 0, 'مبلغ مساعده'),
    hireDateIso,
  };
}

function loadEmployee(db: DatabaseSync, actor: LifecycleActor, employeeId: string): EmployeeRecord {
  const r = db.prepare('SELECT * FROM employees WHERE id = ? AND business_id = ?').get(employeeId, actor.businessId) as
    | Record<string, string | number | null>
    | undefined;
  if (!r) throw new HttpServiceError(404, 'پرونده همکار یافت نشد.');
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    fullName: String(r.full_name),
    roleTitle: String(r.role_title),
    phone: String(r.phone),
    baseSalaryRial: Number(r.base_salary_rial),
    advancesRial: Number(r.advances_rial),
    hireDateIso: String(r.hire_date_iso),
    status: r.status === 'inactive' ? 'inactive' : 'active',
    endDateIso: r.end_date_iso ? String(r.end_date_iso) : undefined,
    createdAt: String(r.created_at),
  };
}

function audit(db: DatabaseSync, actor: LifecycleActor, action: string, employee: EmployeeRecord, summary: string, before?: EmployeeRecord): void {
  insertAuditLogRow(db, {
    businessId: actor.businessId,
    userId: actor.userId,
    userName: actor.name,
    userRole: actor.role,
    action,
    targetType: 'employee',
    targetId: employee.id,
    summary,
    ...(before ? { beforeJson: JSON.stringify(before), afterJson: JSON.stringify(employee) } : {}),
  });
}

export function createEmployeeTx(db: DatabaseSync, actor: LifecycleActor, input: Record<string, unknown>): { employee: EmployeeRecord } {
  return runInTransaction(db, () => {
    const employee: EmployeeRecord = {
      id: `emp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      businessId: actor.businessId,
      ...readFields(input),
      status: 'active',
      createdAt: new Date().toISOString(),
    };
    db.prepare(
      `INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
    ).run(
      employee.id, employee.businessId, employee.fullName, employee.roleTitle, employee.phone,
      employee.baseSalaryRial, employee.advancesRial, employee.hireDateIso, employee.createdAt
    );
    audit(db, actor, 'ثبت پرونده همکار', employee, `افزودن ${employee.fullName} (${employee.roleTitle})`);
    return { employee };
  });
}

/** Corrects a file. A new salary counts from the next list that is made; lists already made keep their figures. */
export function updateEmployeeTx(db: DatabaseSync, actor: LifecycleActor, employeeId: string, input: Record<string, unknown>): { employee: EmployeeRecord } {
  return runInTransaction(db, () => {
    const before = loadEmployee(db, actor, employeeId);
    const employee: EmployeeRecord = { ...before, ...readFields(input) };
    if (
      employee.advancesRial !== before.advancesRial &&
      db.prepare('SELECT 1 FROM journal_entries WHERE id = ? AND business_id = ?').get(`jrn_adv_open_${employeeId}`, actor.businessId)
    ) {
      throw new HttpServiceError(409, 'مساعدهٔ این همکار وارد دفتر شده است و با لیست حقوق کم می‌شود؛ از اینجا عوض نمی‌شود.');
    }
    if (employee.endDateIso && employee.endDateIso < employee.hireDateIso) {
      throw new HttpServiceError(400, 'تاریخ شروع به کار از تاریخ پایان همکاری دیرتر است.');
    }
    db.prepare(
      `UPDATE employees SET full_name = ?, role_title = ?, phone = ?, base_salary_rial = ?, advances_rial = ?, hire_date_iso = ?
       WHERE id = ? AND business_id = ?`
    ).run(
      employee.fullName, employee.roleTitle, employee.phone, employee.baseSalaryRial, employee.advancesRial, employee.hireDateIso,
      employeeId, actor.businessId
    );
    audit(db, actor, 'ویرایش پرونده همکار', employee, `ویرایش پرونده ${employee.fullName}`, before);
    return { employee };
  });
}

/** Ends someone's work on a day that has come, or takes them up again. */
export function setEmployeeStatusTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  employeeId: string,
  input: Record<string, unknown>
): { employee: EmployeeRecord } {
  return runInTransaction(db, () => {
    const before = loadEmployee(db, actor, employeeId);
    if (input.status !== 'active' && input.status !== 'inactive') throw new HttpServiceError(400, 'وضعیت همکار خوانا نیست.');
    const ending = input.status === 'inactive';
    if (before.status === input.status) {
      throw new HttpServiceError(409, ending ? 'پایان همکاری این شخص پیش‌تر ثبت شده است.' : 'این همکار اکنون مشغول به کار است.');
    }
    if (ending && !input.endDateIso) throw new HttpServiceError(400, 'تاریخ پایان همکاری را وارد کنید.');
    const endDateIso = ending ? resolveActionDateIso(String(input.endDateIso)) : undefined;
    if (endDateIso && endDateIso < before.hireDateIso) {
      throw new HttpServiceError(400, 'تاریخ پایان همکاری پیش از تاریخ شروع به کار است.');
    }
    const employee: EmployeeRecord = { ...before, status: input.status, endDateIso };
    db.prepare('UPDATE employees SET status = ?, end_date_iso = ? WHERE id = ? AND business_id = ?').run(
      employee.status, endDateIso ?? null, employeeId, actor.businessId
    );
    audit(
      db, actor, ending ? 'پایان همکاری' : 'بازگشت به کار', employee,
      endDateIso ? `پایان همکاری ${employee.fullName} در ${jalaliDateLabel(endDateIso)}` : `بازگشت ${employee.fullName} به کار`,
      before
    );
    return { employee };
  });
}
