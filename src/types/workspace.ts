import type { EffectivePermissionContext } from '../engine/authorization.ts';
import type { HeldDrafts } from '../engine/approvals.ts';
import type {
  PayrollRun,
  RoleWorkspaceConfig,
  UserPolicy,
  WorkPod,
} from '../engine/osContracts.ts';
import type {
  AiMemoryItem,
  AuditLogEntry,
  AutomationRule,
  Business,
  CheckRecord,
  EmployeeRecord,
  ExpenseRecord,
  FixedAssetRecord,
  InstitutionalContract,
  InteractionMessage,
  InventoryMovement,
  InvoiceRecord,
  JournalEntry,
  LoanObligation,
  OcrReviewItem,
  Party,
  PartyBalanceSummary,
  PartyActivity,
  PaymentPromise,
  HeldStockCount,
  PriceReview,
  Product,
  ProductBatch,
  ProductSupplierLink,
  StockClaimRow,
  StockValuationLayer,
  UserAccount,
  Warehouse,
  WarehouseStockRow,
} from '../engine/types.ts';
import type { WorkTask } from './workCenter.ts';

export type NavSection = 'home' | 'business' | 'finance' | 'analytics' | 'assistant' | 'settings';

export type BusinessSubTab = 'sales' | 'purchases' | 'inventory' | 'parties' | 'review';
export type FinanceSubTab = 'checks' | 'receivables' | 'accountant' | 'hr_assets';
export type AnalyticsSubTab = 'overview' | 'reports' | 'simulator' | 'automations';

export interface WorkspaceSnapshot {
  /**
   * The business's change mark at the moment this snapshot was read. The server moves it whenever
   * something is recorded; a screen whose mark is behind loads again (see `src/lib/liveWorkspace.ts`).
   */
  changeMark?: string;
  /** Names this load, so the next one can bring only what changed (see `src/lib/workspaceDelta.ts`). */
  syncId?: string;
  business: Business & { demoUnlocked?: boolean };
  businesses: Array<Business & { demoUnlocked?: boolean }>;
  users: UserAccount[];
  parties: Party[];
  /** Balances worked out by the server for somebody who does not see the journal; a party not listed has a balance that is not theirs to see. */
  partyBalances?: PartyBalanceSummary[];
  /** Drafts on this person's screen that somebody else has to post; absent when there is none. */
  heldDrafts?: HeldDrafts;
  partyActivities?: PartyActivity[];
  products: Product[];
  productSuppliers?: ProductSupplierLink[];
  /** Goods bought for more than they cost before, whose sale price nobody has looked at since. Only for those who set prices. */
  priceReviews?: PriceReview[];
  /** Counts that wait for an approval: the reader's own, and those the reader may decide. */
  stockCounts?: HeldStockCount[];
  warehouses: Warehouse[];
  /** Where goods can be sent, for somebody who sees only their own warehouses; names and nothing more. */
  transferTargets?: Array<Pick<Warehouse, 'id' | 'name'>>;
  batches: ProductBatch[];
  stockValuationLayers?: StockValuationLayer[];
  /** The latest movements only; stock is never added up from them. */
  inventoryMovements: InventoryMovement[];
  /** Stock of each warehouse the viewer sees; absent when the business has one warehouse. */
  warehouseStock?: WarehouseStockRow[];
  /** Reserved, quarantined and ordered goods of the warehouses the viewer sees. */
  stockClaims?: StockClaimRow[];
  contracts: InstitutionalContract[];
  invoices: InvoiceRecord[];
  checks: CheckRecord[];
  expenses: ExpenseRecord[];
  journalEntries: JournalEntry[];
  reviewQueue: OcrReviewItem[];
  auditLogs: AuditLogEntry[];
  messages: InteractionMessage[];
  aiMemories: AiMemoryItem[];
  automations: AutomationRule[];
  paymentPromises: PaymentPromise[];
  employees: EmployeeRecord[];
  fixedAssets: FixedAssetRecord[];
  loans: LoanObligation[];
  userPolicies?: UserPolicy[];
  activeUserPolicy?: UserPolicy | null;
  roleWorkspaceConfig?: RoleWorkspaceConfig;
  workPods?: WorkPod[];
  workTasks?: WorkTask[];
  payrollRuns?: PayrollRun[];
  /** Authoritative server-generated effective permissions & data scopes (V2.0). */
  authContext?: EffectivePermissionContext;
}
