import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyWorkspaceDelta, DeltaMismatch, loadWorkspace, type WorkspaceDelta } from '../workspaceDelta.ts';

const held = { syncId: 's1', name: 'الف', old: 1, rows: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], other: [{ id: 'z' }] };
const reply = (over: Partial<WorkspaceDelta['delta']> = {}): WorkspaceDelta => ({
  delta: { base: 's1', syncId: 's2', set: { name: 'ب' }, gone: ['old'], lists: { rows: { count: 3, parts: [{ id: 'n' }, [0, 1], [2, 1]] } }, ...over },
});
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('putting the changes on what the screen holds', () => {
  it('takes the new rows, keeps the same objects for the rest and leaves the old data alone', () => {
    const next = applyWorkspaceDelta<Record<string, unknown>>(held, reply());
    expect(next).toEqual({ syncId: 's2', name: 'ب', rows: [{ id: 'n' }, { id: 'a' }, { id: 'c' }], other: [{ id: 'z' }] });
    expect((next.rows as unknown[])[1]).toBe(held.rows[0]);
    expect(next.other).toBe(held.other);
    expect(held.rows).toHaveLength(3);
  });

  it('refuses changes made for other data, or that do not fit it', () => {
    for (const bad of [
      reply({ base: 's0' }),
      reply({ lists: { rows: { count: 4, parts: [[0, 3]] } } }),
      reply({ lists: { rows: { count: 4, parts: [[0, 4]] } } }),
      reply({ lists: { rows: { count: 1, parts: [[-1, 1]] } } }),
      reply({ lists: { name: { count: 1, parts: [[0, 1]] } } }),
    ]) {
      expect(() => applyWorkspaceDelta(held, bad)).toThrow(DeltaMismatch);
    }
  });
});

describe('loading the workspace', () => {
  it('asks for the changes when it holds a load, and for everything when it holds none', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (asked.push(url), json(url.includes('since') ? reply() : held))));
    expect(await loadWorkspace('t', null)).toEqual(held);
    expect((await loadWorkspace<Record<string, unknown>>('t', held)).name).toBe('ب');
    expect(asked).toEqual(['/api/workspace', '/api/workspace?since=s1']);
  });

  it('loads everything when the changes do not fit, instead of showing wrong data', async () => {
    const asked: string[] = [];
    const full = { syncId: 's9', name: 'کامل' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (asked.push(url), json(url.includes('since') ? reply({ base: 's7' }) : full))));
    expect(await loadWorkspace<object>('t', held)).toEqual(full);
    expect(asked).toEqual(['/api/workspace?since=s1', '/api/workspace']);
  });

  it('takes a full answer as it is', async () => {
    const full = { syncId: 's9', name: 'کامل' };
    vi.stubGlobal('fetch', vi.fn(async () => json(full)));
    expect(await loadWorkspace<object>('t', held)).toEqual(full);
  });
});
