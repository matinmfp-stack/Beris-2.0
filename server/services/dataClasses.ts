/**
 * The four kinds of data Beris keeps, and which table holds which. The kind decides who may read a row
 * and what a backup takes:
 *
 *  - private_personal: one person's own (what they and the assistant said, their notes and reminders).
 *    Only that person reads it. Nobody's role reaches it, not the owner's either, and a backup holds only
 *    the rows of whoever made it. Every such table has a user_id.
 *  - shared_team: a work group's own (the group, its people, and later what is said and shared in it).
 *    The people of the group read it. Whoever runs the business arranges who is in a group, and reads
 *    only by joining it, which is written down.
 *  - business_operational: the records of the business (invoices, customers, stock, tasks, approvals).
 *    Read by role and scope; a posted one is corrected by a reversal, never by deleting it.
 *  - immutable_audit: what happened, as it happened. Added to, never changed.
 *  - system: the app's own bookkeeping (sign-ins, retry answers). No business data; never in a backup.
 *
 * A table made later must be listed here: a test compares this list with the real database.
 */
export type DataClass = 'private_personal' | 'shared_team' | 'business_operational' | 'immutable_audit' | 'system';

const of = (kind: DataClass, tables: string[]): Array<[string, DataClass]> => tables.map((table) => [table, kind]);

export const DATA_CLASS: Readonly<Record<string, DataClass>> = Object.fromEntries([
  ...of('private_personal', [
    'ai_assistant_conversations', 'ai_assistant_messages', 'ai_user_memories', 'conversation_bookmarks',
  ]),
  ...of('shared_team', [
    'collab_file_chunks', 'collab_files',
    'conversation_members', 'conversation_message_revisions', 'conversation_messages', 'conversation_pins',
    'conversation_reactions', 'conversation_reads', 'conversations',
    'work_pods', 'work_space_members',
  ]),
  ...of('immutable_audit', [
    'audit_logs', 'inventory_movements', 'journal_entries', 'party_merges', 'stock_valuation_layers',
  ]),
  ...of('system', [
    'idempotency_records', 'rate_limit_hits', 'schema_migrations', 'user_sessions',
  ]),
  ...of('business_operational', [
    'accountant_shares', 'ai_command_metrics', 'ai_historical_document_intakes', 'ai_memories', 'ai_missions',
    'ai_workbook_analyses', 'automations', 'bank_accounts', 'bank_statements', 'business_onboarding_state',
    'businesses', 'checks', 'customer_returns', 'daily_closing_logs', 'data_import_batches', 'data_import_rows',
    'delivery_orders', 'document_sequences', 'employees', 'enterprise_documents', 'expenses', 'fixed_assets',
    'goods_receipt_notes', 'institutional_contracts', 'inventory_reservations', 'invoices', 'loans_obligations',
    'messages', 'office_staff', 'offices', 'org_departments', 'org_positions', 'parties', 'party_activities',
    'payment_promises', 'payroll_runs', 'permission_delegations', 'pod_handoff_items', 'position_assignments',
    'price_reviews', 'product_batches', 'product_suppliers', 'products', 'purchase_orders', 'purchase_requisitions',
    'quality_inspections', 'review_queue', 'sales_orders', 'settlement_allocations', 'settlement_payments',
    'stock_count_requests', 'structure_staff', 'support_tickets', 'three_way_match_records', 'user_policies',
    'users', 'warehouse_staff', 'warehouses', 'work_notification_reads', 'work_notifications', 'work_tasks',
  ]),
]);

export function tablesOfClass(kind: DataClass): string[] {
  return Object.keys(DATA_CLASS).filter((table) => DATA_CLASS[table] === kind);
}
