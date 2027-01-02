// What the short sheet of a new customer or supplier needs to know and nothing of how it looks: who may add which,
// whether the party typed is already in the list, and the groups on offer.
import type { EffectivePermissionContext } from '../engine/authorization.ts';
import { normalizePersianTight, toAsciiDigits } from '../engine/persian.ts';
import type { CustomerGroup, Party } from '../engine/types.ts';

export type PartySide = 'customer' | 'supplier';

type Who = Pick<EffectivePermissionContext, 'active' | 'isOwnerOrAdmin' | 'effectiveRoleId' | 'activeRoles' | 'permissions'> | null | undefined;

const rolesOf = (who: NonNullable<Who>) => [who.effectiveRoleId, ...(who.activeRoles ?? [])];

/** The owner, a manager and the accountant: the ones the server lets set credit, terms, discount and the seller. */
export function decidesPartyTerms(who: Who): boolean {
  if (!who || who.active !== true) return false;
  return who.isOwnerOrAdmin === true || rolesOf(who).some((role) => role === 'admin' || role === 'accountant');
}

/**
 * Who the server lets add a party: those above add both, a seller with their own customers adds customers,
 * a buyer adds suppliers. When it is not known who is asking, nobody does.
 */
export function mayAddParty(who: Who, side: PartySide): boolean {
  if (!who || who.active !== true) return false;
  if (decidesPartyTerms(who)) return true;
  return side === 'customer' ? (who.permissions ?? []).includes('sales.customer.manage') : rolesOf(who).includes('buyer');
}

/** A number as it is compared: digits only, without the country code or the leading zero. */
function phoneKey(phone: string | undefined): string {
  let digits = toAsciiDigits(phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('0098')) digits = digits.slice(4);
  else if (digits.startsWith('98') && digits.length >= 12) digits = digits.slice(2);
  return digits.replace(/^0+/, '');
}

const nameKey = (name: string) => normalizePersianTight(name.replace(/\([^)]*\)/g, ''));

export interface SimilarParty {
  party: Party;
  by: 'phone' | 'name';
}

/**
 * Parties already in the list that look like the one being typed: the same number (eight digits or more, however
 * it is written) or the same name. Each is told once, by its number when both fit.
 */
export function similarParties(parties: readonly Party[], typed: { name: string; phone: string }, exceptId?: string): SimilarParty[] {
  const phone = phoneKey(typed.phone);
  const name = nameKey(typed.name);
  const found: SimilarParty[] = [];
  for (const party of parties) {
    if (party.id === exceptId) continue;
    if (phone.length >= 8 && phoneKey(party.phone) === phone) found.push({ party, by: 'phone' });
    else if (name.length >= 2 && nameKey(party.name) === name) found.push({ party, by: 'name' });
  }
  return found.sort((a, b) => (a.by === b.by ? 0 : a.by === 'phone' ? -1 : 1));
}

const GROUPS: Array<{ value: CustomerGroup; label: string; medical?: boolean }> = [
  { value: 'hospital', label: 'بیمارستان', medical: true },
  { value: 'clinic', label: 'درمانگاه / کلینیک', medical: true },
  { value: 'pharmacy', label: 'داروخانه', medical: true },
  { value: 'doctor_office', label: 'مطب / پزشک', medical: true },
  { value: 'distributor', label: 'شرکت پخش / همکار' },
  { value: 'wholesale', label: 'عمده‌فروش' },
  { value: 'retail', label: 'فروشگاه / خرد' },
];

/** The groups on offer. Those of a medical supplier only when that part is on, or when the party already has one. */
export function partyGroups(medical: boolean, has?: CustomerGroup | ''): Array<{ value: CustomerGroup; label: string }> {
  return GROUPS.filter((group) => medical || !group.medical || group.value === has).map(({ value, label }) => ({ value, label }));
}
