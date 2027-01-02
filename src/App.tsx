import { Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { downloadBackup, downloadFile, restoredNotice } from './lib/backup.ts';
import { signOut } from './lib/signOut.ts';
import { createRetryKeys, isAnswerLost } from './lib/retryKeys.ts';
import { isHighValueDocument } from './engine/riskThresholds.ts';
import { NoWarehouseNotice } from './components/NoWarehouseNotice.tsx';
import { useSimpleSection } from './components/simple/useSimpleSection.ts';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Briefcase,
  Building2,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  CreditCard,
  FileText,
  HelpCircle,
  Home,
  Inbox,
  Languages,
  Menu,
  Mic,
  Moon,
  Package,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Scale,
  Search,
  Send,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Square,
  Sun,
  User,
  Users,
  Wallet,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { buildLedgerAggregate, knownPartyBalances } from './engine/accounting.ts';
import { waitsForMe } from './engine/approvals.ts';
import { resolveTeamShape } from './engine/experience.ts';
import { todayIsoDate } from './engine/jalali.ts';
import { formatToman } from './engine/money.ts';
import { toPersianDigits } from './engine/persian.ts';
import { priceOffers } from './lib/priceAfterPurchase.ts';
import { decidesPartyTerms, mayAddParty, type PartySide } from './lib/partyDraft.ts';
import { partyListName, sidesToShow } from './lib/partyList.ts';
import {
  checkApprovalFatigue,
  isWithinShiftWindow,
  shiftWordsFa,
  parseNaturalPolicyCommand,
  ROLE_WORKSPACES,
  roleIdToUserRole,
  toKnownRoleId,
  userRoleToRoleId,
  type RoleId,
  type UserPolicy,
} from './engine/policies.ts';
import { invoicePreparePermissions, type GranularPermission } from './engine/authorization.ts';
import type {
  EnabledModule,
  InvoiceType,
  Party,
  PartyMergePreview,
  Product,
  SourceTrace,
  UserAccount,
  UserRole,
} from './engine/types.ts';
import { shellFeaturesFor } from './engine/trades.ts';
import { AuthGate, type GateState } from './components/AuthGate.tsx';
import { ServicesView } from './components/catalogue/ServicesView.tsx';
import type { WorkNotification } from './types/workCenter.ts';
import { buildI18nValue, I18nContext } from './i18n/index.tsx';
import {
  type AssistantDraftPreview,
  type CheckPrefill,
  type ExpensePrefill,
  CommandDraftSheet,
  DetailPanel,
  type DetailPanelItem,
  QuickActionModal,
  type QuickModalKind,
} from './components/ModalsAndPanels.tsx';
import type { AgentDraftPreview } from './components/AssistantWorkspaceView.tsx';
import { OsShellLayout, type OsPillarId } from './components/OsShellLayout.tsx';
import { ExperienceDataProvider } from './components/simple/ExperienceData.tsx';
import { SimpleExperience } from './components/simple/SimpleExperience.tsx';
import type { SimpleRun, SimpleTabId } from './components/simple/simpleHubModel.ts';
import { SourceTraceTimelineSheet } from './components/os/GlassPrimitives.tsx';
import { messageTone } from './components/island/islandModel.ts';
import type { AssistantPanelHandle } from './components/os/AiInlineConversationPanel.tsx';
import { lazyScreen, loadScreensAhead, ScreenBoundary } from './components/os/lazyScreen.tsx';
import { InvoiceEditor } from './components/invoice/InvoiceEditor.tsx';
import { keyOfRequest } from './lib/invoiceCopies.ts';
import type { IslandMessage } from './components/island/islandSignals.ts';
import { SELF, type CapsuleEvent } from './components/os/capsuleTypes.ts';
import { WorkspaceProvider } from './contexts/WorkspaceContext.tsx';
import { TodayPulseView } from './components/TodayPulseView.tsx';
import { QuestionDialog } from './components/os/QuestionDialog.tsx';
import { postWithCreditQuestion, SaleCreditContext, type SaleCreditSource } from './components/os/SaleCreditLine.tsx';
import { saleCredit } from './engine/saleCredit.ts';
import { loadDarkMode, saveDarkMode } from './lib/darkMode.ts';
import { businessPagesFor, menuOffersItem } from './navigation/navigationRegistry.ts';
import type {
  ImportBatchHistoryItem,
  ImportCommitResult,
  ImportStageResult,
} from './components/ImportWizardModal.tsx';
import { roleLabelFa } from './engine/auditText';
import { SetupWizard } from './components/setup/SetupWizard.tsx';

const AccountantView = lazyScreen(() =>
  import('./components/AccountantView.tsx').then((m) => ({ default: m.AccountantView }))
);
const ApprovalInboxView = lazyScreen(() =>
  import('./components/ApprovalInboxView.tsx').then((m) => ({ default: m.ApprovalInboxView }))
);
const AnalyticsCenterView = lazyScreen(() =>
  import('./components/AnalyticsCenterView.tsx').then((m) => ({ default: m.AnalyticsCenterView }))
);
const AssistantWorkspaceView = lazyScreen(() =>
  import('./components/AssistantWorkspaceView.tsx').then((m) => ({ default: m.AssistantWorkspaceView }))
);
const ChecksView = lazyScreen(() =>
  import('./components/ChecksView.tsx').then((m) => ({ default: m.ChecksView }))
);
const CommandModulesBrowser = lazyScreen(() =>
  import('./components/CommandModulesBrowser.tsx').then((m) => ({ default: m.CommandModulesBrowser }))
);
const EnterpriseOpsView = lazyScreen(() =>
  import('./components/enterprise/EnterpriseOpsView.tsx').then((m) => ({ default: m.EnterpriseOpsView }))
);
const AiInlineConversationPanel = lazyScreen(() =>
  import('./components/os/AiInlineConversationPanel.tsx').then((m) => ({ default: m.AiInlineConversationPanel }))
);
const MyDeskView = lazyScreen(() =>
  import('./components/MyDeskView.tsx').then((m) => ({ default: m.MyDeskView }))
);
const OperationsStockAndMatchPanel = lazyScreen(() =>
  import('./components/OperationsStockAndMatchPanel.tsx').then((m) => ({ default: m.OperationsStockAndMatchPanel }))
);
const GovernanceIntelligencePanel = lazyScreen(() =>
  import('./components/GovernanceIntelligencePanel.tsx').then((m) => ({ default: m.GovernanceIntelligencePanel }))
);
const HrAndAssetsView = lazyScreen(() =>
  import('./components/HrAndAssetsView.tsx').then((m) => ({ default: m.HrAndAssetsView }))
);
const ImportWizardModal = lazyScreen(() =>
  import('./components/ImportWizardModal.tsx').then((m) => ({ default: m.ImportWizardModal })), { dialog: true }
);
const HistoricalDocumentIntakeModal = lazyScreen(() =>
  import('./components/HistoricalDocumentIntakeModal.tsx').then((m) => ({ default: m.HistoricalDocumentIntakeModal })), { dialog: true }
);
const WorkbookIntelligenceModal = lazyScreen(() =>
  import('./components/WorkbookIntelligenceModal.tsx').then((m) => ({ default: m.WorkbookIntelligenceModal })), { dialog: true }
);
const InvoicesListView = lazyScreen(() =>
  import('./components/InvoicesAndInventoryView.tsx').then((m) => ({ default: m.InvoicesListView }))
);
const PartiesView = lazyScreen(() =>
  import('./components/PartiesView.tsx').then((m) => ({ default: m.PartiesView }))
);
const RecordedSettlements = lazyScreen(() =>
  import('./components/SettlementList.tsx').then((m) => ({ default: m.RecordedSettlements }))
);
const PhotoReviewView = lazyScreen(() =>
  import('./components/PhotoReviewView.tsx').then((m) => ({ default: m.PhotoReviewView }))
);
const PolicyManagerView = lazyScreen(() =>
  import('./components/PolicyManagerView.tsx').then((m) => ({ default: m.PolicyManagerView }))
);
const PartyFormModal = lazyScreen(() =>
  import('./components/PartyFormModal.tsx').then((m) => ({ default: m.PartyFormModal })), { dialog: true }
);
const ProductFormModal = lazyScreen(() =>
  import('./components/ProductFormModal.tsx').then((m) => ({ default: m.ProductFormModal })), { dialog: true }
);
const PriceReviewSheet = lazyScreen(() =>
  import('./components/goods/PriceReviewSheet.tsx').then((m) => ({ default: m.PriceReviewSheet })), { dialog: true }
);
const SettingsView = lazyScreen(() =>
  import('./components/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);
const SharedAccountantView = lazyScreen(() =>
  import('./components/SharedAccountantView.tsx').then((m) => ({ default: m.SharedAccountantView }))
);
const WarehouseAndMedicalView = lazyScreen(() =>
  import('./components/WarehouseAndMedicalView.tsx').then((m) => ({ default: m.WarehouseAndMedicalView }))
);
const WorkPodBoardView = lazyScreen(() =>
  import('./components/WorkPodBoardView.tsx').then((m) => ({ default: m.WorkPodBoardView }))
);
const GroupsDesk = lazyScreen(() => import('./components/spaces/GroupsDesk.tsx').then((m) => ({ default: m.GroupsDesk })));
const WorkCenterView = lazyScreen(() =>
  import('./components/workcenter/WorkCenterView.tsx').then((m) => ({ default: m.WorkCenterView }))
);
const DailyClosingSheet = lazyScreen(() =>
  import('./components/experience/DailyClosingSheet.tsx').then((m) => ({ default: m.DailyClosingSheet })), { dialog: true }
);

function ViewFallbackSkeleton() {
  return (
    <div className="space-y-4 py-2" aria-busy="true">
      <div className="h-9 w-52 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-28 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
        ))}
      </div>
      <div className="h-56 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
    </div>
  );
}

type HandoffOperation = 'accept' | 'complete' | 'reject' | 'return' | 'cancel' | 'start';

/** Work-center handoff lifecycle: target stage -> server operation endpoint. */
function handoffOperationForStage(nextStage: string): HandoffOperation {
  return nextStage === 'approved'
    ? 'accept'
    : nextStage === 'posted'
      ? 'complete'
      : nextStage === 'disputed'
        ? 'reject'
        : nextStage === 'needs_review'
          ? 'return'
          : nextStage === 'reversed'
            ? 'cancel'
            : 'start';
}

function handoffPayloadForOperation(
  op: HandoffOperation,
  reasons: { reject: string; return: string }
): Record<string, string> {
  return op === 'reject'
    ? { reason: reasons.reject }
    : op === 'return'
      ? { reason: reasons.return }
      : op === 'cancel'
        ? { reason: 'لغو تحویل کار' }
        : {};
}

/**
 * Keeps a lazily loaded overlay mounted after its first opening (so internal state
 * and exit animations survive) without downloading/rendering it before first use.
 */
function useMountAfterFirstOpen(open: boolean): boolean {
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);
  return open || everOpened;
}

const EMPTY_ENABLED_MODULES: EnabledModule[] = [];
const EMPTY_PERMISSIONS: string[] = [];
/** Approves an access rule on the server. */
const ACCESS_PERMISSION = 'system.permissions.manage';
/** How the event about a scanned document names the review it speaks of. */
const SCANNED = 'ocr_';

function scheduleIdle(callback: () => void): void {
  const w = typeof window !== 'undefined' ? (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }) : undefined;
  if (w?.requestIdleCallback) {
    w.requestIdleCallback(callback, { timeout: 2000 });
  } else {
    setTimeout(callback, 200);
  }
}

import { HttpJsonError, safeReadJson } from './lib/http.ts';
import { talkTotals, type TalkTotals } from './lib/conversationView.ts';
import { TalkContext, type TalkSession } from './contexts/TalkContext.tsx';
import type { ConversationSummary } from './types/conversations.ts';
import { watchWorkspace } from './lib/liveWorkspace.ts';
import {
  createIdempotencyKey,
  fetchApiJson,
  flushOfflineMutationQueue,
  mutateApiJson,
} from './lib/apiClient.ts';
import { prepareUploadDocumentDataUrl } from './lib/imageUpload.ts';
import {
  clearWorkspaceCache,
  dismissSyncConflict,
  enqueueOfflineMutation,
  getOfflineQueue,
  getSyncConflicts,
  loadWorkspaceCache,
  type OfflineScope,
  saveWorkspaceCache,
  type SyncConflictItem,
} from './lib/offline.ts';
import {
  describeVoiceError,
  pickSupportedAudioMimeType,
  canRecordAudio,
  describeVoiceUnavailable,
} from './lib/voiceInput.ts';
import { createVoiceMeter, type VoiceMeter } from './lib/voiceLevel.ts';
import { reorderDraftsMessage, type ReorderDraftsAnswer } from './lib/reorderDrafts.ts';
import { loadWorkspace } from './lib/workspaceDelta.ts';
import type {
  AnalyticsSubTab,
  BusinessSubTab,
  FinanceSubTab,
  NavSection,
  WorkspaceSnapshot,
} from './types/workspace.ts';

export default function App() {
  // In-memory session token (never persisted to localStorage per security guidelines)
  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  /** The work group that is open on the groups page; its handoffs are shown under it. */
  const [chosenGroupId, setChosenGroupId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  // The sign-in or registration screen: before the first session, and when switching to another business.
  const [authGate, setAuthGate] = useState<(GateState & { selectedId?: string }) | null>(null);
  // Set right after a business is registered: its first-run setup shows before the app does.
  const [setupBusinessId, setSetupBusinessId] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Unified 5-Destination Navigation + Contextual Sub-Tabs
  const [section, setSection] = useState<NavSection>('home');
  const [businessSubTab, setBusinessSubTab] = useState<BusinessSubTab>('sales');
  const [workflowTab, setWorkflowTab] = useState<'inbox' | 'my_desk' | 'approvals' | 'pods' | 'ocr' | 'sales' | 'purchases' | 'inventory' | 'parties' | 'assistant'>('approvals');
  const [enterpriseTab, setEnterpriseTab] = useState<'procurement' | 'treasury'>('procurement');
  const [commandTab, setCommandTab] = useState<'analytics' | 'policies' | 'enterprise' | 'modules' | 'settings'>('settings');

  const [pendingPolicyPrompt, setPendingPolicyPrompt] = useState<string>('');
  const [financeSubTab, setFinanceSubTab] = useState<FinanceSubTab>('checks');
  const [analyticsSubTab, setAnalyticsSubTab] = useState<AnalyticsSubTab>('overview');
  // Simple mode: the section the person is in, and whether its own screen (not a full view) is showing.
  // The screen is tied to the place it was opened at, so any navigation shows what is underneath.
  const {
    tab: simpleTab,
    hubOpen: simpleHubOpen,
    openTab: openSimpleTab,
    closeHub: closeSimpleHub,
  } = useSimpleSection([section, workflowTab, businessSubTab, financeSubTab, analyticsSubTab, commandTab].join('|'));
  const [navHistory, setNavHistory] = useState<
    Array<{
      section: NavSection;
      workflowTab: typeof workflowTab;
      businessSubTab: BusinessSubTab;
      financeSubTab: FinanceSubTab;
      analyticsSubTab: AnalyticsSubTab;
      commandTab: typeof commandTab;
    }>
  >([]);
  const [detailItem, setDetailItem] = useState<DetailPanelItem>(null);
  /** The sale prices to look at after a dearer purchase: those of one purchase just posted, or all that are left. */
  const [priceSheet, setPriceSheet] = useState<{ invoiceId?: string } | null>(null);
  /** After a purchase is posted. The sheet is drawn only if that purchase left a question, and only for whoever is sent them. */
  const askPricesAfter = (invoice: { id?: unknown; type?: unknown; status?: unknown } | null | undefined) => {
    if (invoice?.type === 'purchase' && invoice.status !== 'draft' && typeof invoice.id === 'string') setPriceSheet({ invoiceId: invoice.id });
  };
  const [searchQuery, setSearchQuery] = useState('');
  const [commandInput, setCommandInput] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [workNotifications, setWorkNotifications] = useState<WorkNotification[]>([]);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [pendingInlineQuestion, setPendingInlineQuestion] = useState<{ id: string; text: string } | null>(null);
  const inlineAssistantScopeRef = useRef(`${workspace?.business.id ?? ''}:${currentUser?.id ?? ''}`);
  // A layout effect: it must be over before the new screen can be used, or it closes what was just opened there.
  useLayoutEffect(() => {
    if (!workspace || !currentUser) return;
    const nextScope = `${workspace.business.id}:${currentUser.id}`;
    if (inlineAssistantScopeRef.current !== nextScope) {
      inlineAssistantScopeRef.current = nextScope;
      setPendingInlineQuestion(null);
      setInlineAiOpen(false);
    }
  }, [workspace?.business.id, currentUser?.id]);
  const [dailyClosingOpen, setDailyClosingOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(loadDarkMode);
  const toggleDarkMode = () => {
    saveDarkMode(!darkMode);
    setDarkMode(!darkMode);
  };
  const [activeRoleView, setActiveRoleView] = useState<RoleId | null>(null);
  const [creditQuestion, setCreditQuestion] = useState<{ messageFa: string; answer: (yes: boolean) => void } | null>(null);
  const askOverCredit = useCallback(
    (messageFa: string) =>
      new Promise<boolean>((resolve) => {
        setCreditQuestion({
          messageFa,
          answer: (yes) => {
            setCreditQuestion(null);
            resolve(yes);
          },
        });
      }),
    []
  );
  const [fatigueConfirm, setFatigueConfirm] = useState<{
    messageFa: string;
    onProceed: () => Promise<void>;
    /** Runs when the person goes back to look again, so the form that asked can stay open. */
    onCancel?: () => void;
  } | null>(null);

  // Offline-first & Conflict State (scoped per active business + user)
  const offlineScope = useMemo<OfflineScope | undefined>(
    () => (currentUser ? { businessId: currentUser.businessId, userId: currentUser.id } : undefined),
    [currentUser]
  );
  const [browserOnline, setBrowserOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [pendingQueueCount, setPendingQueueCount] = useState(() => getOfflineQueue().length);
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictItem[]>(() => getSyncConflicts());
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const isOffline = !browserOnline || simulateOffline;

  useEffect(() => {
    setPendingQueueCount(getOfflineQueue(offlineScope).length);
    setSyncConflicts(getSyncConflicts(offlineScope));
  }, [offlineScope]);

  // AI & Modals
  const [aiProviderMode, setAiProviderMode] = useState<'beris' | 'local'>('beris');
  const [aiStatus, setAiStatus] = useState<{
    mode: 'online' | 'local';
    model: string;
    attemptedModel?: string;
    fallbackUsed: boolean;
    reason?: string;
  }>({ mode: 'local', model: '', fallbackUsed: false });
  const [assistantBusy, setAssistantBusy] = useState(false);
  /** What was asked last; empty while it is still being read from a recording. */
  const [commandHeard, setCommandHeard] = useState('');
  const [draftSheetOpen, setDraftSheetOpen] = useState(false);
  const [draftPreview, setDraftPreview] = useState<AssistantDraftPreview | null>(null);
  const [clarifyingQ, setClarifyingQ] = useState<string | null>(null);
  const [queryMsg, setQueryMsg] = useState<string | null>(null);
  const [quickModal, setQuickModal] = useState<QuickModalKind>(null);
  /** The quick form that is an invoice or a return: these are written on the invoice screen. */
  const invoiceKind = quickModal === 'sale' || quickModal === 'purchase' || quickModal === 'sale_return' || quickModal === 'purchase_return' ? quickModal : null;
  const otherQuickModal = quickModal === 'sale' || quickModal === 'purchase' || quickModal === 'sale_return' || quickModal === 'purchase_return' ? null : quickModal;
  const [initialModalPartyId, setInitialModalPartyId] = useState<string | undefined>(undefined);
  const [checkPrefill, setCheckPrefill] = useState<CheckPrefill | null>(null);
  const [expensePrefill, setExpensePrefill] = useState<ExpensePrefill | null>(null);
  const [importWizardOpen, setImportWizardOpen] = useState(false);
  const [importWizardKind, setImportWizardKind] = useState<'parties' | 'products'>('parties');
  const [historicalDocumentOpen, setHistoricalDocumentOpen] = useState(false);
  const [workbookIntelligenceOpen, setWorkbookIntelligenceOpen] = useState(false);
  const [productModalState, setProductModalState] = useState<{ open: boolean; product: Product | null }>({
    open: false,
    product: null,
  });
  const [partyModalState, setPartyModalState] = useState<{ open: boolean; party: Party | null; kind?: PartySide; name?: string }>({
    open: false,
    party: null,
  });
  const [selectedProductIdForCatalog, setSelectedProductIdForCatalog] = useState<string | null>(null);
  /** The tab the goods page opens on when a person comes for something that lives there. */
  const [goodsTabToOpen, setGoodsTabToOpen] = useState<'stocktake' | null>(null);
  const [selectedPartyIdForParties, setSelectedPartyIdForParties] = useState<string | null>(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [shareToken, setShareToken] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('share');
  });

  // The last thing the app said. The island shows it, and forgets it when its time is up.
  const [toast, setToast] = useState<IslandMessage | null>(null);
  const [capsuleEvent, setCapsuleEvent] = useState<CapsuleEvent | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docUploadInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const [voiceMeter, setVoiceMeter] = useState<VoiceMeter | null>(null);
  const sendRecordingRef = useRef(true);
  const commandAbortRef = useRef<AbortController | null>(null);
  /** The last time the microphone was asked for; a stream that answers an earlier one is let go at once. */
  const micAskRef = useRef<object | null>(null);
  const assistantPanelRef = useRef<AssistantPanelHandle | null>(null);
  const recentRiskyApprovalsRef = useRef<number[]>([]);
  // Mirror of the ref for rendering: children (ApprovalInboxView) must see updates.
  const [recentRiskyApprovals, setRecentRiskyApprovals] = useState<number[]>([]);

  const activeLang = workspace?.business.settings.language ?? 'fa';
  // Always toman: the forms ask in toman and most pages write toman, so a page in rial beside them is read ten times wrong.
  const i18n = useMemo(() => buildI18nValue(activeLang, 'toman'), [activeLang]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    document.documentElement.lang = i18n.lang;
    document.documentElement.dir = i18n.dir;
  }, [i18n.lang, i18n.dir]);

  // Ctrl+K, Ctrl+N, "/", Ctrl+J, Alt+A and Esc are handled by the bottom island (BerisIsland).

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Set while a save ended in something other than «recorded and on screen»; see sayInstead.
  const toastHeldRef = useRef(false);
  const toastCountRef = useRef(0);
  const showToast = useCallback((text: string, more: Pick<Partial<IslandMessage>, 'tone' | 'undoInvoiceId' | 'posted'> = {}) => {
    if (toastHeldRef.current) return;
    setToast({
      tone: messageTone(text),
      ...more,
      id: `said_${++toastCountRef.current}`,
      text,
      atMs: Date.now(),
      // Whoever signs in next on this device does not read it.
      forUserId: sessionRef.current?.user.id,
    });
  }, []);
  /** What could not be done. It is red whatever words were chosen for it. */
  const showRefusal = useCallback((text: string) => showToast(text, { tone: 'error' }), [showToast]);
  const showFailure = useCallback(
    (err: unknown, fallback: string) => showRefusal(err instanceof Error ? err.message : fallback),
    [showRefusal]
  );
  /** A document that has just gone into the books: the island names it, and it can be reversed. */
  const showPosted = (text: string, invoice: { id?: string; number?: unknown; grandTotalRial?: unknown } | undefined) =>
    showToast(text, {
      undoInvoiceId: invoice?.id,
      posted: {
        number: typeof invoice?.number === 'string' ? invoice.number : undefined,
        amountRial: typeof invoice?.grandTotalRial === 'number' ? invoice.grandTotalRial : undefined,
      },
    });

  /**
   * What really happened to a save, in place of the success message its caller is about to show. Callers show
   * theirs as soon as apiMutate resolves, which is before the next timer runs.
   */
  const sayInstead = (message: string) => {
    showToast(message);
    toastHeldRef.current = true;
    setTimeout(() => {
      toastHeldRef.current = false;
    }, 0);
  };
  /** The server decides whether a document was posted or still waits for somebody's approval. */
  const showSavedInvoice = (postedText: string, invoice: Parameters<typeof showPosted>[1] & { status?: unknown }) => {
    if (invoice.status === 'draft') showToast(i18n.t('پیش‌نویس ذخیره شد و منتظر تأیید است ✓', 'Draft saved, waiting for approval ✓'));
    else showPosted(postedText, invoice);
  };
  const retryKeysRef = useRef(createRetryKeys());

  // Authenticated session mirrored in a ref so async callbacks always see the live
  // session (token + user) rather than a stale closure.
  const sessionRef = useRef<{ token: string; user: UserAccount } | null>(null);

  // Workspace refresh sequencing: only the most recently issued request may apply
  // its snapshot; refreshes requested while one is in flight are coalesced into a
  // single follow-up request (so a mutation's effect is never missed).
  const workspaceSyncRef = useRef<{
    seq: number;
    token: string | null;
    inFlight: Promise<WorkspaceSnapshot> | null;
    queued: { token: string; promise: Promise<WorkspaceSnapshot> } | null;
    /** The last load as the server sent it: later loads bring only what changed since. */
    held: { token: string; snapshot: WorkspaceSnapshot } | null;
  }>({ seq: 0, token: null, inFlight: null, queued: null, held: null });

  // Cache writes run off the critical path (idle time); last write wins.
  const pendingCacheWriteRef = useRef<{ scope: OfflineScope; snapshot: WorkspaceSnapshot } | null>(null);
  const cacheWriteScheduledRef = useRef(false);
  const scheduleWorkspaceCacheWrite = useCallback((scope: OfflineScope, snapshot: WorkspaceSnapshot) => {
    pendingCacheWriteRef.current = { scope, snapshot };
    if (cacheWriteScheduledRef.current) return;
    cacheWriteScheduledRef.current = true;
    scheduleIdle(() => {
      cacheWriteScheduledRef.current = false;
      const pending = pendingCacheWriteRef.current;
      pendingCacheWriteRef.current = null;
      const session = sessionRef.current;
      // Drop writes for a session that ended/switched in the meantime.
      if (!pending || !session || session.user.id !== pending.scope.userId) return;
      saveWorkspaceCache(pending.scope, pending.snapshot);
    });
  }, []);

  /** Nothing more is expected from the server; whatever still arrives is thrown away. */
  const cancelCommand = useCallback(() => {
    commandAbortRef.current?.abort();
    commandAbortRef.current = null;
    setAssistantBusy(false);
    assistantPanelRef.current?.stop();
  }, []);

  const endRecording = useCallback((send: boolean) => {
    sendRecordingRef.current = send;
    micAskRef.current = null;
    mediaRecorderRef.current?.stop();
    setIsRecordingVoice(false);
  }, []);

  const applySession = useCallback((nextToken: string, nextUser: UserAccount) => {
    const previous = sessionRef.current?.user;
    if (previous && (previous.id !== nextUser.id || previous.businessId !== nextUser.businessId)) {
      // User switch: never leave the previous user's snapshot on the device.
      clearWorkspaceCache({ businessId: previous.businessId, userId: previous.id });
      pendingCacheWriteRef.current = null;
      // Nor what they were asking, saying or being shown.
      endRecording(false);
      cancelCommand();
      setCommandInput('');
      setCommandHeard('');
      setPendingInlineQuestion(null);
      setDraftPreview(null);
      setClarifyingQ(null);
      setQueryMsg(null);
      setDraftSheetOpen(false);
      setExpensePrefill(null);
      setCheckPrefill(null);
      setQuickModal(null);
      setCapsuleEvent(null);
      setToast(null);
    }
    sessionRef.current = { token: nextToken, user: nextUser };
    setToken(nextToken);
    setCurrentUser(nextUser);
  }, [cancelCommand, endRecording]);

  const fetchWorkspace = useCallback(
    (authToken: string): Promise<WorkspaceSnapshot> => {
      const sync = workspaceSyncRef.current;
      const start = (): Promise<WorkspaceSnapshot> => {
        // Requests for a token that is no longer the live session never take a
        // sequence number, so they can neither apply nor supersede live requests.
        const requestId = sessionRef.current?.token === authToken ? ++sync.seq : -1;
        const request = (async () => {
          const held = sync.held?.token === authToken ? sync.held.snapshot : null;
          const snap = await loadWorkspace<WorkspaceSnapshot>(authToken, held);
          // Apply only the latest response for the live session token.
          if (requestId === sync.seq && sessionRef.current?.token === authToken) {
            sync.held = { token: authToken, snapshot: snap };
            setWorkspace(snap);
            const user = sessionRef.current.user;
            scheduleWorkspaceCacheWrite({ businessId: snap.business.id, userId: user.id }, snap);
          }
          return snap;
        })();
        sync.token = authToken;
        sync.inFlight = request;
        const clear = () => {
          if (sync.inFlight === request) sync.inFlight = null;
        };
        request.then(clear, clear);
        return request;
      };

      if (sync.queued?.token === authToken) {
        // A follow-up refresh is already scheduled after the in-flight one.
        return sync.queued.promise;
      }
      if (sync.inFlight && sync.token === authToken) {
        const queued = {
          token: authToken,
          promise: sync.inFlight
            .catch(() => undefined)
            .then(() => {
              if (sync.queued === queued) sync.queued = null;
              return start();
            }),
        };
        sync.queued = queued;
        return queued.promise;
      }
      return start();
    },
    [scheduleWorkspaceCacheWrite]
  );

  const fetchUserNotifications = useCallback(async (authToken: string): Promise<WorkNotification[]> => {
    const res = await fetch('/api/work-center/notifications', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const payload = await safeReadJson<{ notifications: WorkNotification[] }>(
      res,
      'خطا در دریافت اعلان‌های شخصی'
    );
    return Array.isArray(payload.notifications) ? payload.notifications : [];
  }, []);

  const refreshUserNotifications = useCallback(async () => {
    if (!token) {
      setWorkNotifications([]);
      setNotificationError(null);
      return [];
    }
    const next = await fetchUserNotifications(token);
    setWorkNotifications(next);
    setNotificationError(null);
    return next;
  }, [token, fetchUserNotifications]);

  const markUserNotificationRead = useCallback(async (notificationId?: string) => {
    if (!token) return;
    const idempotencyKey = createIdempotencyKey();
    const url = notificationId
      ? `/api/work-center/notifications/${encodeURIComponent(notificationId)}/read`
      : '/api/work-center/notifications/read-all';
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ idempotencyKey }),
      });
      await safeReadJson<{ ok: boolean }>(res, 'خطا در به‌روزرسانی وضعیت اعلان');
      await refreshUserNotifications();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'خطا در به‌روزرسانی اعلان';
      setNotificationError(message);
      showRefusal(message);
    }
  }, [token, refreshUserNotifications, showRefusal]);

  useEffect(() => {
    if (!token) {
      setWorkNotifications([]);
      setNotificationError(null);
      return;
    }
    let active = true;
    void fetchUserNotifications(token)
      .then((next) => {
        if (!active) return;
        setWorkNotifications(next);
        setNotificationError(null);
      })
      .catch((err) => {
        if (!active) return;
        setNotificationError(err instanceof Error ? err.message : 'خطا در دریافت اعلان‌ها');
      });
    return () => {
      active = false;
    };
  }, [token, currentUser?.id, fetchUserNotifications]);

  // Live data: while the app is open it follows the business. What a colleague records (or this
  // person, in another window) arrives within a few seconds, with no refresh button and no reload.
  const shownChangeMarkRef = useRef<string | null>(null);
  shownChangeMarkRef.current = workspace?.changeMark ?? null;
  // The same request carries this person's own mark for conversations: it moves when something is
  // said in a group they read, and only the conversation screens load again for it.
  const [talkMark, setTalkMark] = useState<string | undefined>(undefined);
  // What is new in all the groups this person reads: the menu and the phone bar count it on every page.
  const [talkNews, setTalkNews] = useState<TalkTotals>({ groups: 0, unread: 0, mentions: 0 });
  // The same list, kept whole: the «گفت‌وگو» button on a customer, an invoice, goods or a task shows what is new about it.
  const [talkList, setTalkList] = useState<ConversationSummary[]>([]);
  // Moved by a screen that has just read something, so the counts are asked again without waiting for the pulse.
  const [talkAsked, setTalkAsked] = useState(0);
  useEffect(() => {
    if (!token) {
      setTalkNews({ groups: 0, unread: 0, mentions: 0 });
      setTalkList([]);
      return;
    }
    const controller = new AbortController();
    fetchApiJson<{ conversations?: ConversationSummary[] }>({ url: '/api/conversations', token, signal: controller.signal })
      .then((got) => {
        if (controller.signal.aborted) return;
        const list = got.conversations ?? [];
        setTalkList(list);
        setTalkNews(talkTotals(list));
      })
      .catch(() => undefined); // The count is asked again with the next thing said.
    return () => controller.abort();
  }, [token, talkMark, talkAsked]);
  const myUserId = currentUser?.id;
  const talkSession = useMemo<TalkSession | null>(
    () => (token && myUserId ? { token, myUserId, talk: talkMark, list: talkList, refresh: () => setTalkAsked((n) => n + 1) } : null),
    [token, myUserId, talkMark, talkList]
  );
  useEffect(() => {
    if (!token) return;
    return watchWorkspace({
      readMark: async () => {
        const res = await fetch('/api/workspace/pulse', { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) return null;
        const body = (await res.json()) as { mark?: unknown; talk?: unknown };
        if (typeof body.talk === 'string') setTalkMark(body.talk);
        return typeof body.mark === 'string' ? body.mark : null;
      },
      shownMark: () => shownChangeMarkRef.current,
      refresh: async () => {
        await fetchWorkspace(token);
        // The bell follows too; a failure here leaves the last list on screen.
        await fetchUserNotifications(token).then(setWorkNotifications, () => undefined);
      },
    });
  }, [token, fetchWorkspace, fetchUserNotifications]);

  useEffect(() => {
    if (!notifOpen || !token) return;
    let active = true;
    void fetchUserNotifications(token)
      .then((next) => {
        if (!active) return;
        setWorkNotifications(next);
        setNotificationError(null);
      })
      .catch((err) => {
        if (!active) return;
        setNotificationError(err instanceof Error ? err.message : 'خطا در دریافت اعلان‌ها');
      });
    return () => {
      active = false;
    };
  }, [notifOpen, token, currentUser?.id, fetchUserNotifications]);

  const openAuthGate = useCallback(
    async (selectedId?: string) => {
      const inSession = sessionRef.current !== null;
      if (!inSession) setLoading(true);
      setLoginError(null);
      try {
        const res = await fetch('/api/auth/businesses');
        const data = await safeReadJson<GateState>(res, 'خطا در اتصال به سرور');
        setAuthGate({ ...data, selectedId });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'خطا در اتصال';
        // With a business already open, a failed switch leaves it as it is.
        if (inSession) showRefusal(message);
        else setLoginError(message);
      } finally {
        if (!inSession) setLoading(false);
      }
    },
    [showToast]
  );

  /** Another role of a test-fixture business; the server refuses this for every real one. */
  const enterDemoSession = useCallback(
    async (businessId: string, role: UserRole) => {
      setLoading(true);
      setLoginError(null);
      try {
        const res = await fetch('/api/auth/demo-enter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ businessId, role }),
        });
        const data = await safeReadJson<{ token: string; user: UserAccount }>(res, 'ورود ناموفق');
        applySession(data.token, data.user);
        await fetchWorkspace(data.token);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'خطا در اتصال';
        // The offline cache may only back the CURRENT authenticated session. Never
        // show another business/user's cached snapshot while token/user still
        // belong to the previous session (mutations would go to the wrong tenant).
        const session = sessionRef.current;
        if (session) {
          setWorkspace((current) => {
            if (current && current.business.id === session.user.businessId) return current;
            return loadWorkspaceCache<WorkspaceSnapshot>({
              businessId: session.user.businessId,
              userId: session.user.id,
            });
          });
          setLoginError(message);
          showRefusal(message);
        } else {
          setLoginError(message);
        }
      } finally {
        setLoading(false);
      }
    },
    [applySession, fetchWorkspace, showToast]
  );

  useEffect(() => {
    if (shareToken) return;
    // A colleague opens their own business with ?business=<id>.
    void openAuthGate(new URLSearchParams(window.location.search).get('business') ?? undefined);
  }, [openAuthGate, shareToken]);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/ai/status?providerMode=${aiProviderMode}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.aiStatus) setAiStatus(d.aiStatus);
      })
      .catch(() => {});
  }, [token, aiProviderMode]);

  // Flush queued offline mutations automatically when online with conflict capture (409)
  useEffect(() => {
    if (isOffline || !token) return;
    if (getOfflineQueue(offlineScope).length === 0) return;

    (async () => {
      try {
        const syncedCount = await flushOfflineMutationQueue({
          token,
          scope: offlineScope,
          onSyncedItem: (_item, remaining) => setPendingQueueCount(remaining),
          onConflictItem: (conflicts, remaining) => {
            setSyncConflicts(conflicts);
            setPendingQueueCount(remaining);
            setConflictModalOpen(true);
          },
        });
        await fetchWorkspace(token);
        if (syncedCount > 0) {
          showToast(i18n.t('تغییرات آفلاین همگام‌سازی شد ✓', 'Offline changes synced ✓'));
        }
      } catch (err) {
        showFailure(err, i18n.t('خطا در همگام‌سازی تغییرات آفلاین', 'Failed to sync offline changes'));
      }
    })();
  }, [isOffline, token, offlineScope, fetchWorkspace, showToast, i18n]);

  const navigateTo = useCallback(
    (next: NavSection, subTab?: string) => {
      let nextWorkflowTab = workflowTab;
      let nextBusinessSubTab = businessSubTab;
      let nextFinanceSubTab = financeSubTab;
      let nextAnalyticsSubTab = analyticsSubTab;
      let nextCommandTab = commandTab;

      if (next === 'business') {
        if (subTab === 'review' || subTab === 'ocr') {
          nextBusinessSubTab = 'review';
          nextWorkflowTab = 'ocr';
        } else if (subTab === 'inbox') {
          nextWorkflowTab = 'inbox';
        } else if (subTab === 'my_desk') {
          nextWorkflowTab = 'my_desk';
        } else if (subTab === 'approvals') {
          nextWorkflowTab = 'approvals';
        } else if (subTab === 'pods') {
          nextWorkflowTab = 'pods';
        } else if (subTab) {
          nextBusinessSubTab = subTab as BusinessSubTab;
          nextWorkflowTab = subTab as 'sales' | 'purchases' | 'inventory' | 'parties';
        } else {
          nextWorkflowTab = 'approvals';
        }
      } else if (next === 'assistant') {
        nextWorkflowTab = 'assistant';
      } else if (next === 'finance' && subTab) {
        nextFinanceSubTab = subTab as FinanceSubTab;
      } else if (next === 'analytics') {
        nextCommandTab = 'analytics';
        if (subTab) nextAnalyticsSubTab = subTab as AnalyticsSubTab;
      } else if (next === 'settings') {
        nextCommandTab =
          subTab === 'policies' || subTab === 'enterprise' || subTab === 'modules'
            ? subTab
            : subTab === 'treasury'
              ? 'enterprise'
              : 'settings';
        setEnterpriseTab(subTab === 'treasury' ? 'treasury' : 'procurement');
      }

      const routeChanged =
        next !== section ||
        nextWorkflowTab !== workflowTab ||
        nextBusinessSubTab !== businessSubTab ||
        nextFinanceSubTab !== financeSubTab ||
        nextAnalyticsSubTab !== analyticsSubTab ||
        nextCommandTab !== commandTab;

      if (routeChanged) {
        setNavHistory((h) => [
          ...h.slice(-19),
          {
            section,
            workflowTab,
            businessSubTab,
            financeSubTab,
            analyticsSubTab,
            commandTab,
          },
        ]);
      }

      setSection(next);
      setWorkflowTab(nextWorkflowTab);
      setBusinessSubTab(nextBusinessSubTab);
      setFinanceSubTab(nextFinanceSubTab);
      setAnalyticsSubTab(nextAnalyticsSubTab);
      setCommandTab(nextCommandTab);
    },
    [section, workflowTab, businessSubTab, financeSubTab, analyticsSubTab, commandTab]
  );

  const goBack = useCallback(() => {
    if (navHistory.length === 0) {
      if (section !== 'home') {
        setSection('home');
      }
      return;
    }
    const prev = navHistory[navHistory.length - 1];
    setNavHistory((h) => h.slice(0, -1));
    setSection(prev.section);
    setWorkflowTab(prev.workflowTab);
    setBusinessSubTab(prev.businessSubTab);
    setFinanceSubTab(prev.financeSubTab);
    setAnalyticsSubTab(prev.analyticsSubTab);
    setCommandTab(prev.commandTab);
  }, [navHistory, section]);

  // Safe API helper with offline queue fallback + optimistic version + Idempotency-Key support
  const apiMutate = async (
    url: string,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body: unknown,
    offlineLabel: string,
    expectedVersion?: number,
    /** For a request that must stay one document however many times it is sent, such as a draft the assistant prepared. */
    sameRequestKey?: string
  ) => {
    const signature = JSON.stringify([method, url, expectedVersion ?? null, body ?? null]);
    const idempotencyKey = sameRequestKey || retryKeysRef.current.keyFor(signature);
    if (isOffline) {
      const nextQueue = enqueueOfflineMutation(
        {
          idempotencyKey,
          url,
          method,
          body,
          expectedVersion,
          description: offlineLabel,
        },
        offlineScope
      );
      retryKeysRef.current.answered(signature);
      setPendingQueueCount(nextQueue.length);
      sayInstead(i18n.t('آفلاین هستید؛ در صف ارسال ماند و هنوز ثبت نشده است', 'Offline: waiting to be sent, not recorded yet'));
      return null;
    }
    const data = await mutateApiJson<{ invoice?: { id?: string }; [key: string]: unknown }>({
      url,
      method,
      token,
      body,
      expectedVersion,
      idempotencyKey,
    }).catch((err: unknown) => {
      if (isAnswerLost(err)) retryKeysRef.current.lost(signature, idempotencyKey);
      else retryKeysRef.current.answered(signature);
      throw err;
    });
    retryKeysRef.current.answered(signature);
    if (token) {
      try {
        await fetchWorkspace(token);
      } catch {
        // The change is recorded; calling it a failure would make people send it again.
        sayInstead(i18n.t('ثبت شد، ولی صفحه تازه نشد؛ آن را دوباره باز کنید', 'Recorded, but the screen could not be refreshed; reload it'));
      }
    }
    return data;
  };

  const draftSavingRef = useRef(false);
  const runWithFatigueGuard = async (isHighRisk: boolean, onProceed: () => Promise<void>, onCancel?: () => void) => {
    const check = checkApprovalFatigue({
      recentTimestampsMs: recentRiskyApprovalsRef.current,
      isHighRisk,
    });
    if (check.triggered && check.reasonFa) {
      setFatigueConfirm({
        messageFa: check.reasonFa,
        onProceed: async () => {
          recentRiskyApprovalsRef.current = [...recentRiskyApprovalsRef.current.slice(-10), Date.now()];
          setRecentRiskyApprovals(recentRiskyApprovalsRef.current);
          await onProceed();
        },
        onCancel,
      });
      return;
    }
    if (isHighRisk) {
      recentRiskyApprovalsRef.current = [...recentRiskyApprovalsRef.current.slice(-10), Date.now()];
      setRecentRiskyApprovals(recentRiskyApprovalsRef.current);
    }
    await onProceed();
  };

  const handleApplyUserPolicy = async (userId: string, patch: Partial<UserPolicy>, summaryFa: string) => {
    try {
      await apiMutate(`/api/os/policies/${userId}`, 'PUT', patch, 'اعمال سیاست دسترسی');
      showToast(`${summaryFa} ✓`);
    } catch (err) {
      showFailure(err, 'خطا در به‌روزرسانی سیاست دسترسی');
    }
  };

  /** `false` when it was not posted, so the screen that asked stays open. */
  const handleConfirmDraft = async (invoiceId: string): Promise<void | false> => {
    const targetInv = workspace?.invoices.find((i) => i.id === invoiceId);
    const isHighRisk = Boolean(targetInv && isHighValueDocument(targetInv.grandTotalRial));
    return new Promise<void | false>((resolve) => {
      const confirm = async () => {
        try {
          const res = await postWithCreditQuestion(
            (extra) => apiMutate(`/api/invoices/${invoiceId}/confirm`, 'POST', extra, 'تأیید پیش‌نویس فاکتور'),
            askOverCredit
          );
          if (res === false) return resolve(false);
          setDetailItem(null);
          showPosted(i18n.t('سند با موفقیت ثبت قطعی شد ✓', 'Document confirmed & posted ✓'), { ...res?.invoice, id: invoiceId });
          askPricesAfter(res?.invoice ? { ...res.invoice, id: invoiceId } : null);
          resolve();
        } catch (err) {
          showFailure(err, 'خطا در تأیید');
          resolve(false);
        }
      };
      void runWithFatigueGuard(isHighRisk, confirm, () => resolve(false));
    });
  };

  const handleSendAgain = async (invoiceId: string) => {
    try {
      const res = await apiMutate(`/api/work-center/approvals/${invoiceId}/send-again`, 'POST', {}, 'فرستادن دوباره برای تأیید');
      setDetailItem(null);
      showToast(String(res?.statusMessage ?? '') || i18n.t('دوباره برای تأیید فرستاده شد.', 'Sent for approval again.'), { tone: 'success' });
    } catch (err) {
      showFailure(err, 'خطا در فرستادن دوباره');
    }
  };

  const handleConvertToInvoice = async (invoiceId: string) => {
    try {
      const res = await apiMutate(`/api/invoices/${invoiceId}/convert`, 'POST', {}, 'تبدیل به فاکتور قطعی');
      showPosted(i18n.t('پیش‌فاکتور به فاکتور قطعی تبدیل شد ✓', 'Converted to confirmed invoice ✓'), res?.invoice);
    } catch (err) {
      showFailure(err, 'خطا در تبدیل');
    }
  };

  const handleDiscardDraft = async (invoiceId: string) => {
    try {
      await apiMutate(`/api/invoices/${invoiceId}`, 'DELETE', undefined, 'لغو پیش‌نویس');
      showToast(i18n.t('پیش‌نویس لغو شد.', 'Draft discarded.'), { tone: 'success' });
    } catch (err) {
      showFailure(err, 'خطا');
    }
  };

  const handleReverseInvoice = async (invoiceId: string, reason: string) => {
    try {
      await apiMutate(`/api/invoices/${invoiceId}/reverse`, 'POST', { reason }, 'برگردان سند');
      setDetailItem(null);
      showToast(i18n.t('سند معکوس در دفتر روزنامه ثبت و فاکتور برگردان شد.', 'Invoice reversed with compensating journal entry.'), { tone: 'success' });
    } catch (err) {
      showFailure(err, 'خطا در برگردان');
    }
  };

  /** The island offers to take back what was just posted: that opens the document with the question, it does not do it. */
  const askReverseInvoice = (invoiceId: string) => {
    const invoice = workspace?.invoices.find((i) => i.id === invoiceId);
    if (invoice) setDetailItem({ kind: 'invoice', invoice, askReverse: true });
    else showRefusal(i18n.t('این سند هنوز در فهرست نیامده است؛ آن را از فهرست فاکتورها باز کنید.', 'This document is not listed yet; open it from the invoice list.'));
  };

  const applyCommandPayload = async (
    rawText: string,
    data: {
      aiStatus?: typeof aiStatus;
      parsed?: {
        action?: string;
        clarifyingQuestion?: string;
        partyId?: string;
        expenseAmountRial?: number;
        expenseTitle?: string;
        paymentMode?: string;
        providerName?: string;
      };
      draftPreview?: Omit<AssistantDraftPreview, 'providerName'> | null;
    }
  ) => {
    if (!workspace) return;
    if (data.aiStatus) {
      setAiStatus(data.aiStatus);
    }

    const parsed = data.parsed as
      | {
          action?: string;
          clarifyingQuestion?: string;
          partyId?: string;
          expenseAmountRial?: number;
          expenseTitle?: string;
          paymentMode?: string;
          providerName?: string;
          reply?: string;
          suggestedActions?: Array<{ label: string; targetSection: string }>;
        }
      | undefined;

    if (!parsed || parsed.action === 'clarify') {
      setClarifyingQ(parsed?.clarifyingQuestion || 'لطفاً جزئیات بیشتری بنویسید.');
      setDraftSheetOpen(true);
    } else if (parsed.action === 'business_answer' && parsed.reply) {
      setQueryMsg(parsed.reply);
      setDraftSheetOpen(true);
    } else if (parsed.action === 'query_customer' && parsed.partyId) {
      const party = workspace.parties.find((p) => p.id === parsed.partyId);
      const target = party
        ? knownPartyBalances({ ...workspace, parties: [party] }, todayIsoDate(), ledgerAggregate ?? undefined).find(
            (b) => b.partyId === party.id
          )
        : undefined;
      setQueryMsg(
        target
          ? `تراز حساب «${target.partyName}»: ${formatToman(Math.abs(target.netReceivableRial))} (${
              target.netReceivableRial >= 0 ? 'بدهکار به شما' : 'طلبکار از شما'
            })`
          : 'اطلاعات حساب یافت نشد.'
      );
      setDraftSheetOpen(true);
    } else if (parsed.action === 'create_expense_draft' && parsed.expenseAmountRial) {
      // What was read from the command is only a suggestion: the person checks it in the form and posts it.
      setExpensePrefill({
        title: parsed.expenseTitle || rawText,
        amountRial: parsed.expenseAmountRial,
        paymentSource: parsed.paymentMode === 'bank' ? 'bank' : 'cash',
      });
      setQuickModal('expense');
    } else if (data.draftPreview) {
      setDraftPreview({
        ...data.draftPreview,
        providerName: parsed.providerName ?? '',
      });
      setDraftSheetOpen(true);
    } else {
      setClarifyingQ(parsed.clarifyingQuestion || 'لطفاً نام مشتری، کالا و تعداد را دقیق‌تر بنویسید.');
      setDraftSheetOpen(true);
    }
  };

  const handleRunCommand = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || !token || !workspace) return;
    setCommandHeard(trimmed);
    const { signal, end } = beginCommand();
    setDraftPreview(null);
    setClarifyingQ(null);
    setQueryMsg(null);

    try {
      const res = await fetch('/api/ai/command', {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: trimmed, providerMode: aiProviderMode }),
      });
      const data = await safeReadJson<Parameters<typeof applyCommandPayload>[1]>(res, 'خطا در تحلیل دستور');
      if (signal.aborted) return;
      await applyCommandPayload(trimmed, data);
      setCommandInput('');
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
        setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
      }
      showFailure(err, 'خطا در اجرای دستور');
    } finally {
      end();
    }
  };

  const ownAudience = () => {
    const user = sessionRef.current?.user;
    return user && { businessIds: [user.businessId], userIds: [user.id] };
  };

  /** False once somebody else has signed in: what the first one was waiting for is not theirs. */
  const stillHere = () => sessionRef.current?.token === token;

  const handlePhotoUploadDirect = async (imageDataUrl: string, title: string) => {
    if (!token) return;
    if (isOffline) {
      const nextQueue = enqueueOfflineMutation(
        {
          url: '/api/ai/ocr-invoice',
          method: 'POST',
          body: { imageDataUrl, title, providerMode: aiProviderMode },
          description: `اسکن عکس فاکتور: ${title || 'فاکتور'}`,
        },
        offlineScope
      );
      setPendingQueueCount(nextQueue.length);
      showToast(
        i18n.t(
          'آفلاین هستید؛ عکس فاکتور در صف ذخیره شد و پس از اتصال خودکار ارسال می‌شود.',
          'Offline — invoice photo queued for automatic upload.'
        )
      );
      return;
    }

    try {
      const res = await fetch('/api/ai/ocr-invoice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ imageDataUrl, title, providerMode: aiProviderMode }),
      });
      const data = await safeReadJson<{ aiStatus?: typeof aiStatus; reviewItem?: { id: string } }>(res, 'خطا در استخراج تصویر');
      if (!stillHere()) return;
      if (data.aiStatus) {
        setAiStatus(data.aiStatus);
      }
      await fetchWorkspace(token);
      if (!stillHere()) return;
      navigateTo('business', 'review');
      setCapsuleEvent({
        id: data.reviewItem ? `${SCANNED}${data.reviewItem.id}` : `scan_${Date.now()}`,
        kind: 'document',
        priority: 'normal',
        // The server queues only what the one who sent it may see there, so it is told to that person.
        permission: SELF,
        own: true,
        tier: 1,
        privacy: 'summary',
        audience: ownAudience(),
        title: i18n.t('سند اسکن‌شده آماده بررسی است', 'Scanned document ready for review'),
        items: [
          { label: i18n.t('عنوان', 'Document'), value: title || i18n.t('فاکتور اسکن‌شده', 'Scanned invoice') },
          { label: i18n.t('وضعیت', 'Status'), value: i18n.t('صف بازبینی OCR', 'OCR review queue') },
        ],
        actions: [{ id: 'open_review', label: i18n.t('بازبینی و تأیید', 'Open review'), intent: 'primary' }],
      });
    } catch (err) {
      if (!stillHere()) return;
      if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
        setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
      }
      throw err;
    }
  };

  const handleScanCheckPhoto = async (imageDataUrl: string) => {
    if (!token) return;
    if (isOffline) {
      showRefusal(
        i18n.t(
          'آفلاین هستید؛ اسکن خودکار چک نیازمند اینترنت است. می‌توانید مشخصات چک را دستی ثبت کنید.',
          'Offline — check scanning requires internet; you can enter check details manually.'
        )
      );
      return;
    }
    try {
      const res = await fetch('/api/ai/ocr-check', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ imageDataUrl, providerMode: aiProviderMode }),
      });
      const data = await safeReadJson<{ extracted: CheckPrefill & { partyId?: string }; aiStatus?: typeof aiStatus }>(
        res,
        'خطا در خواندن تصویر چک'
      );
      if (!stillHere()) return;
      if (data.aiStatus) {
        setAiStatus(data.aiStatus);
      }
      setCheckPrefill(data.extracted);
      setInitialModalPartyId(data.extracted.partyId || undefined);
      setQuickModal('check');
      showToast(i18n.t('اطلاعات چک استخراج شد — لطفاً بررسی و تأیید کنید.', 'Check extracted — please verify.'));
    } catch (err) {
      if (!stillHere()) return;
      if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
        setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
      }
      showFailure(err, 'خطا در خواندن تصویر چک');
    }
  };

  const handleSaveDraftFromAgent = async (draft: AgentDraftPreview, confirmNow: boolean) => {
    const res = await postWithCreditQuestion((extra) => apiMutate(
      '/api/invoices',
      'POST',
      {
        type: draft.invoiceType,
        docKind: draft.docKind,
        partyId: draft.partyId,
        issueDateIso: draft.issueDateIso,
        dueDateIso: draft.dueDateIso,
        lines: draft.lines,
        notes: draft.notes,
        // Quotes, proformas and orders always remain drafts; final confirmation is invoice-only.
        confirmNow: draft.docKind === 'invoice' ? confirmNow : false,
        ...extra,
      },
      'ثبت سند از دستیار هوشمند',
      undefined,
      draft.draftId ? `assistant-draft:${draft.draftId}` : undefined
    ), askOverCredit);
    if (res === false) return;
    if (res?.replayed === true) {
      showToast(
        i18n.t(
          'این پیش‌نویس قبلاً در بریس ذخیره شده است و دوباره ساخته نشد. آن را در فهرست فاکتورها باز کنید.',
          'This draft was already saved in Beris and was not created again. Open it from the invoice list.'
        )
      );
      return;
    }
    if (confirmNow && draft.docKind === 'invoice') {
      showSavedInvoice(i18n.t('سند با موفقیت ثبت قطعی شد ✓', 'Invoice confirmed ✓'), res?.invoice ?? {});
    } else {
      showToast(i18n.t('پیش‌نویس ذخیره شد ✓', 'Draft saved ✓'));
    }
  };

  const beginCommand = () => {
    // Only the last question counts; an earlier one that is still out is not answered any more.
    commandAbortRef.current?.abort();
    const asking = new AbortController();
    commandAbortRef.current = asking;
    setAssistantBusy(true);
    return {
      signal: asking.signal,
      end: () => {
        if (commandAbortRef.current !== asking) return;
        commandAbortRef.current = null;
        setAssistantBusy(false);
      },
    };
  };

  const handleVoiceMic = async () => {
    if (isRecordingVoice) {
      endRecording(true);
      return;
    }

    if (isOffline || !token) {
      showRefusal(i18n.t('فرمان صوتی به سرور بریس نیاز دارد؛ دستور را تایپ کنید.', 'Voice needs the Beris server; please type.'));
      return;
    }
    if (aiProviderMode === 'local' || !canRecordAudio()) {
      showRefusal(describeVoiceUnavailable(aiProviderMode === 'local', i18n.lang));
      return;
    }
    const ask = {};
    micAskRef.current = ask;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (micAskRef.current !== ask) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      mediaStreamRef.current = stream;
      const mime = pickSupportedAudioMimeType();
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const resolvedMime = mime || recorder.mimeType || 'audio/webm';
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        meter?.close();
        setVoiceMeter(null);
        // Also when it ended by itself, for instance because the microphone was unplugged.
        setIsRecordingVoice(false);
        if (!sendRecordingRef.current) return;
        const blob = new Blob(chunks, { type: resolvedMime });
        if (blob.size < 200) {
          showRefusal(i18n.t('صدایی ضبط نشد؛ لطفاً هنگام صحبت کمی بیشتر صبر کنید.', 'No audio captured; please speak slightly longer.'));
          return;
        }

        setCommandHeard('');
        const { signal, end } = beginCommand();
        setDraftPreview(null);
        setClarifyingQ(null);
        setQueryMsg(null);
        try {
          const audioDataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('خواندن فایل صوتی ناموفق بود.'));
            reader.readAsDataURL(blob);
          });
          const res = await fetch('/api/ai/transcribe-command', {
            method: 'POST',
            signal,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ audioDataUrl, providerMode: aiProviderMode, lang: i18n.lang, transcribeOnly: true }),
          });
          const data = await safeReadJson<{
            transcript?: string;
            aiStatus?: typeof aiStatus;
          }>(res, 'تبدیل صدا انجام نشد');
          if (signal.aborted) return;
          if (data.aiStatus) {
            setAiStatus(data.aiStatus);
          }
          if (!data.transcript?.trim()) {
            throw new Error(i18n.t('متن قابل تشخیصی از صدا دریافت نشد.', 'No speech transcript was detected.'));
          }
          setCommandInput('');
          handleDynamicCommandSubmit(data.transcript);
        } catch (err) {
          if (signal.aborted) return;
          if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
            setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
          }
          showFailure(err, 'خطا در تبدیل صوت');
        } finally {
          end();
        }
      };
      mediaRecorderRef.current = recorder;
      sendRecordingRef.current = true;
      recorder.start();
      const meter = createVoiceMeter(stream);
      setVoiceMeter(meter);
      setIsRecordingVoice(true);
    } catch (err) {
      if (micAskRef.current !== ask) return;
      mediaStreamRef.current?.getTracks().forEach((tr) => tr.stop());
      mediaStreamRef.current = null;
      showRefusal(describeVoiceError(err, i18n.lang));
    }
  };

  // ---- Derived values (memoised; hooks must stay above the early returns) ----
  // Typing in the command/search box re-renders App; none of the work below may
  // depend on that, so each value is keyed only on the snapshot arrays it reads.
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const prefersReducedMotion = useReducedMotion();
  const wsJournalEntries = workspace?.journalEntries;
  const wsInvoices = workspace?.invoices;
  const wsHeldDrafts = workspace?.heldDrafts;
  const wsChecks = workspace?.checks;
  const wsReviewQueue = workspace?.reviewQueue;
  const scannedId = capsuleEvent?.id.startsWith(SCANNED) ? capsuleEvent.id.slice(SCANNED.length) : null;
  const scanReviewed = scannedId !== null && !wsReviewQueue?.some((item) => item.id === scannedId && item.status === 'pending');
  const wsWorkPods = workspace?.workPods;

  const ledgerAggregate = useMemo(
    () => (wsJournalEntries ? buildLedgerAggregate(wsJournalEntries) : null),
    [wsJournalEntries]
  );

  const owedByParty = useCallback(
    (party: Party): number | null => {
      if (!workspace) return null;
      const balance = knownPartyBalances({ ...workspace, parties: [party] }, todayIsoDate(), ledgerAggregate ?? undefined).find((b) => b.partyId === party.id);
      return balance ? balance.netReceivableRial : null;
    },
    [workspace, ledgerAggregate]
  );
  const saleCreditSource = useMemo<SaleCreditSource | null>(
    () =>
      workspace && {
        ask: askOverCredit,
        creditOf: (sale) => {
          const invoice = 'invoiceId' in sale ? workspace.invoices.find((i) => i.id === sale.invoiceId) : sale;
          const party = invoice && workspace.parties.find((p) => p.id === invoice.partyId);
          if (!invoice || !party) return null;
          return saleCredit(invoice, party, owedByParty(party));
        },
        owedBy: (partyId) => {
          const party = workspace.parties.find((p) => p.id === partyId);
          return party ? owedByParty(party) : null;
        },
      },
    [workspace, owedByParty, askOverCredit]
  );

  const workQueueCounts = useMemo(() => {
    let pendingReviews = 0;
    for (const r of wsReviewQueue ?? []) if (r.status === 'pending') pendingReviews++;
    let dueSoonChecks = 0;
    let bouncedChecks = 0;
    for (const c of wsChecks ?? []) {
      if (c.status === 'in_flow' || c.status === 'deposited') dueSoonChecks++;
      else if (c.status === 'bounced') bouncedChecks++;
    }
    let draftInvoices = 0;
    for (const i of wsInvoices ?? []) if (waitsForMe(i, wsHeldDrafts)) draftInvoices++;
    let openApprovalHandoffs = 0;
    for (const pod of wsWorkPods ?? []) {
      for (const item of pod.items) {
        if (
          item.stage === 'needs_review' ||
          item.stage === 'handed_off' ||
          item.stage === 'approved' ||
          item.stage === 'disputed'
        ) {
          openApprovalHandoffs++;
        }
      }
    }
    return { pendingReviews, dueSoonChecks, bouncedChecks, draftInvoices, openApprovalHandoffs };
  }, [wsReviewQueue, wsChecks, wsInvoices, wsHeldDrafts, wsWorkPods]);

  const unreadNotificationCount = useMemo(
    () => workNotifications.filter((notification) => !notification.isRead).length,
    [workNotifications]
  );

  // Stable provider inputs: WorkspaceProvider memoises its context value on these,
  // so fresh object literals here would re-render every context consumer.
  const activeUserId = currentUser?.id;
  const activeUserName = currentUser?.name;
  const activeUserRole = currentUser?.role;
  const activeUserValue = useMemo(
    () =>
      activeUserId && activeUserRole
        ? { id: activeUserId, name: activeUserName ?? '', role: activeUserRole }
        : null,
    [activeUserId, activeUserName, activeUserRole]
  );
  const orgId = workspace?.business.id;
  const orgName = workspace?.business.name;
  const orgTradeSegment = workspace?.business.tradeSegment;
  const orgDemoUnlocked = workspace?.business.demoUnlocked;
  const activeOrganizationValue = useMemo(
    () =>
      orgId
        ? { id: orgId, name: orgName ?? '', tradeSegment: orgTradeSegment, demoUnlocked: orgDemoUnlocked }
        : null,
    [orgId, orgName, orgTradeSegment, orgDemoUnlocked]
  );
  // Once the first page is up, the others are fetched quietly: a page opened later works without the internet (DSN-06).
  // Only in the built app: in development every page would be compiled at once.
  useEffect(() => {
    if (!orgId || !import.meta.env.PROD || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const timer = window.setTimeout(() => void loadScreensAhead(), 3_000);
    return () => window.clearTimeout(timer);
  }, [orgId]);
  const enabledModules = workspace?.business.settings.enabledModules ?? EMPTY_ENABLED_MODULES;
  /** The kinds of party this person may add, a customer first. */
  const partySides = useMemo(
    () => (['customer', 'supplier'] as const).filter((side) => mayAddParty(workspace?.authContext, side)),
    [workspace?.authContext]
  );
  const mayJoinParties = decidesPartyTerms(workspace?.authContext);
  const mayAddParties = useMemo(() => ({ customer: partySides.includes('customer'), supplier: partySides.includes('supplier') }), [partySides]);
  /** «مشتریان», «تأمین‌کنندگان» or both: the page is called by what this person has in it. */
  const partiesPageName = useMemo(() => partyListName(sidesToShow(workspace?.parties ?? [], mayAddParties)), [workspace?.parties, mayAddParties]);
  const shellNavLabels = useMemo(() => ({ biz_parties: partiesPageName }), [partiesPageName]);
  const tradeWithoutGoods = workspace?.business.settings.trade?.withoutGoods === true;
  // What the menus are filtered by: the modules, plus a mark when the business keeps no goods.
  const shellFeatures = useMemo(
    () => shellFeaturesFor({ enabledModules, trade: tradeWithoutGoods ? { id: '', withoutGoods: true } : undefined }),
    [enabledModules, tradeWithoutGoods]
  );
  const grantedPermissionList = workspace?.authContext?.permissions ?? EMPTY_PERMISSIONS;
  const grantedPermissions = useMemo(() => new Set<string>(grantedPermissionList), [grantedPermissionList]);

  // The catalogue holds goods and, for a business that sells work, services. The stock screens only
  // ever see the goods; services have their own plain list.
  const servicesOn = enabledModules.includes('services');
  const goodsOn = !tradeWithoutGoods;
  const [catalogueTab, setCatalogueTab] = useState<'goods' | 'services'>('goods');
  const [serviceAddRequest, setServiceAddRequest] = useState(0);
  const workspaceProducts = workspace?.products;
  const serviceItems = useMemo(
    () => (workspaceProducts ?? []).filter((item) => item.kind === 'service'),
    [workspaceProducts]
  );
  const goodsWorkspace = useMemo(
    () =>
      workspace && serviceItems.length > 0
        ? { ...workspace, products: workspace.products.filter((item) => item.kind !== 'service') }
        : workspace,
    [workspace, serviceItems]
  );
  const showServices = servicesOn && (!goodsOn || catalogueTab === 'services');
  const canEditCatalogue =
    grantedPermissions.has('inventory.movement.create') || grantedPermissions.has('procurement.purchase_order.create');

  // Lazy overlays: mounted on first open only. These keep internal state between
  // openings (chat history, staged import batch, selected document) and/or play a
  // GlassSheet exit animation, so they stay mounted once opened.
  const inlineAiMounted = useMountAfterFirstOpen(inlineAiOpen);
  const importWizardMounted = useMountAfterFirstOpen(importWizardOpen);
  // The server takes a list only from the owner, the system manager and the accountant; nobody else is shown the way in.
  const canImportLists = currentUser?.role === 'owner' || currentUser?.role === 'accountant';
  const openGoodsImport = () => {
    setProductModalState({ open: false, product: null });
    setImportWizardKind('products');
    setImportWizardOpen(true);
  };
  const historicalDocumentMounted = useMountAfterFirstOpen(historicalDocumentOpen);
  const workbookIntelligenceMounted = useMountAfterFirstOpen(workbookIntelligenceOpen);
  const dailyClosingMounted = useMountAfterFirstOpen(dailyClosingOpen);

  // External Read-Only Accountant Share Link view
  if (shareToken) {
    return (
      <I18nContext.Provider value={i18n}>
        <Suspense fallback={<ViewFallbackSkeleton />}>
          <SharedAccountantView
            shareToken={shareToken}
            onExitToApp={() => {
              window.history.replaceState({}, '', window.location.pathname);
              setShareToken(null);
            }}
          />
        </Suspense>
      </I18nContext.Provider>
    );
  }

  if (!authGate && setupBusinessId && token && workspace?.business.id === setupBusinessId) {
    const leaveSetup = () => setSetupBusinessId(null);
    return (
      <I18nContext.Provider value={i18n}>
        <SetupWizard
          token={token}
          businessName={workspace.business.name}
          existingWarehouses={workspace.warehouses ?? []}
          onSkip={leaveSetup}
          onDone={async () => {
            await fetchWorkspace(token).catch(() => undefined);
            leaveSetup();
            showToast(i18n.t('ساختار کسب‌وکار ثبت شد ✓', 'Business structure saved ✓'));
          }}
        />
      </I18nContext.Provider>
    );
  }

  if (authGate) {
    return (
      <I18nContext.Provider value={i18n}>
        <AuthGate
          key={authGate.selectedId ?? ''}
          businesses={authGate.businesses}
          hasBusinesses={authGate.hasBusinesses}
          registrationOpen={authGate.registrationOpen}
          selectedId={authGate.selectedId}
          onBack={
            workspace && token
              ? {
                  label: `${i18n.t('بازگشت به', 'Back to')} ${workspace.business.name}`,
                  run: () => setAuthGate(null),
                }
              : undefined
          }
          onSignedIn={async (nextToken, nextUser, info) => {
            applySession(nextToken, nextUser);
            if (info?.registered) setSetupBusinessId(nextUser.businessId);
            // From here on the session belongs to this business, so another one's data must not stay on screen.
            setWorkspace((current) => (current?.business.id === nextUser.businessId ? current : null));
            try {
              await fetchWorkspace(nextToken);
            } catch (err) {
              const cached = loadWorkspaceCache<WorkspaceSnapshot>({
                businessId: nextUser.businessId,
                userId: nextUser.id,
              });
              if (!cached) throw err;
              setWorkspace(cached);
              showFailure(err, 'خطا در اتصال');
            }
            setAuthGate(null);
            if (info?.notice) showToast(info.notice);
          }}
        />
      </I18nContext.Provider>
    );
  }

  // Session could not be established (and no cache belongs to a live session):
  // show the error with a retry instead of an endless loading skeleton.
  if (!loading && loginError && (!workspace || !currentUser || !token)) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)]">
        <div role="alert" className="soft-card w-full max-w-md p-6 space-y-4 text-center">
          <AlertTriangle className="w-8 h-8 mx-auto text-[var(--status-danger)]" />
          <h1 className="text-lg font-bold">{i18n.t('ورود به کسب‌وکار انجام نشد', 'Could not open the business')}</h1>
          <p className="text-sm text-[var(--text-secondary)]">{loginError}</p>
          <button
            type="button"
            onClick={() => void openAuthGate(currentUser?.businessId)}
            className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer"
          >
            {i18n.t('تلاش دوباره', 'Try again')}
          </button>
        </div>
      </div>
    );
  }

  if (loading || !workspace || !currentUser || !token) {
    return (
      <div className="min-h-screen p-6 max-w-6xl mx-auto space-y-4">
        <div className="h-12 w-64 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const pendingReviewsCount = workQueueCounts.pendingReviews;
  const dueSoonChecksCount = workQueueCounts.dueSoonChecks;

  const isLtr = i18n.dir === 'ltr';

  // A role this app has no desk for (a level from the organisation chart, one a newer server added)
  // is shown as the most limited role, so no screen is ever left with nothing to draw.
  const effectiveRoleId: RoleId = toKnownRoleId(
    activeRoleView ?? workspace.activeUserPolicy?.role ?? userRoleToRoleId(currentUser.role)
  );
  // Same team-shape lens as the menu: one person has nobody to hand work to. Display only.
  const isSolo = resolveTeamShape(workspace.users.length) === 'solo';
  const businessPages = businessPagesFor(effectiveRoleId, workspace.authContext, shellFeatures);
  // The server decides; this keeps people from filling in a form that it will refuse.
  const holdsAny = (permissions: readonly GranularPermission[]) =>
    !workspace.authContext || permissions.some((p) => workspace.authContext!.permissions.includes(p));
  const formFor = (type: InvoiceType) => (holdsAny(invoicePreparePermissions(type)) ? () => setQuickModal(type) : undefined);
  const mayRecordExpense = holdsAny(['finance.expense.manage']);
  const hrOrAssetsEnabled =
    enabledModules.includes('hr_payroll') ||
    enabledModules.includes('fixed_assets') ||
    effectiveRoleId === 'hr' ||
    menuOffersItem('biz_hr_assets', effectiveRoleId, workspace.authContext, shellFeatures);

  const activePolicyForShift =
    workspace.activeUserPolicy ?? workspace.userPolicies?.find((p) => p.role === effectiveRoleId);
  const isInShift = activePolicyForShift ? isWithinShiftWindow(activePolicyForShift.shift) : true;
  const shiftLabelFa = activePolicyForShift
    ? shiftWordsFa(activePolicyForShift.shift, isInShift)
    : '';

  const approvalBadgeCount =
    workQueueCounts.draftInvoices +
    pendingReviewsCount +
    workQueueCounts.openApprovalHandoffs +
    workQueueCounts.bouncedChecks;

  const activePillar: OsPillarId =
    section === 'home'
      ? 'home'
      : section === 'assistant'
        ? 'ai_workforce'
        : section === 'analytics'
          ? 'intelligence'
          : section === 'settings'
            ? 'system_admin'
            : section === 'finance'
              ? 'business_space'
              : workflowTab === 'inbox' || workflowTab === 'my_desk' || workflowTab === 'approvals' || workflowTab === 'pods' || workflowTab === 'ocr'
                ? 'work_center'
                : 'business_space';

  const activeSubTarget =
    activePillar === 'work_center'
      ? workflowTab
      : activePillar === 'business_space'
        ? section === 'finance'
          ? financeSubTab
          : workflowTab
        : activePillar === 'system_admin'
          ? commandTab
          : activePillar === 'intelligence'
            ? analyticsSubTab
            : undefined;

  const handleSelectPillar = (pillar: OsPillarId, subTarget?: string) => {
    // Going somewhere by name opens that screen itself, also in Simple mode.
    closeSimpleHub();
    if (pillar === 'home') {
      navigateTo('home');
    } else if (pillar === 'work_center') {
      const target =
        subTarget === 'inbox' || subTarget === 'my_desk' || subTarget === 'pods' || subTarget === 'ocr' || subTarget === 'approvals'
          ? subTarget
          : workflowTab === 'inbox' || workflowTab === 'my_desk' || workflowTab === 'pods' || workflowTab === 'ocr' || workflowTab === 'approvals'
            ? workflowTab
            : 'inbox';
      navigateTo('business', target === 'ocr' ? 'review' : target);
    } else if (pillar === 'business_space') {
      const here = section === 'finance' ? financeSubTab : section === 'business' ? workflowTab : undefined;
      const target = subTarget ?? businessPages.offered.find((page) => page === here) ?? businessPages.start;
      if (
        target === 'checks' ||
        target === 'receivables' ||
        target === 'accountant' ||
        target === 'hr_assets'
      ) {
        navigateTo('finance', target);
      } else if (
        target === 'sales' ||
        target === 'purchases' ||
        target === 'inventory' ||
        target === 'parties'
      ) {
        navigateTo('business', target);
      } else {
        navigateTo('business', 'sales');
      }
    } else if (pillar === 'intelligence') {
      navigateTo('analytics', subTarget ?? analyticsSubTab);
    } else if (pillar === 'ai_workforce') {
      navigateTo('assistant');
    } else {
      const target =
        subTarget === 'policies' || subTarget === 'enterprise' || subTarget === 'modules' || subTarget === 'settings'
          ? subTarget
          : commandTab === 'policies' || commandTab === 'enterprise' || commandTab === 'modules' || commandTab === 'settings'
            ? commandTab
            : 'settings';
      navigateTo('settings', target);
    }
  };

  const handleCreateAction = (kind: 'sale' | 'purchase' | 'check' | 'settlement' | 'expense' | 'party' | 'product') => {
    if (kind === 'party') {
      // A seller is asking for a customer and a buyer for a supplier; whoever may add neither is told so at once.
      if (partySides.length === 0) showToast(i18n.t('افزودن مشتری یا تأمین‌کننده در دسترس شما نیست.', 'Adding customers or suppliers is not available to you.'));
      else setPartyModalState({ open: true, party: null, kind: partySides[0] });
    } else if (kind === 'product') {
      // Where the list on screen is services (or the business keeps no goods), a new item is a service.
      const onServices = section === 'business' && workflowTab === 'inventory' && catalogueTab === 'services';
      if (servicesOn && (!goodsOn || onServices)) {
        setCatalogueTab('services');
        navigateTo('business', 'inventory');
        setServiceAddRequest((count) => count + 1);
      } else {
        setProductModalState({ open: true, product: null });
      }
    } else {
      if (kind === 'check') setCheckPrefill(null);
      if (kind === 'settlement') setInitialModalPartyId(undefined);
      setQuickModal(kind);
    }
  };

  const handleSelectSimpleTab = (tab: SimpleTabId, place: { pillar: OsPillarId; subTarget?: string }) => {
    handleSelectPillar(place.pillar, place.subTarget);
    openSimpleTab(tab);
  };

  const handleSimpleRun = (run: SimpleRun) => {
    if (run.type === 'create') handleCreateAction(run.kind);
    else if (run.type === 'scan') fileInputRef.current?.click();
    else handleSelectPillar(run.pillar, run.pillar === 'work_center' && run.subTarget === 'review' ? 'ocr' : run.subTarget);
  };

  const handleToggleEnabledModule = async (mod: EnabledModule) => {
    const next = enabledModules.includes(mod)
      ? enabledModules.filter((m) => m !== mod)
      : [...enabledModules, mod];
    await apiMutate('/api/settings', 'POST', { enabledModules: next }, 'تغییر پروفایل افزونه‌ها');
    showToast(
      next.includes(mod)
        ? 'افزونه فعال شد ✓'
        : 'افزونه غیرفعال شد و هسته سبک‌تر گردید'
    );
  };

  const handleSwitchWorkspaceRole = async (nextRole: RoleId) => {
    // Security guard: client-side role switching is strictly limited to demo-unlocked sandboxes
    if (!workspace.business.demoUnlocked) {
      showRefusal('تغییر نقش فقط در محیط دمو مجاز است و از سطح دسترسی سرور کنترل می‌شود.');
      return;
    }
    if (toKnownRoleId(nextRole) !== nextRole) return;
    setActiveRoleView(nextRole);
    if (nextRole === 'hr') {
      navigateTo('finance', 'hr_assets');
    } else if (nextRole === 'medical_plugin') {
      navigateTo('business', 'inventory');
    } else {
      const backendRole = roleIdToUserRole(nextRole);
      if (backendRole !== currentUser.role) {
        await enterDemoSession(workspace.business.id, backendRole);
      }
      navigateTo('home');
    }
    showToast(`میز کار فعال: ${ROLE_WORKSPACES[nextRole].titleFa}`);
  };

  const handleDynamicCommandSubmit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const expanded = trimmed
      .replace(/شیفت صبح/g, 'شیفت 8 تا 14')
      .replace(/شیفت عصر/g, 'شیفت 14 تا 20')
      .replace(/شیفت کامل/g, 'شیفت 8 تا 17');
    const policyMatch = parseNaturalPolicyCommand(
      expanded,
      workspace.userPolicies ?? [],
      workspace.warehouses
    );
    // Only who may approve an access rule can have one prepared; for anyone else it is a question like any other.
    if (policyMatch && grantedPermissions.has(ACCESS_PERMISSION)) {
      setPendingPolicyPrompt(trimmed);
      setCommandInput('');
      setCapsuleEvent({
        id: `policy_${Date.now()}`,
        kind: 'system',
        priority: 'normal',
        permission: ACCESS_PERMISSION,
        own: true,
        privacy: 'summary',
        audience: ownAudience(),
        title: i18n.t('پیش‌نویس سیاست دسترسی آماده است', 'Access policy draft ready'),
        draft: {
          ref: 'policy-draft',
          docKind: 'policy',
          fields: [
            { label: i18n.t('دستور', 'Command'), value: trimmed },
            { label: i18n.t('وضعیت', 'Status'), value: i18n.t('نیازمند تأیید انسانی', 'Human approval required') },
          ],
        },
        actions: [
          { id: 'open_policy', label: i18n.t('بررسی و تأیید سیاست', 'Review policy'), intent: 'primary' },
          { id: 'dismiss', label: i18n.t('بستن', 'Dismiss'), intent: 'secondary' },
        ],
      });
      return;
    }
    setCapsuleEvent(null);
    setCommandInput('');
    setPendingInlineQuestion({
      id: `dock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      text: trimmed,
    });
    setInlineAiOpen(true);
  };

  // Shared handoff transition for My Desk, Approvals and Work Pods (only the
  // human-readable reasons and toast differ per surface).
  const transitionHandoff = async (
    itemId: string,
    nextStage: string,
    reasons: { reject: string; return: string },
    toastMessage: string
  ) => {
    const op = handoffOperationForStage(nextStage);
    await apiMutate(
      `/api/work-center/handoffs/${itemId}/${op}`,
      'POST',
      handoffPayloadForOperation(op, reasons),
      'اجرای دستور تحویل کار'
    );
    showToast(toastMessage);
  };

  /** No message service is connected, so the words are kept and copied, and the person sends them. */
  const saveReminder = async (
    partyId: string,
    channel: 'sms' | 'bale' | 'eitaa',
    tone: 'ملایم' | 'رسمی' | 'قاطع',
    body: string
  ) => {
    await apiMutate('/api/messages', 'POST', { partyId, channel, tone, body }, 'ثبت متن یادآوری');
    const copied = await (navigator.clipboard?.writeText(body).then(() => true, () => false) ?? false);
    showToast(
      copied
        ? i18n.t('متن یادآوری ثبت و کپی شد؛ حالا خودتان آن را بفرستید', 'Reminder saved and copied; now send it yourself')
        : i18n.t('متن یادآوری ثبت شد؛ هنوز برای کسی فرستاده نشده است', 'Reminder saved on the file; it has not been sent')
    );
  };

  // Shared by Business > Parties and Finance > Receivables (identical props).
  const renderPartiesView = () => (
    <PartiesView
      parties={workspace.parties}
      partyBalances={workspace.partyBalances}
      invoices={workspace.invoices}
      checks={workspace.checks}
      journalEntries={workspace.journalEntries}
      messages={workspace.messages}
      paymentPromises={workspace.paymentPromises}
      products={workspace.products}
      productSuppliers={workspace.productSuppliers}
      partyActivities={workspace.partyActivities}
      authContext={workspace.authContext}
      initialSelectedPartyId={selectedPartyIdForParties}
      onClearInitialParty={() => setSelectedPartyIdForParties(null)}
      searchQuery={deferredSearchQuery}
      onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
      mayAdd={mayAddParties}
      onOpenNewParty={(kind, name) => setPartyModalState({ open: true, party: null, kind, name })}
      onEditParty={(party) => setPartyModalState({ open: true, party })}
      onOpenInvoice={(invoice) => setDetailItem({ kind: 'invoice', invoice })}
      onOpenProductDetail={(productId) => {
        setSelectedProductIdForCatalog(productId);
        navigateTo('business', 'inventory');
      }}
      onOpenSettlement={(pid) => {
        setInitialModalPartyId(pid);
        setQuickModal('settlement');
      }}
      onSendMessage={saveReminder}
      // Joining two into one is the owner's and the accountant's on the server; nobody else is offered it.
      onPreviewMerge={mayJoinParties ? (a, b) => fetchApiJson<PartyMergePreview>({ url: `/api/parties/merge-preview?${new URLSearchParams({ a, b })}`, token }) : undefined}
      onMergeDuplicate={mayJoinParties ? async (primaryId, duplicateId) => {
        await apiMutate('/api/parties/merge', 'POST', { primaryPartyId: primaryId, duplicatePartyId: duplicateId }, 'ادغام طرف‌حساب تکراری');
        showToast(i18n.t('پرونده‌های تکراری ادغام شدند ✓', 'Duplicate party merged ✓'));
      } : undefined}
      onCreatePromise={async (payload) => {
        await apiMutate('/api/checks/promises', 'POST', payload, 'ثبت قول پرداخت');
        showToast(i18n.t('قول پرداخت ثبت شد ✓', 'Payment promise recorded ✓'));
      }}
      onUpdatePromiseStatus={async (id, status) => {
        await apiMutate(`/api/checks/promises/${id}/status`, 'POST', { status }, 'تغییر وضعیت قول پرداخت');
        showToast(i18n.t('وضعیت قول پرداخت به‌روز شد ✓', 'Promise updated ✓'));
      }}
      onLogActivity={async (partyId, payload) => {
        await apiMutate(`/api/parties/${partyId}/activities`, 'POST', payload, 'ثبت یادداشت تماس');
        showToast(i18n.t('یادداشت ثبت شد ✓', 'Note saved ✓'));
      }}
    />
  );


  const submitQuickInvoice = (payload: Record<string, unknown>, info?: { grandTotalRial: number; requestSeed?: string }) =>
  // Posting from this form counts toward the same pause as confirming drafts. The form waits for the
  // answer: `false` means the person went back to look again and nothing was saved.
  new Promise<void | false>((resolve, reject) => {
    const save = async () => {
      try {
        const res = await postWithCreditQuestion(
          (extra) => {
            const body = { ...payload, ...extra };
            // An invoice kept on this device is the same request whenever it is sent again with the same contents.
            return apiMutate('/api/invoices', 'POST', body, 'ثبت فاکتور', undefined, info?.requestSeed ? keyOfRequest(info.requestSeed, body) : undefined);
          },
          askOverCredit
        );
        if (res === false) {
          resolve(false);
          return;
        }
        // Queued offline: the queue has already said so. Otherwise say what really happened.
        if (res) {
          showSavedInvoice(i18n.t('فاکتور ثبت قطعی شد ✓', 'Invoice posted ✓'), res.invoice ?? {});
          askPricesAfter(res.invoice);
        }
        resolve();
      } catch (err) {
        reject(err);
      }
    };
    const posts = payload.confirmNow === true && isHighValueDocument(info?.grandTotalRial ?? 0);
    void runWithFatigueGuard(posts, save, () => resolve(false));
  });

  const priceOffersShown = priceSheet
    ? priceOffers((workspace.priceReviews ?? []).filter((review) => !priceSheet.invoiceId || review.invoiceId === priceSheet.invoiceId), workspace.products)
    : [];

  return (
    <I18nContext.Provider value={i18n}>
      <SaleCreditContext.Provider value={saleCreditSource}>
      <MotionConfig reducedMotion="user">
        <TalkContext.Provider value={talkSession}>
        <WorkspaceProvider
          activeUser={activeUserValue!}
          activeRoleId={effectiveRoleId}
          canSwitchDemoRole={Boolean(workspace.business.demoUnlocked)}
          activeOrganization={activeOrganizationValue!}
          warehouses={workspace.warehouses}
          enabledModules={shellFeatures}
          authContext={workspace.authContext}
          userCount={workspace.users.length}
          businessUiMode={workspace.business.settings.uiMode}
        >
        <ExperienceDataProvider workspace={workspace} roleId={effectiveRoleId}>
        <OsShellLayout
          activePillar={activePillar}
          activeSubTarget={activeSubTarget}
          catalogueShows={showServices ? 'services' : 'goods'}
          navLabelsFa={shellNavLabels}
          onSelectPillar={handleSelectPillar}
          businessName={workspace.business.name}
          businesses={workspace.businesses}
          activeBusinessId={workspace.business.id}
          onSwitchBusiness={(bizId) => void openAuthGate(bizId)}
          userName={currentUser.name}
          activeRoleId={effectiveRoleId}
          onSwitchRole={handleSwitchWorkspaceRole}
          allowRoleSwitch={Boolean(workspace.business.demoUnlocked)}
          shiftLabelFa={shiftLabelFa}
          isInShift={isInShift}
          isOffline={isOffline}
          pendingQueueCount={pendingQueueCount}
          workflowBadgeCount={pendingReviewsCount}
          approvalBadgeCount={approvalBadgeCount}
          financeBadgeCount={dueSoonChecksCount}
          talkBadgeCount={talkNews.unread}
          talkGroupCount={talkNews.groups}
          notificationCount={unreadNotificationCount + syncConflicts.length}
          onOpenNotifications={() => setNotifOpen(true)}
          onCloseNotifications={() => setNotifOpen(false)}
          notifications={workNotifications}
          notificationError={notificationError}
          onMarkNotificationRead={(id) => void markUserNotificationRead(id)}
          attentionQueues={[
            ...(pendingReviewsCount > 0
              ? [{
                  id: 'ocr_queue',
                  label: i18n.t('صف بررسی عکس فاکتور', 'Photo OCR Queue'),
                  detail: `${i18n.formatNum(pendingReviewsCount)} ${i18n.t('مورد منتظر تأیید شماست', 'pending review')}`,
                  onSelect: () => navigateTo('business', 'review'),
                }]
              : []),
            ...(dueSoonChecksCount > 0
              ? [{
                  id: 'checks_due',
                  label: i18n.t('چک‌های صیادی', 'Sayad Checks'),
                  detail: `${i18n.formatNum(dueSoonChecksCount)} ${i18n.t('چک در جریان و خوابانده', 'active checks in flow')}`,
                  onSelect: () => navigateTo('finance', 'checks'),
                }]
              : []),
            ...(syncConflicts.length > 0
              ? [{
                  id: 'sync_conflicts',
                  label: i18n.t('تضاد همگام‌سازی آفلاین', 'Offline Sync Conflicts'),
                  detail: `${i18n.formatNum(syncConflicts.length)} ${i18n.t('مورد نیازمند تصمیم', 'conflicts to resolve')}`,
                  tone: 'danger' as const,
                  onSelect: () => setConflictModalOpen(true),
                }]
              : []),
          ]}
          onOpenAiConversation={() => setInlineAiOpen(true)}
          onCloseAiConversation={() => setInlineAiOpen(false)}
          assistantThread={
            inlineAiMounted ? (
              <Suspense fallback={null}>
                <AiInlineConversationPanel
                  ref={assistantPanelRef}
                  embedded
                  open={inlineAiOpen}
                  queuedQuestion={pendingInlineQuestion}
                  onQuestionConsumed={(id) =>
                    setPendingInlineQuestion((current) => current?.id === id ? null : current)
                  }
                  token={token ?? ''}
                  businessId={`${workspace.business.id}:${currentUser.id}`}
                  aiProviderMode={aiProviderMode}
                  lang={i18n.lang}
                  activeWorkspace={activePillar}
                  activeSubTab={activeSubTarget}
                  onAiStatusChange={setAiStatus}
                  onAssistantBusyChange={(busy, question) => {
                    if (busy) setCommandHeard(question ?? '');
                    setAssistantBusy(busy);
                  }}
                  onSaveDraftFromAgent={handleSaveDraftFromAgent}
                  onNavigate={navigateTo}
                  onNavigateHub={handleSelectPillar}
                  onTriggerScan={() => fileInputRef.current?.click()}
                  onOpenHistoricalDocuments={
                    currentUser?.role === 'owner' || currentUser?.role === 'accountant'
                      ? () => setHistoricalDocumentOpen(true)
                      : undefined
                  }
                  onRefreshWorkspace={async () => {
                    if (token) await fetchWorkspace(token);
                  }}
                  onOpenFullAssistant={() => {
                    setInlineAiOpen(false);
                    navigateTo('assistant');
                  }}
                  onClose={() => setInlineAiOpen(false)}
                />
              </Suspense>
            ) : null
          }
          onCreateAction={handleCreateAction}
          simpleTab={simpleTab}
          simpleHubOpen={simpleHubOpen}
          onSelectSimpleTab={handleSelectSimpleTab}
          onRunQuickAiPrompt={(prompt) => void handleRunCommand(prompt)}
          darkMode={darkMode}
          onToggleDarkMode={toggleDarkMode}
          language={i18n.lang}
          onChangePassword={async (currentPassword, newPassword) => {
            // Sent directly: the offline queue would keep both passwords in browser storage.
            await mutateApiJson({ url: '/api/auth/change-password', method: 'POST', token, body: { currentPassword, newPassword } });
          }}
          onSignOut={async () => {
            sessionRef.current = null;
            await signOut({
              token,
              scope: { businessId: currentUser.businessId, userId: currentUser.id },
              startOver: () => window.location.reload(),
            });
          }}
          onToggleLanguage={() => {
            if (currentUser.role === 'owner' || currentUser.role === 'accountant') {
              void apiMutate('/api/settings', 'POST', { language: i18n.lang === 'fa' ? 'en' : 'fa' }, 'تغییر زبان').catch(
                (err) => showFailure(err, 'خطا در تغییر زبان')
              );
            }
          }}
          commandInput={commandInput}
          onCommandInputChange={setCommandInput}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          onSubmitCommand={handleDynamicCommandSubmit}
          commandBusy={assistantBusy}
          commandHeard={commandHeard}
          onCancelCommand={cancelCommand}
          isRecordingVoice={isRecordingVoice}
          voiceLevels={voiceMeter?.read}
          onToggleVoice={handleVoiceMic}
          onCancelVoice={() => endRecording(false)}
          onTriggerScanCamera={() => fileInputRef.current?.click()}
          onTriggerUploadFile={() => docUploadInputRef.current?.click()}
          canGoBack={navHistory.length > 0 || activePillar !== 'home'}
          onGoBack={goBack}
          authToken={token}
          onOpenSearchResult={(item) => {
            setSearchQuery(item.title.split('·')[0]?.trim() || item.title);
            handleSelectPillar(item.pillar, item.subTarget);
          }}
          liveActivity={toast}
          capsuleEvent={scanReviewed ? null : capsuleEvent}
          grantedPermissions={grantedPermissions}
          onCapsuleAction={(event, actionId) => {
            setCapsuleEvent(null);
            if (actionId === 'open_review') {
              navigateTo('business', 'review');
            } else if (actionId === 'open_policy') {
              setCommandTab('policies');
              setSection('settings');
            } else if (actionId === 'open_approvals') {
              handleSelectPillar('work_center', 'approvals');
            } else if (actionId === 'dismiss') {
              setCapsuleEvent(null);
            } else if (event.kind === 'document' && actionId === 'view') {
              navigateTo('business', 'review');
            }
          }}
          onDismissCapsuleEvent={() => setCapsuleEvent(null)}
          inlineConversationOpen={inlineAiOpen}
          onUndoInvoice={grantedPermissions.has('finance.journal.reverse') ? askReverseInvoice : undefined}
          isLtr={isLtr}
        >
          {/* Shared Hidden Camera File Input for instant OCR capture from any screen */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.heic,.heif"
            capture="environment"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const dataUrl = await prepareUploadDocumentDataUrl(file, { maxDimension: 1600, quality: 0.85 });
                await handlePhotoUploadDirect(dataUrl, file.name.replace(/\.[^.]+$/, ''));
              } catch (err) {
                showFailure(err, 'خطا در خواندن تصویر');
              } finally {
                e.target.value = '';
              }
            }}
          />

          {/* Shared Hidden Document Upload Input (Images & PDF) triggered from Bottom AI Dock */}
          <input
            ref={docUploadInputRef}
            type="file"
            accept="image/*,.heic,.heif,application/pdf"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const dataUrl = await prepareUploadDocumentDataUrl(file, { maxDimension: 1600, quality: 0.85 });
                await handlePhotoUploadDirect(dataUrl, file.name.replace(/\.[^.]+$/, ''));
              } catch (err) {
                showFailure(err, 'خطا در خواندن فایل سند');
              } finally {
                e.target.value = '';
              }
            }}
          />

          <NoWarehouseNotice workspace={workspace} />
          <SimpleExperience tab={simpleTab} hubOpen={simpleHubOpen} onRun={handleSimpleRun}>
          <Suspense fallback={<ViewFallbackSkeleton />}>
            <AnimatePresence mode="wait">
              <motion.div
                key={`${activePillar}-${workflowTab}-${commandTab}-${financeSubTab}`}
                initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, y: -6, transition: { duration: 0.12, ease: 'easeIn' } }
                }
                transition={{ duration: prefersReducedMotion ? 0 : 0.2, ease: 'easeOut' }}
              >
                <ScreenBoundary>
                {/* 1. HUB: HOME (Today Pulse) */}
                {activePillar === 'home' && (
                  <TodayPulseView
                    fullView
                    workspace={workspace}
                    currentUserId={currentUser.id}
                    userName={currentUser.name}
                    activeRoleId={effectiveRoleId}
                    onOpenPillar={(pillar, subTarget) => {
                      if (pillar === 'workflow') {
                        if (subTarget === 'assistant') navigateTo('assistant');
                        else if (subTarget === 'ocr') navigateTo('business', 'review');
                        else if (subTarget === 'pods') navigateTo('business', 'pods');
                        else if (subTarget === 'approvals') navigateTo('business', 'approvals');
                        else navigateTo('business', subTarget ?? 'sales');
                      } else if (pillar === 'finance_people') {
                        navigateTo('finance', subTarget ?? 'checks');
                      } else {
                        if (subTarget === 'policies' || subTarget === 'modules' || subTarget === 'settings') {
                          navigateTo('settings', subTarget);
                        } else {
                          navigateTo('analytics', subTarget ?? 'overview');
                        }
                      }
                    }}
                    onOpenPriceReviews={() => setPriceSheet({})}
                    onOpenStockCounts={() => {
                      setGoodsTabToOpen('stocktake');
                      navigateTo('business', 'inventory');
                    }}
                    onOpenQuickScan={() => fileInputRef.current?.click()}
                    onOpenNewSale={() => setQuickModal('sale')}
                    onOpenAdvisor={() => navigateTo('assistant')}
                    onConfirmDraft={handleConfirmDraft}
                    onDiscardDraft={handleDiscardDraft}
                    onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                    onSelectInvoice={(invoice) => setDetailItem({ kind: 'invoice', invoice })}
                    onCreatePodHandoff={async (podId, payload) => {
                      await apiMutate(`/api/os/pods/${podId}/handoffs`, 'POST', payload, 'واگذاری کار در گروه');
                      showToast(i18n.t('تسک به همکار واگذار شد ✓', 'Task assigned ✓'));
                    }}
                    onOpenOnboardingImport={(mode) => {
                      if (mode === 'photos') fileInputRef.current?.click();
                      else if (mode === 'excel') openGoodsImport();
                      else setQuickModal('sale');
                    }}
                    onQuickAction={(kind) => {
                      if (kind === 'scan') fileInputRef.current?.click();
                      else if (kind === 'task') navigateTo('business', 'pods');
                      else if (kind === 'product') handleCreateAction('product');
                      else setQuickModal(kind);
                    }}
                    onOpenPersonalWorkspace={() => navigateTo('business', 'my_desk')}
                    onOpenDailyClosing={() => setDailyClosingOpen(true)}
                    authToken={token}
                  />
                )}

                {/* 2. HUB: WORK CENTER (My Desk, Unified Approvals, Work Pods, OCR) */}
                {activePillar === 'work_center' && (
                  <div className="space-y-5">
                    <div className="page-tabs flex sm:inline-flex items-center gap-1 p-1.5 rounded-2xl glass-pill overflow-x-auto max-w-full">
                      {[
                        { id: 'inbox' as const, label: isSolo ? i18n.t('کارهای من', 'My work') : i18n.t('صندوق یکپارچه', 'Unified Inbox'), icon: Inbox },
                        { id: 'my_desk' as const, label: i18n.t('میز کار من', 'My Desk'), icon: User },
                        {
                          id: 'approvals' as const,
                          label: `${isSolo ? i18n.t('منتظر تأیید شما', 'Waiting for you') : i18n.t('صف تأییدها', 'Approvals')}${approvalBadgeCount > 0 ? ` (${i18n.formatNum(approvalBadgeCount)})` : ''}`,
                          icon: ShieldCheck,
                        },
                        { id: 'pods' as const, label: i18n.t('گروه‌ها', 'Groups'), icon: Users },
                        {
                          id: 'ocr' as const,
                          label: `${i18n.t('مرکز اسناد و OCR', 'Documents & OCR')}${pendingReviewsCount > 0 ? ` (${i18n.formatNum(pendingReviewsCount)})` : ''}`,
                          icon: Camera,
                        },
                      ].filter((tab) => !isSolo || (tab.id !== 'my_desk' && tab.id !== 'pods')).map((tab) => {
                        const Icon = tab.icon;
                        const active = workflowTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setWorkflowTab(tab.id);
                              setSection('business');
                              if (tab.id === 'ocr') setBusinessSubTab('review');
                            }}
                            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                              active
                                ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {workflowTab === 'inbox' && (
                      <WorkCenterView
                        authToken={token}
                        changeMark={workspace.changeMark}
                        onNavigateToModule={(target) => {
                          if (target === 'hr_assets') navigateTo('finance', 'hr_assets');
                          else if (target === 'ocr') navigateTo('business', 'review');
                          else navigateTo('business', target);
                        }}
                        onRefreshWorkspace={async () => {
                          if (token) await fetchWorkspace(token);
                        }}
                        onToast={(msg) => showToast(msg, { tone: 'success' })}
                      />
                    )}

                    {workflowTab === 'my_desk' && (
                      <MyDeskView
                        workspace={workspace}
                        currentUserId={currentUser.id}
                        currentUserName={currentUser.name}
                        activeRoleId={effectiveRoleId}
                        onOpenDailyClosing={() => setDailyClosingOpen(true)}
                        onTransitionHandoff={(itemId, nextStage) =>
                          transitionHandoff(
                            itemId,
                            nextStage,
                            { reject: 'اعلام مغایرت از میز کار', return: 'برگشت برای بازبینی مجدد' },
                            i18n.t('وضعیت ارجاع به‌روز شد ✓', 'Handoff updated ✓')
                          )
                        }
                        onTransitionTask={async (taskId, nextStatus, reason) => {
                          await apiMutate(
                            `/api/work-center/tasks/${taskId}/status`,
                            'PATCH',
                            { nextStatus, reason },
                            'تغییر وضعیت وظیفه'
                          );
                          showToast(i18n.t('وضعیت وظیفه به‌روز شد ✓', 'Task status updated ✓'));
                        }}
                        onOpenApprovals={() => navigateTo('business', 'approvals')}
                        onOpenPods={() => navigateTo('business', 'pods')}
                        onOpenOcrReview={() => navigateTo('business', 'review')}
                        onOpenQuickScan={() => fileInputRef.current?.click()}
                        onOpenNewSale={() => setQuickModal('sale')}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                        onOpenHome={() => navigateTo('home')}
                        onQuickAction={(kind) => {
                          if (kind === 'scan') fileInputRef.current?.click();
                          else if (kind === 'task') navigateTo('business', 'pods');
                          else if (kind === 'product') handleCreateAction('product');
                          else setQuickModal(kind);
                        }}
                        onNavigatePillar={(pillar, subTarget) => {
                          if (pillar === 'workflow') {
                            navigateTo('business', subTarget === 'ocr' ? 'review' : subTarget);
                          } else if (pillar === 'finance_people') {
                            navigateTo('finance', subTarget);
                          } else {
                            navigateTo(subTarget === 'policies' || subTarget === 'settings' || subTarget === 'modules' ? 'settings' : 'analytics', subTarget);
                          }
                        }}
                      />
                    )}

                    {workflowTab === 'approvals' && (
                      <ApprovalInboxView
                        workspace={workspace}
                        activeRoleId={effectiveRoleId}
                        recentApprovalTimestampsMs={recentRiskyApprovals}
                        onConfirmDraft={handleConfirmDraft}
                        onDiscardDraft={handleDiscardDraft}
                        onTransitionHandoff={(itemId, nextStage) =>
                          transitionHandoff(
                            itemId,
                            nextStage,
                            { reject: 'رد شده در صندوق تأییدها', return: 'برگشت برای اصلاح' },
                            i18n.t('وضعیت ارجاع به‌روز شد ✓', 'Handoff updated ✓')
                          )
                        }
                        onOpenOcrReview={() => navigateTo('business', 'review')}
                        onOpenPods={() => navigateTo('business', 'pods')}
                        onOpenChecks={() => navigateTo('finance', 'checks')}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      />
                    )}

                    {workflowTab === 'pods' && token && currentUser && (
                      <GroupsDesk token={token} myUserId={currentUser.id} stamp={workspace} onSaved={showToast} onChoose={setChosenGroupId} talk={talkMark} onNews={setTalkNews} />
                    )}

                    {workflowTab === 'pods' && (
                      <WorkPodBoardView
                        chosenPodId={chosenGroupId}
                        myUserId={currentUser?.id}
                        workspace={workspace}
                        activeRoleId={effectiveRoleId}
                        onUploadPhoto={handlePhotoUploadDirect}
                        onVerifyOcrFields={async (reviewId, fieldKeys) => {
                          await apiMutate(`/api/os/review-queue/${reviewId}/verify-fields`, 'POST', { fieldKeys }, 'تأیید دستی فیلد OCR');
                          showToast('مقدار استخراج‌شده تأیید شد ✓');
                        }}
                        onHandoffOcrToPod={async (reviewId, podId, targetWarehouseUserId) => {
                          await apiMutate(
                            `/api/os/review-queue/${reviewId}/handoff-to-pod`,
                            'POST',
                            { podId, targetWarehouseUserId },
                            'ارجاع فاکتور اسکن‌شده به گروه'
                          );
                          showToast('فاکتور اسکن‌شده به‌عنوان پیش‌نویس تحویل انبار شد ✓');
                        }}
                        onCreateHandoff={async (podId, payload) => {
                          await apiMutate(`/api/os/pods/${podId}/handoffs`, 'POST', payload, 'ثبت ارجاع در گروه');
                          showToast('ارجاع تازه در گروه ثبت شد ✓');
                        }}
                        onTransitionHandoff={(itemId, nextStage) =>
                          transitionHandoff(
                            itemId,
                            nextStage,
                            { reject: 'اعلام مغایرت در برد همکاری', return: 'برگشت برای بررسی مجدد' },
                            'وضعیت ارجاع به‌روز شد ✓'
                          )
                        }
                        onAddPodNote={async (podId, noteFa) => {
                          await apiMutate(`/api/os/pods/${podId}/notes`, 'POST', { noteFa }, 'یادداشت گروه');
                          showToast('یادداشت در گروه ثبت شد ✓');
                        }}
                        onOpenDetailedOcr={() => {
                          setWorkflowTab('ocr');
                          setBusinessSubTab('review');
                          setSection('business');
                        }}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      />
                    )}

                    {workflowTab === 'ocr' && (
                      <PhotoReviewView
                        items={workspace.reviewQueue}
                        parties={workspace.parties}
                        products={workspace.products}
                        workPods={workspace.workPods}
                        users={workspace.users}
                        onUploadPhoto={handlePhotoUploadDirect}
                        onVerifyFields={async (id, fieldKeys) => {
                          await apiMutate(`/api/os/review-queue/${id}/verify-fields`, 'POST', { fieldKeys }, 'تأیید دستی فیلد OCR');
                        }}
                        onHandoffToPod={async (reviewId, podId, targetWarehouseUserId) => {
                          await apiMutate(
                            `/api/os/review-queue/${reviewId}/handoff-to-pod`,
                            'POST',
                            { podId, targetWarehouseUserId },
                            'ارجاع فاکتور اسکن‌شده به گروه'
                          );
                          showToast(i18n.t('فاکتور اسکن‌شده به گروه ارجاع شد ✓', 'Scanned invoice handed off to the group ✓'));
                        }}
                        onResolveItem={async (id, decision, edited) => {
                          const runResolve = async () => {
                            const res = await apiMutate(
                              `/api/review-queue/${id}/resolve`,
                              'POST',
                              { decision, ...edited },
                              'پیش‌نویس از تصویر'
                            );
                            const number = (res?.invoice as { number?: string } | undefined)?.number ?? '';
                            showToast(
                              decision === 'approve'
                                ? i18n.t(`پیش‌نویس ${number} ساخته شد و منتظر تأیید است.`, `Draft ${number} was made and waits for approval.`)
                                : i18n.t('این تصویر کنار گذاشته شد.', 'The picture was set aside.'),
                              { tone: 'success' }
                            );
                          };
                          if (decision === 'approve') {
                            await runWithFatigueGuard(true, runResolve);
                          } else {
                            await runResolve();
                          }
                        }}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      />
                    )}
                  </div>
                )}

                {/* 3. HUB: BUSINESS SPACE (Sales, Purchases, Inventory, Parties, Checks, Receivables, Ledger, HR & Assets) */}
                {activePillar === 'business_space' && (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="page-tabs flex sm:inline-flex items-center gap-1 p-1.5 rounded-2xl glass-pill overflow-x-auto max-w-full">
                        {[
                          { id: 'sales', label: i18n.t('فروش', 'Sales'), icon: FileText, targetSection: 'business' as const },
                          { id: 'purchases', label: i18n.t('خرید', 'Purchases'), icon: ShoppingBag, targetSection: 'business' as const },
                          { id: 'inventory', label: i18n.t('کالا و انبار', 'Goods & stock'), icon: Package, targetSection: 'business' as const },
                          { id: 'parties', label: i18n.t(partiesPageName, 'Customers & suppliers'), icon: Briefcase, targetSection: 'business' as const },
                          { id: 'checks', label: i18n.t('چک‌ها', 'Checks'), icon: CreditCard, targetSection: 'finance' as const },
                          { id: 'receivables', label: i18n.t('دریافتنی و تسویه', 'Receivables'), icon: Users, targetSection: 'finance' as const },
                          { id: 'accountant', label: i18n.t('دفتر کل', 'Ledger'), icon: BookOpen, targetSection: 'finance' as const },
                          { id: 'hr_assets', label: i18n.t('پرسنل و دارایی‌ها', 'HR & Assets'), icon: Building2, targetSection: 'finance' as const },
                        ].filter((tab) => businessPages.offered.some((page) => page === tab.id)).map((tab) => {
                          const Icon = tab.icon;
                          const active =
                            tab.targetSection === 'business'
                              ? section === 'business' && workflowTab === tab.id
                              : section === 'finance' && financeSubTab === tab.id;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => {
                                if (tab.targetSection === 'business') {
                                  navigateTo('business', tab.id);
                                } else {
                                  navigateTo('finance', tab.id);
                                }
                              }}
                              className={`min-h-11 sm:min-h-[38px] px-3.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                                active
                                  ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5 shrink-0" />
                              <span>{tab.label}</span>
                            </button>
                          );
                        })}
                      </div>

                    </div>

                    {section === 'business' && (workflowTab === 'sales' || workflowTab === 'purchases') && (
                      <div className="space-y-4">
                        <InvoicesListView
                          details={
                            <OperationsStockAndMatchPanel
                              mode={workflowTab}
                              workspace={workspace}
                              onOpenApprovals={() => navigateTo('business', 'approvals')}
                              onOpenInventory={() => navigateTo('business', 'inventory')}
                            />
                          }
                          detailsHint={
                            workflowTab === 'sales'
                              ? i18n.t('آمادگی فروش بر اساس موجودی', 'Sales readiness by stock')
                              : i18n.t('زنجیرهٔ خرید و هشدارهای تطبیق سه‌جانبه', 'Purchase chain and three-way match warnings')
                          }
                          mode={workflowTab}
                          workspace={workspace}
                          searchQuery={deferredSearchQuery}
                          onCreateInvoice={formFor(workflowTab === 'sales' ? 'sale' : 'purchase')}
                          onCreateReturn={formFor(workflowTab === 'sales' ? 'sale_return' : 'purchase_return')}
                          onCreateExpense={mayRecordExpense ? () => setQuickModal('expense') : undefined}
                          onConfirmDraft={handleConfirmDraft}
                          onSendAgain={handleSendAgain}
                          onConvertToInvoice={handleConvertToInvoice}
                          onReverseExpense={async (id, reason) => {
                            await apiMutate(`/api/expenses/${id}/reverse`, 'POST', { reason }, 'برگرداندن هزینه');
                            showToast(i18n.t('هزینه برگردانده شد ✓', 'Expense reversed ✓'));
                          }}
                          onSelectInvoice={(invoice) => setDetailItem({ kind: 'invoice', invoice })}
                          onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                        />
                      </div>
                    )}

                    {section === 'business' && workflowTab === 'inventory' && (
                      <div className="space-y-4">
                        {servicesOn && goodsOn && (
                          <div
                            role="tablist"
                            aria-label={i18n.t('کاتالوگ', 'Catalogue')}
                            className="inline-flex rounded-full bg-[var(--bg-surface-muted)] p-1 text-sm"
                          >
                            {([['goods', i18n.t('کالاها', 'Goods')], ['services', i18n.t('خدمات', 'Services')]] as const).map(([id, label]) => (
                              <button
                                key={id}
                                type="button"
                                role="tab"
                                aria-selected={catalogueTab === id}
                                onClick={() => setCatalogueTab(id)}
                                className={`min-h-[44px] md:min-h-[34px] px-4 rounded-full cursor-pointer transition-colors ${
                                  catalogueTab === id
                                    ? 'bg-[var(--bg-surface-solid)] text-[var(--text-primary)] font-semibold shadow-sm'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        )}
                        {showServices ? (
                          <ServicesView
                            services={serviceItems}
                            canEdit={canEditCatalogue}
                            searchQuery={deferredSearchQuery}
                            addRequest={serviceAddRequest}
                            onAddRequestHandled={() => setServiceAddRequest(0)}
                            onCreate={async (payload) => {
                              await apiMutate('/api/products', 'POST', payload, 'تعریف خدمت جدید');
                              showToast(i18n.t('خدمت اضافه شد ✓', 'Service added ✓'));
                            }}
                            onUpdate={async (item, payload) => {
                              await apiMutate(`/api/products/${item.id}`, 'PUT', payload, 'ویرایش خدمت', item.version);
                              showToast(i18n.t('خدمت به‌روز شد ✓', 'Service updated ✓'));
                            }}
                          />
                        ) : (
                          <>
                        <WarehouseAndMedicalView
                        details={
                          <OperationsStockAndMatchPanel
                            mode="inventory"
                            workspace={goodsWorkspace ?? workspace}
                            onOpenApprovals={() => navigateTo('business', 'approvals')}
                          />
                        }
                        workspace={goodsWorkspace ?? workspace}
                        token={token}
                        activeRoleId={effectiveRoleId}
                        searchQuery={deferredSearchQuery}
                        initialSelectedProductId={selectedProductIdForCatalog}
                        onClearInitialProduct={() => setSelectedProductIdForCatalog(null)}
                        initialTab={goodsTabToOpen}
                        onClearInitialTab={() => setGoodsTabToOpen(null)}
                        onOrderRestock={() => setQuickModal('purchase')}
                        onAddProduct={() => setProductModalState({ open: true, product: null })}
                        onImportProducts={canImportLists ? openGoodsImport : undefined}
                        onEditProduct={(product) => setProductModalState({ open: true, product })}
                        onSaveSupplierLink={async (productId, payload) => {
                          await apiMutate(`/api/products/${productId}/suppliers`, 'POST', payload, 'ثبت تأمین‌کننده کالا');
                          showToast(i18n.t('تأمین‌کننده برای این کالا ثبت شد ✓', 'Supplier saved for this product ✓'));
                        }}
                        onDeleteSupplierLink={async (productId, linkId) => {
                          await apiMutate(`/api/products/${productId}/suppliers/${linkId}`, 'DELETE', undefined, 'حذف اتصال تأمین‌کننده');
                          showToast(i18n.t('ارتباط تأمین‌کننده حذف شد.', 'Supplier link removed.'));
                        }}
                        onOpenSupplierDossier={(supplierId) => {
                          setSelectedPartyIdForParties(supplierId);
                          navigateTo('business', 'parties');
                        }}
                        onReviewPrices={() => setPriceSheet({})}
                        onAdjustStock={async (productId, mode, qty, reason) => {
                          await apiMutate(
                            `/api/products/${productId}/adjust`,
                            'POST',
                            { mode, qty, reason },
                            'اصلاح موجودی انبار'
                          );
                          showToast(i18n.t('موجودی انبار به‌روز شد ✓', 'Stock updated ✓'));
                        }}
                        onGenerateLowStockDraft={async () => {
                          const result = (await apiMutate('/api/enterprise/procurement/reorder-drafts', 'POST', {}, 'ساخت پیش‌نویس سفارش خرید')) as unknown as ReorderDraftsAnswer;
                          showToast(reorderDraftsMessage(result));
                          if (result.drafts.length > 0) navigateTo('business', 'purchases');
                        }}
                        onRefreshWorkspace={async () => {
                          await fetchWorkspace(token);
                        }}
                      />
                          </>
                        )}
                      </div>
                    )}

                    {section === 'business' && workflowTab === 'parties' && (
                      renderPartiesView()
                    )}

                    {section === 'finance' && (
                      <>

                    {financeSubTab === 'checks' && (
                      <ChecksView
                        checks={workspace.checks}
                        parties={workspace.parties}
                        searchQuery={deferredSearchQuery}
                        onSelectCheck={(check) => setDetailItem({ kind: 'check', check })}
                        onChangeStatus={async (checkId, nextStatus, endorsedToPartyId) => {
                          const existing = workspace.checks.find((c) => c.id === checkId);
                          await apiMutate(
                            `/api/checks/${checkId}/status`,
                            'POST',
                            { nextStatus, endorsedToPartyId },
                            'تغییر وضعیت چک',
                            existing?.version
                          );
                          setDetailItem(null);
                          showToast(i18n.t('وضعیت چک و سند حسابداری آن به‌روز شد ✓', 'Check status & journal updated ✓'));
                        }}
                        onSendReminder={saveReminder}
                        onOpenNewCheck={() => {
                          setCheckPrefill(null);
                          setQuickModal('check');
                        }}
                        onScanCheckPhoto={handleScanCheckPhoto}
                      />
                    )}

                    {financeSubTab === 'receivables' && grantedPermissions.has('finance.settlement.read') && (
                      <RecordedSettlements
                        token={token}
                        changed={workspace.journalEntries}
                        onReverse={async (paymentId, reason) => {
                          await apiMutate(`/api/enterprise/settlements/${paymentId}/reverse`, 'POST', { reason }, 'برگرداندن دریافت یا پرداخت');
                          showToast(i18n.t('دریافت یا پرداخت برگردانده شد ✓', 'Receipt or payment reversed ✓'));
                        }}
                      />
                    )}

                    {financeSubTab === 'receivables' && (
                      renderPartiesView()
                    )}

                    {financeSubTab === 'accountant' && (
                      <AccountantView
                        workspace={workspace}
                        token={token}
                        onUpdatePeriodLock={async (lockedUntilIso) => {
                          await apiMutate('/api/settings', 'POST', { lockedUntilIso }, 'تغییر قفل دوره مالی');
                          showToast(lockedUntilIso ? 'دوره مالی قفل شد ✓' : 'قفل دوره باز شد ✓');
                        }}
                        onCreateManualJournal={async (payload) => {
                          await apiMutate('/api/journal/manual', 'POST', payload, 'ثبت سند دستی حسابداری');
                          showToast(i18n.t('سند دستی تراز با موفقیت ثبت شد ✓', 'Balanced manual journal posted ✓'));
                        }}
                        onReverseEntry={async (entryId, reason) => {
                          await apiMutate(`/api/journal/${entryId}/reverse`, 'POST', { reason }, 'برگرداندن سند');
                          showToast(i18n.t('سند برگردانده شد ✓', 'Entry reversed ✓'));
                        }}
                      />
                    )}

                    {financeSubTab === 'hr_assets' && hrOrAssetsEnabled && (
                      <HrAndAssetsView
                        workspace={workspace}
                        token={token}
                        onRefreshWorkspace={async () => {
                          await fetchWorkspace(token);
                        }}
                        onToast={(msg) => showToast(msg)}
                        onCreatePayrollRun={async (periodJalali, adjustmentsByEmployee) => {
                          await apiMutate(
                            '/api/hr/payroll-runs',
                            'POST',
                            { periodJalali, adjustmentsByEmployee },
                            'ایجاد لیست حقوق'
                          );
                          showToast(i18n.t('لیست حقوق ماه محاسبه و ذخیره شد ✓', 'Payroll run created ✓'));
                        }}
                        onTransitionPayrollRun={async (runId, nextStatus, expectedStatus) => {
                          await apiMutate(`/api/hr/payroll-runs/${runId}/transition`, 'POST', { nextStatus, expectedStatus }, 'تغییر وضعیت لیست حقوق');
                          showToast(
                            nextStatus === 'posted'
                              ? i18n.t('پرداخت گروهی و سند حسابداری حقوق ثبت شد ✓', 'Payroll posted to ledger ✓')
                              : i18n.t('وضعیت لیست حقوق به‌روز شد ✓', 'Payroll status updated ✓')
                          );
                        }}
                        onReversePayrollRun={
                          grantedPermissions.has('finance.payroll.approve')
                            ? async (runId, expectedStatus, reason) => {
                                await apiMutate(`/api/hr/payroll-runs/${runId}/reverse`, 'POST', { expectedStatus, reason }, 'برگرداندن لیست حقوق');
                                showToast(i18n.t('لیست حقوق برگردانده شد ✓', 'Payroll list reversed ✓'));
                              }
                            : undefined
                        }
                      />
                    )}
                      </>
                    )}
                  </div>
                )}

                {/* 4. HUB: INTELLIGENCE (Analytics, Time-Machine Replay, Anomaly Radar, VAT Dry-Run) */}
                {activePillar === 'intelligence' && (
                  <div className="space-y-5">
                    <AnalyticsCenterView
                      detailSections={[
                        {
                          id: 'replay',
                          label: 'بازپخش زمانی',
                          content: () => <GovernanceIntelligencePanel mode="intelligence" part="replay" workspace={workspace} />,
                        },
                        {
                          id: 'radar',
                          label: 'رادار انحراف',
                          content: () => <GovernanceIntelligencePanel mode="intelligence" part="radar" workspace={workspace} />,
                        },
                        {
                          id: 'tax',
                          label: 'برآورد مالیات',
                          content: () => <GovernanceIntelligencePanel mode="intelligence" part="tax" workspace={workspace} />,
                        },
                      ]}
                      workspace={workspace}
                      token={token}
                      activeSubTab={analyticsSubTab}
                      onChangeSubTab={setAnalyticsSubTab}
                      onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      onRefreshWorkspace={async () => {
                        await fetchWorkspace(token);
                      }}
                      fullBackup={currentUser.role === 'owner'}
                      onDownloadBackup={() => {
                        // Only the owner may take everything; the accountant gets what their screens show.
                        (currentUser.role === 'owner'
                          ? downloadBackup(token)
                          : downloadFile('/api/backup/export', token, 'beris-data.json')
                        ).catch((err) => showFailure(err, 'فایل ساخته نشد.'));
                      }}
                    />
                  </div>
                )}

                {/* 5. HUB: AI WORKFORCE (Authority Telemetry, Trust-Ledger Handshake & Assistant Workspace) */}
                {activePillar === 'ai_workforce' && (
                  <div className="space-y-5">
                    <AssistantWorkspaceView
                      details={
                        <Suspense fallback={null}>
                          <GovernanceIntelligencePanel mode="ai_workforce" workspace={workspace} />
                        </Suspense>
                      }
                      workspace={workspace}
                      currentRole={currentUser.role}
                      token={token}
                      aiProviderMode={aiProviderMode}
                      aiStatus={aiStatus}
                      activeWorkspace={activePillar}
                      activeSubTab={activeSubTarget}
                    onRefreshWorkspace={async () => {
                      await fetchWorkspace(token);
                    }}
                    onNavigate={navigateTo}
                    onAiStatusChange={setAiStatus}
                    onSaveDraftFromAgent={handleSaveDraftFromAgent}
                  />
                  </div>
                )}

                {/* 6. HUB: SYSTEM ADMIN (Access Policies, Modules & Extensions, Settings) */}
                {activePillar === 'system_admin' && (
                  <div className="space-y-5">
                    <div className="page-tabs flex sm:inline-flex items-center gap-1 p-1.5 rounded-2xl glass-pill overflow-x-auto max-w-full">
                      {[
                        { id: 'policies' as const, label: i18n.t('سیاست‌های دسترسی', 'Access Policies'), icon: User },
                        { id: 'enterprise' as const, label: i18n.t('تدارکات و کنترل سازمانی', 'Enterprise & Procurement'), icon: Scale },
                        { id: 'modules' as const, label: i18n.t('ماژول‌ها و افزونه‌ها', 'Modules & Extensions'), icon: Cpu },
                        { id: 'settings' as const, label: i18n.t('تنظیمات', 'Settings'), icon: Settings },
                      ].map((tab) => {
                        const Icon = tab.icon;
                        const active = commandTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setCommandTab(tab.id);
                              setSection('settings');
                            }}
                            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                              active
                                ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {commandTab === 'policies' && (
                      <PolicyManagerView
                        policies={workspace.userPolicies ?? []}
                        warehouses={workspace.warehouses}
                        initialPrompt={pendingPolicyPrompt}
                        onClearInitialPrompt={() => setPendingPolicyPrompt('')}
                        onSavePolicy={async (userId, patch) => {
                          await apiMutate(`/api/os/policies/${userId}`, 'PUT', patch, 'ذخیره سیاست دسترسی');
                          showToast('سیاست دسترسی و شیفت کاربر ذخیره شد ✓');
                        }}
                        signInUrl={`${window.location.origin}/?business=${workspace.business.id}`}
                        // Not apiMutate: its offline queue would keep the password in browser storage.
                        onCreateUser={async (body) => {
                          await mutateApiJson({ url: '/api/os/users', method: 'POST', token, body });
                          await fetchWorkspace(token);
                          showToast('همکار جدید اضافه شد ✓');
                        }}
                        onResetPassword={async (userId, password) => {
                          await mutateApiJson({ url: `/api/os/users/${userId}/reset-password`, method: 'POST', token, body: { password } });
                          showToast('رمز موقت تازه ثبت شد ✓');
                        }}
                      />
                    )}

                    {commandTab === 'enterprise' && (
                      <EnterpriseOpsView
                        key={enterpriseTab}
                        initialTab={enterpriseTab}
                        // Orders, receipts, dispatch and warehouse returns are for goods; services go straight on an invoice.
                        workspace={goodsWorkspace ?? workspace}
                        authToken={token}
                        isOffline={isOffline}
                        pendingQueueCount={pendingQueueCount}
                        onQueueOfflineMutation={(mutation) => {
                          const nextQueue = enqueueOfflineMutation(mutation, offlineScope);
                          setPendingQueueCount(nextQueue.length);
                          const message = i18n.t(
                            'رسید کالا به صف امن آفلاین اضافه شد؛ تا همگام‌سازی، موجودی تغییر نمی‌کند.',
                            'Goods receipt saved to the secure offline queue; stock will not change until sync.'
                          );
                          showToast(message);
                          return nextQueue.length;
                        }}
                        onRefreshWorkspace={async () => {
                          if (token) await fetchWorkspace(token);
                        }}
                        onToast={showToast}
                      />
                    )}

                    {commandTab === 'modules' && (
                      <CommandModulesBrowser
                        enabledModules={enabledModules}
                        onToggleModule={handleToggleEnabledModule}
                        onNavigateModule={(target) => {
                          if (target.pillar === 'today') {
                            navigateTo('home');
                          } else if (target.pillar === 'workflow') {
                            if (target.tab === 'assistant') navigateTo('assistant');
                            else navigateTo('business', target.tab === 'ocr' ? 'review' : target.tab);
                          } else if (target.pillar === 'finance_people') {
                            navigateTo('finance', target.tab);
                          } else {
                            if (target.tab === 'analytics') {
                              navigateTo('analytics', target.analyticsSub ?? 'overview');
                            } else {
                              navigateTo('settings', target.tab);
                            }
                          }
                        }}
                      />
                    )}

                    {commandTab === 'settings' && (
                      <SettingsView
                        workspace={workspace}
                        currentRole={currentUser.role}
                        aiProviderMode={aiProviderMode}
                        authToken={token}
                        darkMode={darkMode}
                        simulateOffline={simulateOffline}
                        onToggleDarkMode={toggleDarkMode}
                        onChangeAiProvider={setAiProviderMode}
                        onToggleSimulateOffline={() => setSimulateOffline((s) => !s)}
                        onUpdateSettings={async (patch) => {
                          await apiMutate('/api/settings', 'POST', patch, 'به‌روزرسانی تنظیمات');
                          showToast(i18n.t('تنظیمات ذخیره شد ✓', 'Settings saved ✓'));
                        }}
                        onSwitchRoleDemo={async (role) => {
                          await enterDemoSession(workspace.business.id, role);
                          showToast(`نقش کاربری به ${roleLabelFa(role)} تغییر یافت`);
                        }}
                        onClaimOwnerPassword={async (newPassword) => {
                          // The offline queue would keep the password in browser storage.
                          if (isOffline) throw new Error('برای تنظیم رمز باید آنلاین باشید.');
                          await apiMutate('/api/auth/set-owner-password', 'POST', { newPassword }, 'تنظیم رمز');
                        }}
                        onCreateBusiness={async (payload) => {
                          try {
                            const res = await fetch('/api/auth/register-business', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                              body: JSON.stringify(payload),
                            });
                            const d = await safeReadJson<{ token: string; user: UserAccount }>(res, 'خطا در ایجاد کسب‌وکار');
                            applySession(d.token, d.user);
                            await fetchWorkspace(d.token);
                            navigateTo('home');
                            showToast('کسب‌وکار جدید آماده است ✓');
                          } catch (err) {
                            showFailure(err, 'خطا در ایجاد کسب‌وکار');
                          }
                        }}
                        onRestored={async (business) => {
                          applySession(business.token, business.user);
                          await fetchWorkspace(business.token);
                          navigateTo('home');
                          showToast(restoredNotice(business));
                        }}
                        onImportCsvRows={async (kind, rows) => {
                          if (isOffline) {
                            throw new Error('برای ورود گروهی داده باید اتصال آنلاین فعال باشد تا پیش‌نمایش و ثبت قطعی هر دو انجام شوند.');
                          }
                          const staged = await apiMutate(
                            '/api/onboarding/import/prepare',
                            'POST',
                            { kind, rows, sourceName: 'onboarding-import-ui', sourceFormat: 'normalized-json' },
                            'آماده‌سازی ورود گروهی فایل'
                          ) as { batchId?: string; totalRows?: number; readyRows?: number; duplicateRows?: number; invalidRows?: number } | null;
                          if (!staged?.batchId) {
                            throw new Error('مرحله آماده‌سازی ورود داده انجام نشد؛ اتصال آنلاین و مجوز حساب را بررسی کنید.');
                          }
                          const committed = await apiMutate(
                            `/api/onboarding/import/${encodeURIComponent(staged.batchId)}/commit`,
                            'POST',
                            {},
                            'ثبت قطعی بسته ورود داده'
                          ) as { importedCount?: number; duplicatesSkipped?: number; invalidSkipped?: number; reviewRequiredCount?: number } | null;
                          if (!committed) {
                            throw new Error('بسته در مرحله آماده‌سازی ذخیره شد، اما ثبت قطعی انجام نشد. همان بسته را از تاریخچه ورود داده ادامه دهید.');
                          }
                          const count = Number(committed.importedCount ?? 0);
                          const review = Number(committed.reviewRequiredCount ?? 0);
                          showToast(
                            `${count.toLocaleString('fa-IR')} ردیف ثبت شد؛ ${Number(committed.duplicatesSkipped ?? 0).toLocaleString('fa-IR')} تکراری رد شد${review > 0 ? `؛ ${review.toLocaleString('fa-IR')} کالا نیازمند بررسی موجودی/بهای اولیه است` : ''} ✓`
                          );
                        }}
                        onOpenImportWizard={openGoodsImport}
                        onSaveUserPolicy={async (userId, patch) => {
                          await apiMutate(`/api/os/policies/${userId}`, 'PUT', patch, 'ذخیره سیاست دسترسی');
                          showToast(i18n.t('سیاست دسترسی و شیفت کاربر ذخیره شد ✓', 'User policy saved ✓'));
                        }}
                        onOpenPolicies={() => {
                          setCommandTab('policies');
                          setSection('settings');
                        }}
                        onOpenExtensions={() => {
                          setCommandTab('modules');
                          setSection('settings');
                        }}
                      />
                    )}
                  </div>
                )}
                </ScreenBoundary>
              </motion.div>
            </AnimatePresence>
          </Suspense>
          </SimpleExperience>
        </OsShellLayout>
        </ExperienceDataProvider>

                {/* ONE-TAP VERTICAL SOURCE-TRACE TIMELINE SHEET */}
        <SourceTraceTimelineSheet
          trace={detailItem?.kind === 'trace' ? detailItem.trace : null}
          onClose={() => setDetailItem(null)}
        />

        {/* DETAIL PANEL (Checks & Invoices only; traces use SourceTraceTimelineSheet) */}
        <DetailPanel
          heldDrafts={workspace.heldDrafts}
          item={detailItem?.kind === 'trace' ? null : detailItem}
          parties={workspace.parties}
          checks={workspace.checks}
          onClose={() => setDetailItem(null)}
          onChangeCheckStatus={async (checkId, nextStatus, endorsedToPartyId, bounce) => {
            const existing = workspace.checks.find((c) => c.id === checkId);
            await apiMutate(
              `/api/checks/${checkId}/status`,
              'POST',
              { nextStatus, endorsedToPartyId, ...bounce },
              'تغییر وضعیت چک',
              existing?.version
            );
            setDetailItem(null);
            showToast('وضعیت چک به‌روز شد ✓');
          }}
          onStepBackCheck={
            grantedPermissions.has('finance.check.manage')
              ? async (check, reason) => {
                  await apiMutate(`/api/checks/${check.id}/step-back`, 'POST', { expectedStatus: check.status, reason }, 'اصلاح آخرین گام چک');
                  setDetailItem(null);
                  showToast(check.status === 'in_flow' ? 'ثبت چک باطل شد ✓' : 'آخرین گام چک برگردانده شد ✓');
                }
              : undefined
          }
          onSendReminder={saveReminder}
          onConfirmDraft={handleConfirmDraft}
          onSendAgain={handleSendAgain}
          onDiscardDraft={async (invoiceId) => {
            await handleDiscardDraft(invoiceId);
            setDetailItem(null);
          }}
          onReverseInvoice={grantedPermissions.has('finance.journal.reverse') ? handleReverseInvoice : undefined}
          products={workspace.products}
          users={workspace.users}
        />

          {/* Sync Conflict Resolution Modal */}
          {conflictModalOpen && syncConflicts.length > 0 && (
            <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
              <div className="soft-card w-full max-w-lg p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[var(--status-danger)] font-bold text-sm">
                    <AlertTriangle className="w-5 h-5" />
                    <span>{i18n.t('تضاد همگام‌سازی آفلاین (Sync Conflict)', 'Offline Sync Conflict Detected')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConflictModalOpen(false)}
                    className="text-xs text-[var(--text-secondary)] cursor-pointer"
                  >
                    {i18n.t('بستن', 'Close')}
                  </button>
                </div>
                <div className="space-y-3 max-h-80 overflow-y-auto">
                  {syncConflicts.map((c) => (
                    <div
                      key={c.mutation.id}
                      className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2 text-xs"
                    >
                      <div className="font-bold">{c.mutation.description}</div>
                      <div className="text-[var(--status-danger)]">{c.errorMessage}</div>
                      {c.kind !== 'failed' && (
                        <div className="text-[var(--text-secondary)]">
                          {i18n.t('نسخه جدید سرور:', 'Latest server version:')} v{c.serverVersion ?? '?'}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiMutate(
                                c.mutation.url,
                                c.mutation.method,
                                c.mutation.body,
                                c.mutation.description,
                                c.serverVersion
                              );
                              const next = dismissSyncConflict(c.mutation.id, offlineScope);
                              setSyncConflicts(next);
                              showToast(i18n.t('تغییر با نسخه جدید ادغام شد ✓', 'Merged with latest server state ✓'));
                            } catch (err) {
                              showFailure(err, 'خطا');
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-[var(--brand-primary)] text-white font-medium cursor-pointer"
                        >
                          {c.kind === 'failed'
                            ? i18n.t('ارسال دوباره', 'Retry')
                            : i18n.t('اعمال روی آخرین نسخه سرور', 'Apply on Latest Server Version')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = dismissSyncConflict(c.mutation.id, offlineScope);
                            setSyncConflicts(next);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer"
                        >
                          {i18n.t('صرف‌نظر (حفظ نسخه سرور)', 'Discard Local Change')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* AI Command Draft Bottom Sheet */}
          <CommandDraftSheet
            open={draftSheetOpen}
            draft={draftPreview}
            clarifyingQuestion={clarifyingQ}
            queryMessage={queryMsg}
            onClose={() => setDraftSheetOpen(false)}
            onInspectTrace={(trace: SourceTrace) => setDetailItem({ kind: 'trace', trace })}
            onConfirm={async (draft, asDraftOnly) => {
              const total = draft.computed.grandTotalRial;
              const save = async () => {
                if (draftSavingRef.current) return;
                draftSavingRef.current = true;
                try {
                  const res = await postWithCreditQuestion((extra) => apiMutate(
                    '/api/invoices',
                    'POST',
                    {
                      type: draft.type,
                      partyId: draft.partyId,
                      issueDateIso: draft.issueDateIso,
                      dueDateIso: draft.dueDateIso,
                      lines: draft.computed.lines.map((l) => ({
                        productId: l.productId,
                        description: l.description,
                        qty: l.qty,
                        unit: l.unit,
                        unitPriceRial: l.unitPriceRial,
                      })),
                      paidCashRial: draft.paymentMode === 'cash' ? total : 0,
                      paidBankRial: draft.paymentMode === 'bank' ? total : 0,
                      confirmNow: !asDraftOnly,
                      ...extra,
                    },
                    'ثبت پیش‌نویس دستیار'
                  ), askOverCredit);
                  if (res === false) return;
                  setDraftSheetOpen(false);
                  if (asDraftOnly) showToast('به‌عنوان پیش‌نویس ذخیره شد ✓');
                  else showSavedInvoice('فاکتور با موفقیت ثبت قطعی شد ✓', res?.invoice ?? {});
                } catch (err) {
                  showFailure(err, 'سند ثبت نشد. دوباره تلاش کنید.');
                } finally {
                  draftSavingRef.current = false;
                }
              };
              // Posting from here counts toward the same pause as confirming a draft from its list.
              await runWithFatigueGuard(!asDraftOnly && isHighValueDocument(total), save);
            }}
          />

          {/* Moment 7: Daily Closing Brief Sheet */}
          <Suspense fallback={null}>
            {dailyClosingMounted && (
            <DailyClosingSheet
              open={dailyClosingOpen}
              onClose={() => setDailyClosingOpen(false)}
              authToken={token}
              onNavigate={(pillar, subTarget) => {
                if (pillar === 'workflow') navigateTo('business', subTarget ?? 'sales');
                else if (pillar === 'finance_people') navigateTo('finance', subTarget ?? 'checks');
                else navigateTo('settings', subTarget ?? 'settings');
              }}
              onRefreshWorkspace={async () => {
                if (token) await fetchWorkspace(token);
              }}
              onToast={(msg) => showToast(msg)}
            />
            )}
          </Suspense>

          {/* Quick Action Modals */}
          {/* A sale, a purchase and their returns are written on one screen; the other quick forms are still the old window. */}
          {invoiceKind && (
            <InvoiceEditor
              key={invoiceKind}
              type={invoiceKind}
              parties={workspace.parties}
              products={workspace.products}
              warehouseStock={workspace.warehouseStock}
              stockClaims={workspace.stockClaims}
              invoices={workspace.invoices}
              partyBalances={workspace.partyBalances}
              businessName={workspace.business.name}
              initialPartyId={initialModalPartyId}
              onClose={(kept) => {
                setQuickModal(null);
                setInitialModalPartyId(undefined);
                // Short enough for the bar of the island: it is said and goes, and asks for no answer.
                if (kept) showToast(i18n.t('فاکتور نیمه‌کاره نگه داشته شد ✓', 'Unfinished invoice kept ✓'));
              }}
              onSubmitInvoice={submitQuickInvoice}
              onCreateParty={async (party) => {
                // Offline it waits in the queue and has no id yet; the invoice says so.
                const made = await apiMutate('/api/parties', 'POST', party, party.type === 'supplier' ? 'ثبت تأمین‌کننده' : 'ثبت مشتری');
                return typeof made?.id === 'string' ? made.id : null;
              }}
              onCreateProduct={async (goods) => {
                // The same road as a product made on its own page: a code is given, and no stock or cost is invented.
                const made = await apiMutate('/api/products', 'POST', goods, 'تعریف کالای جدید');
                return typeof made?.id === 'string' ? made.id : null;
              }}
            />
          )}
          <QuickActionModal
            modalType={otherQuickModal}
            parties={workspace.parties}
            products={workspace.products}
            initialPartyId={initialModalPartyId}
            prefillCheck={checkPrefill}
            prefillExpense={expensePrefill}
            onClose={() => {
              setQuickModal(null);
              setCheckPrefill(null);
              setExpensePrefill(null);
              setInitialModalPartyId(undefined);
            }}
            onRestartOnboarding={() => {
              navigateTo('home');
              openGoodsImport();
            }}
            onSubmitCheck={async (payload) => {
              await apiMutate('/api/checks', 'POST', payload, 'ثبت چک');
              showToast('چک صیادی ثبت شد ✓');
            }}
            onSubmitExpense={async (payload) => {
              await apiMutate('/api/expenses', 'POST', payload, 'ثبت هزینه');
              showToast('هزینه ثبت شد ✓');
            }}
            onSubmitParty={async (payload) => {
              await apiMutate('/api/parties', 'POST', payload, 'ثبت طرف‌حساب');
              showToast('طرف‌حساب جدید اضافه شد ✓');
            }}
            onSubmitSettlement={async (payload) => {
              await apiMutate('/api/settlements', 'POST', payload, 'ثبت دریافت یا پرداخت وجه');
              showToast('سند تسویه حساب با موفقیت ثبت شد ✓');
            }}
            onSubmitProduct={async (payload) => {
              await apiMutate('/api/products', 'POST', payload, 'تعریف کالای جدید');
              showToast('کالای جدید به انبار اضافه شد ✓');
            }}
          />

          {/* Approval Fatigue Guardrail Confirmation Modal */}
          {fatigueConfirm && (
            <QuestionDialog
              title="هشدار تأیید سریع — توقف کوتاه برای کنترل"
              backLabel="انصراف و بررسی دوباره"
              proceedLabel="بررسی کردم، تأیید و ثبت"
              onBack={() => {
                const cancel = fatigueConfirm.onCancel;
                setFatigueConfirm(null);
                cancel?.();
              }}
              onProceed={() => {
                const fn = fatigueConfirm.onProceed;
                setFatigueConfirm(null);
                void fn();
              }}
            >
              {fatigueConfirm.messageFa}
            </QuestionDialog>
          )}

          {creditQuestion && (
            <QuestionDialog
              title={i18n.t('بالاتر از سقف نسیهٔ مشتری', 'Above the customer’s credit limit')}
              backLabel={i18n.t('انصراف و بررسی دوباره', 'Go back and check')}
              proceedLabel={i18n.t('با همین وضع ثبت شود', 'Post it anyway')}
              onBack={() => creditQuestion.answer(false)}
              onProceed={() => creditQuestion.answer(true)}
            >
              {creditQuestion.messageFa}
            </QuestionDialog>
          )}

          {/* Sale prices after a dearer purchase: an offer by a fixed rule, changed only by the person's own confirmation. */}
          <Suspense fallback={null}>
            {priceSheet && priceOffersShown.length > 0 && (
              <PriceReviewSheet
                key={priceSheet.invoiceId ?? 'all'}
                offers={priceOffersShown}
                afterPurchase={priceSheet.invoiceId !== undefined}
                onClose={() => setPriceSheet(null)}
                onSave={async (changes, kept) => {
                  const res = await apiMutate('/api/products/prices', 'POST', { changes, kept }, 'تغییر قیمت فروش');
                  if (res) {
                    showToast(
                      changes.length > 0
                        ? i18n.t(`قیمت فروش ${toPersianDigits(changes.length)} کالا ثبت شد ✓`, `${changes.length} sale price(s) saved ✓`)
                        : i18n.t('قیمت‌ها همان ماند ✓', 'Prices kept ✓'),
                      { tone: 'success' }
                    );
                  }
                }}
              />
            )}
          </Suspense>

          {/* Full Product Catalog Modal (Create / Edit) */}
          <Suspense fallback={null}>
            {productModalState.open && (
            <ProductFormModal
              open={productModalState.open}
              product={productModalState.product}
              allProducts={workspace.products}
              settings={workspace.business.settings}
              onOpenBulkImport={canImportLists ? openGoodsImport : undefined}
              onClose={() => setProductModalState({ open: false, product: null })}
              onSave={async (payload, existing) => {
                if (existing) {
                  await apiMutate(
                    `/api/products/${existing.id}`,
                    'PUT',
                    payload,
                    'ویرایش اطلاعات کالا',
                    existing.version
                  );
                  showToast(i18n.t('تغییرات کالا ذخیره شد ✓', 'Product saved ✓'));
                } else {
                  await apiMutate('/api/products', 'POST', payload, 'تعریف کالای جدید');
                  showToast(i18n.t('کالا ثبت شد ✓', 'Product added ✓'));
                }
              }}
            />
            )}
          </Suspense>

          {/* Full Customer / Supplier Dossier Modal (Create / Edit) */}
          <Suspense fallback={null}>
            {partyModalState.open && (
            <PartyFormModal
              open={partyModalState.open}
              party={partyModalState.party}
              kind={partyModalState.kind}
              startName={partyModalState.name}
              sides={partySides}
              users={workspace.users}
              parties={workspace.parties}
              medical={enabledModules.includes('medical_supplies')}
              decides={decidesPartyTerms(workspace.authContext)}
              onClose={() => setPartyModalState({ open: false, party: null })}
              onOpenExisting={(partyId) => {
                setPartyModalState({ open: false, party: null });
                setSelectedPartyIdForParties(partyId);
                navigateTo('business', 'parties');
              }}
              onSave={async (payload, existing) => {
                if (existing) {
                  await apiMutate(
                    `/api/parties/${existing.id}`,
                    'PUT',
                    payload,
                    'ویرایش پرونده طرف‌حساب',
                    existing.version
                  );
                  showToast(i18n.t(`«${String(payload.name)}» ذخیره شد ✓`, 'Saved ✓'));
                } else {
                  await apiMutate('/api/parties', 'POST', payload, 'ثبت پرونده طرف‌حساب');
                  showToast(i18n.t(`«${String(payload.name)}» ثبت شد ✓`, 'Added ✓'));
                }
              }}
            />
            )}
          </Suspense>

          {/* Smart CSV / Excel Import Wizard */}
          <Suspense fallback={null}>
            {importWizardMounted && (
            <ImportWizardModal
              open={importWizardOpen}
              defaultKind={importWizardKind}
              existingParties={workspace.parties}
              existingProducts={workspace.products}
              onClose={() => setImportWizardOpen(false)}
              onOpenHistoricalDocument={
                currentUser?.role === 'owner' || currentUser?.role === 'accountant'
                  ? () => {
                      setImportWizardOpen(false);
                      setHistoricalDocumentOpen(true);
                    }
                  : undefined
              }
              onOpenWorkbookIntelligence={
                currentUser?.role === 'owner' || currentUser?.role === 'accountant'
                  ? () => {
                      setImportWizardOpen(false);
                      setWorkbookIntelligenceOpen(true);
                    }
                  : undefined
              }
              onImportRows={async (kind, rows, sourceName, options) => {
                if (isOffline) {
                  throw new Error('برای بررسی و ثبت فهرست باید آنلاین باشید.');
                }
                const staged = await apiMutate(
                  '/api/onboarding/import/prepare',
                  'POST',
                  {
                    kind,
                    rows,
                    sourceName,
                    sourceFormat: sourceName.split('.').pop()?.toLowerCase() || 'csv',
                    // Said by the person on the list itself; the stock is posted only then, and only after they confirm its total.
                    ...(options?.postOpeningStock ? { openingStock: 'post' } : {}),
                  },
                  'آماده‌سازی بسته ورود فایل'
                ) as ImportStageResult | null;
                if (!staged?.batchId) {
                  throw new Error('بسته ورود داده در سرور ساخته نشد.');
                }
                return staged;
              }}
              onCommitImport={async (batchId) => {
                if (isOffline) {
                  throw new Error('برای ثبت قطعی بسته ورود باید آنلاین باشید.');
                }
                const committed = await apiMutate(
                  `/api/onboarding/import/${encodeURIComponent(batchId)}/commit`,
                  'POST',
                  {},
                  'ثبت قطعی بسته ورود فایل'
                ) as ImportCommitResult | null;
                if (!committed) throw new Error('پاسخی برای ثبت قطعی بسته دریافت نشد.');
                const review = committed.reviewRequiredCount ?? 0;
                const left = committed.duplicatesSkipped + committed.invalidSkipped;
                const stocked = committed.openingStock?.products ?? 0;
                showToast([
                  `${i18n.formatNum(committed.importedCount)} ردیف ثبت شد`,
                  stocked ? `موجودی اولیهٔ ${i18n.formatNum(stocked)} کالا وارد انبار شد` : '',
                  left ? `${i18n.formatNum(left)} ردیف تکراری یا نامعتبر کنار ماند` : '',
                  review ? `${i18n.formatNum(review)} کالا را بعداً کامل کنید` : '',
                ].filter(Boolean).join('؛ ') + ' ✓');
                return committed;
              }}
              onListBatches={async () => {
                if (isOffline || !token) throw new Error('برای مشاهده تاریخچه ورود داده باید آنلاین و وارد حساب باشید.');
                const response = await fetch('/api/onboarding/import/batches', {
                  headers: { Authorization: `Bearer ${token}` },
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(data.error || 'دریافت تاریخچه ورود ناموفق بود.');
                return (Array.isArray(data.batches) ? data.batches : []) as ImportBatchHistoryItem[];
              }}
              onGetBatch={async (batchId) => {
                if (isOffline || !token) throw new Error('برای بازیابی بسته ورود باید آنلاین و وارد حساب باشید.');
                const response = await fetch(`/api/onboarding/import/batches/${encodeURIComponent(batchId)}`, {
                  headers: { Authorization: `Bearer ${token}` },
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(data.error || 'بازیابی بسته ورود ناموفق بود.');
                return data as ImportStageResult;
              }}
            />
            )}
          </Suspense>

          <Suspense fallback={null}>
            {historicalDocumentMounted && (
            <HistoricalDocumentIntakeModal
              open={historicalDocumentOpen}
              token={token}
              isOffline={isOffline}
              onClose={() => setHistoricalDocumentOpen(false)}
              onSuccess={async (message, options) => {
                showToast(message);
                // Staging-only steps change no workspace data, so they skip the snapshot refetch.
                if (!options?.skipWorkspaceRefresh) {
                  await fetchWorkspace(token ?? '');
                }
              }}
              onError={showRefusal}
              onQueueInvoiceReview={handlePhotoUploadDirect}
            />
            )}
          </Suspense>
          <Suspense fallback={null}>
            {workbookIntelligenceMounted && (
            <WorkbookIntelligenceModal
              open={workbookIntelligenceOpen}
              token={token}
              isOffline={isOffline}
              onClose={() => setWorkbookIntelligenceOpen(false)}
            />
            )}
          </Suspense>

          {/* Live workspace notifications & undo actions flow through the bottom Dynamic Island. */}
        </WorkspaceProvider>
        </TalkContext.Provider>
      </MotionConfig>
      </SaleCreditContext.Provider>
    </I18nContext.Provider>
  );
}

