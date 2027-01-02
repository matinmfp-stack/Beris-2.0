import { describe, expect, it } from 'vitest';
import type { Party } from '../../engine/types.ts';
import { decidesPartyTerms, mayAddParty, partyGroups, similarParties } from '../partyDraft.ts';

const who = (over: Record<string, unknown> = {}) =>
  ({ active: true, userId: 'u', isOwnerOrAdmin: false, effectiveRoleId: 'sales', activeRoles: ['sales'], permissions: [], ...over }) as never;
const party = (id: string, name: string, phone = '', type: Party['type'] = 'customer') => ({ id, businessId: 'b', name, phone, type, creditLimitRial: 0, createdAt: '2027-01-01' }) as Party;

describe('who may add a customer or a supplier, as the server decides it', () => {
  it('lets the owner, a manager and the accountant add both', () => {
    for (const auth of [who({ isOwnerOrAdmin: true }), who({ activeRoles: ['admin'] }), who({ effectiveRoleId: 'accountant', activeRoles: ['accountant'] })]) {
      expect(mayAddParty(auth, 'customer')).toBe(true);
      expect(mayAddParty(auth, 'supplier')).toBe(true);
      expect(decidesPartyTerms(auth)).toBe(true);
    }
  });

  it('lets a seller add customers only, a buyer suppliers only, and neither decides the terms', () => {
    const seller = who({ permissions: ['sales.customer.manage'] });
    const buyer = who({ effectiveRoleId: 'buyer', activeRoles: ['buyer'] });
    expect([mayAddParty(seller, 'customer'), mayAddParty(seller, 'supplier')]).toEqual([true, false]);
    expect([mayAddParty(buyer, 'customer'), mayAddParty(buyer, 'supplier')]).toEqual([false, true]);
    expect([decidesPartyTerms(seller), decidesPartyTerms(buyer)]).toEqual([false, false]);
  });

  it('lets nobody add when it is not known who is asking, or they are switched off', () => {
    for (const auth of [undefined, null, who({ isOwnerOrAdmin: true, active: false })]) {
      expect(mayAddParty(auth as never, 'customer')).toBe(false);
      expect(mayAddParty(auth as never, 'supplier')).toBe(false);
      expect(decidesPartyTerms(auth as never)).toBe(false);
    }
    expect(mayAddParty(who(), 'customer')).toBe(false);
  });
});

describe('a party that is already in the list', () => {
  const list = [party('a', 'خواربار نگار', '09121112233'), party('b', 'پخش البرز (شعبهٔ غرب)', '021-4455 6677', 'supplier'), party('c', 'فروشگاه ستاره')];

  it('is found by its number, however the number is typed', () => {
    expect(similarParties(list, { name: '', phone: '۰۹۱۲ ۱۱۱ ۲۲۳۳' })).toEqual([{ party: list[0], by: 'phone' }]);
    expect(similarParties(list, { name: '', phone: '+98 912 111 2233' })).toEqual([{ party: list[0], by: 'phone' }]);
    expect(similarParties(list, { name: '', phone: '02144556677' })).toEqual([{ party: list[1], by: 'phone' }]);
  });

  it('is not guessed from a number still being typed', () => {
    expect(similarParties(list, { name: '', phone: '0912111' })).toEqual([]);
  });

  it('is found by its name, whatever the spacing and the letters of the keyboard', () => {
    expect(similarParties(list, { name: ' خواربار  نگار ', phone: '' })).toEqual([{ party: list[0], by: 'name' }]);
    expect(similarParties(list, { name: 'خواربار نگار', phone: '' }).map((m) => m.party.id)).toEqual(['a']);
    expect(similarParties(list, { name: 'پخش البرز', phone: '' })).toEqual([{ party: list[1], by: 'name' }]);
    expect(similarParties(list, { name: 'خواربار', phone: '' })).toEqual([]);
  });

  it('is told once when both fit, by the number, and is not the party being edited', () => {
    expect(similarParties(list, { name: 'خواربار نگار', phone: '09121112233' })).toEqual([{ party: list[0], by: 'phone' }]);
    expect(similarParties(list, { name: 'خواربار نگار', phone: '09121112233' }, 'a')).toEqual([]);
  });
});

describe('the groups a party can be put in', () => {
  it('leaves out the groups of a clinic supplier for a business that is not one', () => {
    expect(partyGroups(false).map((g) => g.value)).toEqual(['distributor', 'wholesale', 'retail']);
    expect(partyGroups(true).map((g) => g.value)).toEqual(['hospital', 'clinic', 'pharmacy', 'doctor_office', 'distributor', 'wholesale', 'retail']);
  });

  it('keeps the group a party already has, so that saving does not lose it', () => {
    expect(partyGroups(false, 'pharmacy').map((g) => g.value)).toEqual(['pharmacy', 'distributor', 'wholesale', 'retail']);
  });
});
