/**
 * What goods cost, taken out of a record for people who may see the record but not the cost. Every field
 * that names a cost goes, so one added later is not shown by accident.
 */
export function withoutCost<T extends object>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !/cost|cogs/i.test(key))) as T;
}
