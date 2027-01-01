import { describe, expect, it } from 'vitest';
import { readPolicyCommand, type UserPolicy } from '../policies.ts';

const person = (userId: string, fullName: string, role: UserPolicy['role'] = 'sales') =>
  ({ userId, fullName, role, active: true, shift: { daysOfWeek: [0, 1, 2], startTime: '08:00', endTime: '17:00', timezone: 'Asia/Tehran' } }) as unknown as UserPolicy;
const people = [person('u_ali', 'علی رضایی'), person('u_reza', 'رضا مرادی', 'warehouse'), person('u_sara', 'سارا احمدی'), person('u_acc', 'مینا کریمی', 'accountant')];
const warehouses = [{ id: 'w1', name: 'انبار ۱' }, { id: 'w2', name: 'انبار ۲' }, { id: 'w12', name: 'انبار ۱۲' }, { id: 'wm', name: 'انبار مرکزی' }];
const read = (text: string, who = people) => readPolicyCommand(text, who, warehouses);
const toman = (text: string) => (read(text).command?.patch.approvalLimitRial ?? NaN) / 10;

describe('SHL-02: who an access rule is for', () => {
  it('takes the whole name, or one part of it when it can only be one person', () => {
    for (const text of ['سقف تایید علی رضایی ۵ میلیون تومان', 'سقف تأیید علی را ۵ میلیون تومان کن', 'آقای رضایی تا سقف ۵ میلیون تومان']) {
      expect([text, read(text).command?.userId]).toEqual([text, 'u_ali']);
    }
  });

  it('a name that is in nobody\'s file is not given to somebody like it', () => {
    for (const text of ['سقف تایید علی احمدی ۵ میلیون تومان', 'سقف تایید محمد رضایی را ۵ میلیون تومان کن', 'سقف تایید رضایی‌نژاد ۵ میلیون تومان']) {
      expect([text, read(text).command]).toEqual([text, undefined]);
      expect(read(text).problemFa).toContain('نام');
    }
  });

  it('asks for the name when two people fit, by name or by role', () => {
    expect(read('سقف تایید علی ۵ میلیون تومان', [...people, person('u_ali2', 'علی نوری')]).problemFa).toContain('علی نوری');
    expect(read('سقف تایید فروشنده را ۵ میلیون تومان کن').problemFa).toContain('سارا احمدی');
    expect(read('سقف تایید حسابدار را ۵ میلیون تومان کن').command?.userId).toBe('u_acc');
  });
});

describe('SHL-02: the number of an access rule', () => {
  it('reads the amount that belongs to the limit, in every way it is written', () => {
    expect(toman('علی رضایی فقط انبار ۲ سقف ۱۰ میلیون')).toBe(10_000_000);
    expect(toman('سقف تایید سارا ۵٫۵ میلیون تومان')).toBe(5_500_000);
    expect(toman('سقف تایید سارا ۵/۵ میلیون تومان')).toBe(5_500_000);
    expect(toman('سقف تایید سارا ۱۲٬۵۰۰٬۰۰۰ تومان')).toBe(12_500_000);
    expect(toman('سقف تایید سارا پنج میلیون و پانصد هزار تومان')).toBe(5_500_000);
    expect(toman('سقف تایید سارا 12,500,000 ریال')).toBe(1_250_000);
    expect(toman('سقف تایید سارا ۱ میلیارد و ۲۰۰ میلیون تومان')).toBe(1_200_000_000);
    expect(toman('شیفت ۸ تا ۱۶ برای سارا با سقف ۳ میلیون تومان')).toBe(3_000_000);
  });

  it('keeps the limit apart from the monthly target', () => {
    expect(read('سقف تایید سارا ۵ میلیون تومان و هدف ۹۰۰ میلیون تومان').command?.patch).toMatchObject({ approvalLimitRial: 50_000_000, monthlyTargetRial: 9_000_000_000 });
  });

  it('a number without a unit, or none at all, is asked about and never guessed', () => {
    for (const text of ['سقف تایید سارا ۵۰۰', 'سقف تایید سارا را زیاد کن', 'سقف تایید سارا ۱۲٫۵ تومان']) {
      expect([text, read(text).command]).toEqual([text, undefined]);
      expect(read(text).problemFa).toContain('سقف');
    }
  });
});

describe('SHL-02: nothing of an access rule is dropped in silence', () => {
  it('finds the warehouse by its own name, not by the start of another', () => {
    expect(read('سارا فقط انبار ۱۲').command?.patch.allowedWarehouseIds).toEqual(['w12']);
    expect(read('سارا فقط انبار ۲').command?.patch.allowedWarehouseIds).toEqual(['w2']);
    expect(read('سارا فقط انبار شمال و سقف ۵ میلیون تومان').problemFa).toContain('انبار');
  });

  it('«انباردار» is a role and not a warehouse', () => {
    expect(read('شیفت انباردار را ۸ تا ۱۶ کن').command).toMatchObject({ userId: 'u_reza', patch: { shift: { startTime: '08:00', endTime: '16:00' } } });
  });

  it('«غیر فعال» with a space does not switch somebody on', () => {
    for (const text of ['سارا احمدی را غیر فعال کن', 'سارا احمدی را غیرفعال کن', 'سارا احمدی را غیر‌فعال کن']) expect(read(text).command?.patch).toEqual({ active: false });
  });

  it('a shift or a commission that cannot be read is refused', () => {
    expect(read('شیفت سارا را ۲۵ تا ۳۰ کن').problemFa).toContain('شیفت');
    expect(read('پورسانت سارا را ۱۵۰ درصد کن').problemFa).toContain('پورسانت');
    expect(read('پورسانت سارا را ۳٫۵ درصد کن').command?.patch.commissionRatePct).toBe(3.5);
  });

  it('other sentences are not access rules', () => {
    for (const text of ['به علی رضایی ۵ کارتن بفروش', 'وضعیت چک‌ها', '']) expect(read(text)).toEqual({});
  });
});
