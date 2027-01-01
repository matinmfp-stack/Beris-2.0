import { describe, expect, it } from 'vitest';
import { builtRows } from '../rowMemo.ts';

const row = (id: string, name: string, qty = 1) => ({ id, name, qty });
const build = (r: ReturnType<typeof row>) => ({ id: r.id, label: `${r.name}×${r.qty}`, lines: [{ qty: r.qty }] });

describe('rows built from the database', () => {
  it('are built again only when something in the database row changed', () => {
    const first = builtRows('t1', [row('a', 'الف'), row('b', 'ب')], build);
    const again = builtRows('t1', [row('b', 'ب'), row('a', 'الف', 2), row('c', 'پ')], build);
    expect(again).toEqual([row('b', 'ب'), row('a', 'الف', 2), row('c', 'پ')].map(build));
    expect(again[0]).toBe(first[1]);
    expect(again[1]).not.toBe(first[0]);
  });

  it('follow what they also depend on, and never mix two places', () => {
    const [a] = builtRows('t2', [row('a', 'الف')], build, () => 'x');
    expect(builtRows('t2', [row('a', 'الف')], build, () => 'x')[0]).toBe(a);
    expect(builtRows('t2', [row('a', 'الف')], (r) => ({ ...build(r), label: 'y' }), () => 'y')[0].label).toBe('y');
    expect(builtRows('t3', [row('a', 'الف')], build, () => 'x')[0]).not.toBe(a);
  });

  it('notice a column that came or went, and two rows with one id', () => {
    const plain = builtRows<{ id: string; note?: string }, object>('t4', [{ id: 'a' }], (r) => ({ ...r }));
    expect(builtRows<{ id: string; note?: string }, object>('t4', [{ id: 'a', note: 'n' }], (r) => ({ ...r }))[0]).toEqual({ id: 'a', note: 'n' });
    expect(builtRows<{ id: string; note?: string }, object>('t4', [{ id: 'a' }], (r) => ({ ...r }))[0]).toEqual(plain[0]);
    expect(builtRows('t5', [row('a', '۱'), row('a', '۲')], build).map((r) => r.label)).toEqual(['۱×1', '۲×1']);
  });

  it('cannot be changed by whoever reads them, so one request never alters the next', () => {
    const [a] = builtRows('t6', [row('a', 'الف')], build);
    expect(() => { a.label = 'z'; }).toThrow(TypeError);
    expect(() => { a.lines[0].qty = 9; }).toThrow(TypeError);
  });

  it('forget the rows that are gone', () => {
    const [a] = builtRows('t7', [row('a', 'الف')], build);
    builtRows('t7', [], build);
    expect(builtRows('t7', [row('a', 'الف')], build)[0]).not.toBe(a);
  });
});
