import { create } from 'zustand';

export type ModalKey =
  | 'prospectForm'
  | 'import'
  | 'delete'
  | 'cancelDoc'
  | 'followUp'
  | 'users'
  | 'userForm'
  | 'customers'
  | 'customerUnify'
  | 'customerForm'
  | 'database'
  | 'dbImportConfirm'
  | 'rfqManage'
  | 'rfq'
  | 'qcd'
  | 'quotation'
  | 'activity'
  | 'vendors'
  | 'vendorForm'
  | 'fupa'
  | 'fupaManage'
  | 'purchasing'
  | 'marketing'
  | 'customerIntel'
  | 'customerProfile'
  | 'keyAccount'
  | 'pipelineIssues'
  | 'adminQueue'
  | 'roles'
  | 'competitorLog'
  | 'forecast'
  | 'qcdRecap'
  | 'deliveryRecap'
  | 'sppForm'
  | 'leadResults'
  | 'campaign'
  | 'productInsight'
  | 'stockUpload'
  | 'marginApprovals'
  | 'salesPlan'
  | 'weeklyPlan'
  | 'kontrak'
  | 'handover'
  | 'fupb'
  | 'notifications'
  | 'followUpBoard'
  | 'gmAnalysis'
  | 'kpi'
  | 'salesActivity'
  | 'activityKpi'
  | 'visitTrip'
  | 'itemFlow'
  | 'account'
  | 'mailCompose'
  | 'visitTasks'
  | 'leadDesk'
  | 'opsRules'
  | 'unitCabang'
  | 'fakturCheck'
  | 'teamPerf'
  | 'userProfile'
  | 'leadForm'
  | null;

export type DeleteMode = 'prospect' | 'user' | 'customer' | 'rfq' | 'vendor' | 'fupa';

export interface CancelDocCtx {
  jenis: 'RFQ' | 'FUPA';
  id: string;
  noDoc: string | null;
  customer: string | null;
  /** true = dokumen sedang dibatalkan, modal menawarkan pengaktifan kembali. */
  cancelled: boolean;
}
/** Kontrak Harga: buka daftar, detail, form (baru / dari prospek / dari customer), atau Cari realisasi. */
/** FUP B: daftar, form baru, atau detail. */
export interface FupbCtx {
  id?: string | null;
  view?: 'list' | 'form' | 'detail';
}
export interface HandoverCtx {
  id?: string | null;
  view?: 'list' | 'form' | 'detail';
  /** Form baru langsung untuk Sales ini (dari Kelola User). */
  fromUserId?: string | null;
}

export interface KontrakCtx {
  id?: string | null;
  view?: 'list' | 'detail' | 'form' | 'cari';
  /** Form baru dari prospek (Jadikan kontrak). */
  prospectId?: string | null;
  /** Form baru dari Kelola Customer. */
  customer?: string | null;
  cabang?: string | null;
  /** Kembali ke modal ini saat ditutup. */
  returnTo?: 'customers' | 'customerProfile' | null;
}
export interface DeleteCtx {
  mode: DeleteMode;
  id: string;
  title: string;
  message: string;
}
export interface FollowUpCtx {
  type: 'prospect' | 'customer';
  id: string;
}
export interface SalesPlanCtx {
  se: string;
  cabang: string;
  periode: string;
}
/** "+ Rencana Penjualan" — prospek tertentu, atau pilih prospek (dari Rencana Mingguan) dengan saringan cabang / SE. */
export interface WeeklyPlanCtx {
  prospectId: string | null;
  periode?: string;
  minggu?: number;
  cabang?: string | null;
  se?: string | null;
}
export interface QcdCtx {
  mode: 'prospectForm' | 'kanban';
  statusVal: number;
  recordId: string | null;
  /** Kanban only: the status has NOT been moved yet -- the QCD modal commits it together with the QCD (and No. PO when needed). */
  commit?: boolean;
  /** Modal to return to after save/cancel (e.g. the KPI QCD dashboard). */
  returnTo?: ModalKey;
}

export interface ItemFlowCtx {
  prospectId: string;
  mode?: 'po' | 'kirim' | 'qcd' | 'koreksi' | null;
  /** mode 'koreksi': catatan pengiriman (event 'kirim') yang langsung dibuka koreksinya. */
  eventId?: string;
  returnTo?: ModalKey;
}

export interface PendingQcd {
  quality: string;
  cost: string;
  delivery: string;
  kompetitor: string;
  catatan: string;
  qualityLevel: string;
  costLevel: string;
  deliveryLevel: string;
  faktor: string;
}
export const EMPTY_QCD: PendingQcd = { quality: '', cost: '', delivery: '', kompetitor: '', catatan: '', qualityLevel: '', costLevel: '', deliveryLevel: '', faktor: '' };
export interface RfqCtx {
  prospectId: string | null;
  rfqId: string | null;
}

export const VIEW_STATE_FIELDS = ['viewMode', 'fReg', 'fCabang', 'fSe', 'fKlas', 'fStatus', 'fPenawaran', 'fBulan', 'fTahun', 'pageSize', 'sortKey', 'sortDir'] as const;
const VIEW_STATE_KEY = 'crm_view_state_v1';

interface UiState {
  // filters / sort / pagination / view mode — persisted to localStorage
  viewMode: 'table' | 'card';
  /** Tampilan desktop baru aktif (DeskShell terpasang) — klik baris prospek membuka panel kanan. */
  deskActive: boolean;
  /** Prospek yang sedang terbuka di panel kanan tampilan baru. */
  deskPanelId: string | null;
  /** Buka palet perintah (Ctrl+K). */
  paletteOpen: boolean;
  /** Kelola Customer dibuka dari pengingat segmen: saring "perlu dilengkapi" (nilai = penanda unik). */
  customersSegFocus: string | null;
  /** Isian awal Tambah Lead (mis. dari "Customer mulai hilang" di Beranda Marketing). */
  leadPrefill: { customer: string; cabang: string; source: string } | null;
  /** Buka Analisa Eksekutif langsung di bagian tertentu (mis. 'peta' = tab Aktivitas › Peta Kunjungan). */
  analysisFocus: 'peta' | null;
  search: string;
  fReg: string;
  fCabang: string;
  fSe: string;
  fKlas: string;
  fStatus: string;
  fPenawaran: string;
  fBulan: string;
  fTahun: string;
  /** '' | 'today' | 'week' -- not persisted: "today" means a different day tomorrow. */
  fDibuat: string;
  sortKey: string;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number | 'all';

  setFilter: (patch: Partial<UiState>) => void;
  resetFilters: () => void;
  hydrateViewState: () => void;
  persistViewState: () => void;

  // modal / context state
  modal: ModalKey;
  editProspectId: string | null;
  /** Form prospek dibuka dari tombol "Buat Penawaran": tahap Penawaran Harga, lalu surat langsung terbuka. */
  prospectFormQuote: boolean;
  deleteCtx: DeleteCtx | null;
  cancelDocCtx: CancelDocCtx | null;
  followUpCtx: FollowUpCtx | null;
  salesPlanCtx: SalesPlanCtx | null;
  kontrakCtx: KontrakCtx | null;
  handoverCtx: HandoverCtx | null;
  fupbCtx: FupbCtx | null;
  weeklyPlanCtx: WeeklyPlanCtx | null;
  /** Opens Aktivitas Harian with these fields filled (e.g. from Marketing > Reaktivasi); returnTo reopens that screen on close. */
  activityPrefill: { customer: string; keterangan?: string; tipe?: string; returnTo?: ModalKey } | null;
  /** Buka Aktivitas Harian langsung di satu aktivitas/rencana (dari notifikasi follow-up). */
  activityFocus: { id: string } | null;
  /** Buka papan Masalah Pipeline / tab Masalah Purchasing langsung di satu masalah. */
  issueFocus: { id: string } | null;
  userEditId: string | null;
  customerEditId: string | null;
  /** Modal tujuan setelah form customer ditutup (default: Kelola Customer). */
  customerFormReturnTo: ModalKey;
  /** Nama customer yang dibuka di Profil Customer, dan layar asalnya. */
  profileCustomer: string | null;
  profileReturnTo: ModalKey;
  /** Profil User: user yang dibuka (null = Profil Saya) dan modal asal. */
  userProfileId: string | null;
  userProfileReturn: ModalKey | null;
  /** Profil yang dibuka sebelumnya (tombol Kembali dari profil bawahan). */
  userProfilePrev: (string | null)[];
  vendorEditId: string | null;
  /** `sourceRfqId` promotes a won RFQ; `prospectId` starts one straight from a
      Kanban card, where there is no RFQ to carry the header over from. */
  fupaCtx: { fupaId: string | null; sourceRfqId: string | null; prospectId?: string | null } | null;
  /** Form SPP FUP A: dokumen yang dibuka dan modal tujuan saat ditutup. */
  sppCtx: { fupaId: string; returnTo?: ModalKey } | null;
  quotationProspectId: string | null;
  rfqCtx: RfqCtx | null;
  /** Ask the purchasing board to open one document's detail. Set from outside
      the board (a notification toast); the board consumes and clears it. */
  purchDetailCtx: { jenis: 'RFQ' | 'FUPA'; id: string } | null;
  /** Set before opening 'visitTrip' to land directly on one trip's detail (e.g. from a notification). */
  visitTripOpenId: string | null;
  qcdCtx: QcdCtx | null;
  /** Status Item & Riwayat of one prospect; `mode` opens a form straight away (after a move into PO / DO). */
  itemFlowCtx: ItemFlowCtx | null;
  /** Purchasing board: buka tab tertentu (cth. 'indent' dari notifikasi target kedatangan). */
  purchTabFocus: string | null;
  /** Tugas Kunjungan: sorot satu tugas / rencana mingguan (dari notifikasi). */
  visitFocus: { kind: 'task' | 'plan'; id: string } | null;
  importTarget: 'prospect' | 'customer' | 'vendor';
  /** Staged QCD answers for a prospect still being created/edited in the form modal — committed together on Save. */
  pendingProspectQCD: PendingQcd;

  openModal: (m: ModalKey) => void;
  closeModal: () => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiState>((set, get) => ({
  viewMode: 'table',
  deskActive: false,
  deskPanelId: null,
  paletteOpen: false,
  customersSegFocus: null,
  leadPrefill: null,
  analysisFocus: null,
  search: '',
  fReg: '',
  fCabang: '',
  fSe: '',
  fKlas: '',
  fStatus: '',
  fPenawaran: '',
  fBulan: '',
  fTahun: '',
  fDibuat: '',
  sortKey: 'tglPenawaran',
  sortDir: 'desc',
  page: 1,
  pageSize: 25,

  setFilter: (patch) => {
    set({ ...patch, page: 'page' in patch ? patch.page : 1 } as Partial<UiState>);
    get().persistViewState();
  },
  resetFilters: () => {
    set({ fReg: '', fCabang: '', fSe: '', fKlas: '', fStatus: '', fPenawaran: '', fBulan: '', fTahun: '', fDibuat: '', search: '', page: 1 });
    get().persistViewState();
  },
  hydrateViewState: () => {
    try {
      const raw = window.localStorage.getItem(VIEW_STATE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const patch: Partial<UiState> = {};
        for (const key of VIEW_STATE_FIELDS) {
          if (parsed[key] !== undefined) (patch as Record<string, unknown>)[key] = parsed[key];
        }
        set(patch);
      }
    } catch {
      /* keep defaults */
    }
  },
  persistViewState: () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const snapshot: Record<string, unknown> = {};
      for (const key of VIEW_STATE_FIELDS) snapshot[key] = (get() as unknown as Record<string, unknown>)[key];
      try {
        window.localStorage.setItem(VIEW_STATE_KEY, JSON.stringify(snapshot));
      } catch {
        /* non-critical */
      }
    }, 400);
  },

  modal: null,
  editProspectId: null,
  prospectFormQuote: false,
  deleteCtx: null,
  cancelDocCtx: null,
  followUpCtx: null,
  salesPlanCtx: null,
  kontrakCtx: null,
  handoverCtx: null,
  fupbCtx: null,
  weeklyPlanCtx: null,
  activityPrefill: null,
  activityFocus: null,
  issueFocus: null,
  userEditId: null,
  customerEditId: null,
  customerFormReturnTo: null,
  profileCustomer: null,
  profileReturnTo: null,
  vendorEditId: null,
  fupaCtx: null,
  sppCtx: null,
  userProfileId: null,
  userProfileReturn: null,
  userProfilePrev: [],
  quotationProspectId: null,
  rfqCtx: null,
  purchDetailCtx: null,
  visitTripOpenId: null,
  qcdCtx: null,
  itemFlowCtx: null,
  purchTabFocus: null,
  visitFocus: null,
  importTarget: 'prospect',
  pendingProspectQCD: { ...EMPTY_QCD },

  openModal: (m) => set({ modal: m }),
  closeModal: () => set({ modal: null }),
}));
