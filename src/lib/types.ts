export type Role = 'admin' | 'vp' | 'gm' | 'gmops' | 'rm' | 'bm' | 'sales' | 'purchasing' | 'purchasing05' | 'salesadmin' | 'marketing';

export interface SafeUser {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Akun: unit pimpinan / purchasing; kosong = VP Steel / GM TS / Purchasing TS. */
  unitUsaha?: string | null;
  username: string;
  name: string;
  role: Role;
  /** Role tambahan (Kelola Role); null = memakai role bawaan. */
  customRole?: string | null;
  /** Nama role tambahan untuk ditampilkan (diisi bootstrap). */
  customRoleLabel?: string | null;
  se: string | null;
  cabang: string | null;
  reg: number | null;
  /** Email untuk notifikasi (opsional). */
  email?: string | null;
  /** Password baru direset Admin — wajib diganti sebelum memakai aplikasi. */
  mustChangePassword?: boolean;
  /** Waktu tanda tangan disimpan (ISO) — null = belum punya tanda tangan. */
  signatureAt?: string | null;
  /** Akun dijeda Admin (ISO) — null = aktif. Hanya terisi di daftar Kelola User. */
  pausedAt?: string | null;
  pausedReason?: string | null;
  pausedBy?: string | null;
}

export interface Material {
  line: string;
  uraian: string;
  qty: number;
  /** Kg per piece. With hargaKg it derives the unit price. */
  beratPc: number;
  /** Rp per kg. */
  hargaKg: number;
  /** Flat unit price, used when beratPc/hargaKg aren't filled in. */
  harga: number;
}

export interface Prospect {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Kosong = TS (data lama). */
  unitUsaha?: string | null;
  reg: number | null;
  cabang: string | null;
  se: string | null;
  customer: string;
  phone: string | null;
  tglPenawaran: string | null;
  /** Nomor PO/kontrak dari customer — wajib begitu status masuk 4 (PO/Kontrak) atau 5 (DO). */
  noPo: string | null;
  tglPO: string | null;
  tglDelivery: string | null;
  line: string | null;
  uraian: string | null;
  qty: number;
  value: number;
  materials: Material[];
  kondisiStock: string | null;
  keterangan: string | null;
  status: number;
  penawaranTerkirim: boolean;
  /** DO invoiced — splits Omzet (true) from GIT (false). */
  terfaktur: boolean;
  /** Tanggal faktur (YYYY-MM-DD) — omzet dibukukan di bulan ini. */
  tglFaktur?: string | null;
  noFaktur?: string | null;
  /** Tanggal Lose Order (YYYY-MM-DD) — status 6. */
  tglLose?: string | null;
  statusChangedAt: string;
  qcdQuality: string | null;
  qcdCost: string | null;
  qcdDelivery: string | null;
  qcdKompetitor: string | null;
  qcdCatatan: string | null;
  qcdQualityLevel?: string | null;
  qcdCostLevel?: string | null;
  qcdDeliveryLevel?: string | null;
  qcdFaktor?: string | null;
  followUpAt: string | null;
  followUpNote: string | null;
  /** Lead dari Product & Marketing — sumber (lib/leads.ts), pembuat & waktu. */
  leadSource?: string | null;
  leadBy?: string | null;
  leadById?: string | null;
  leadAt?: string | null;
  leadAssignedAt?: string | null;
  leadQuotedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * One contact person at a Customer's company. A company can have several —
 * e.g. a purchasing PIC and a finance PIC with different numbers — unlike
 * the old single pic/phone/email fields on Customer, which this list
 * replaces going forward (see Customer.pics and Customer.pic's comment).
 */
export interface CustomerPic {
  id: string;
  nama: string;
  jabatan: string | null;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
  /** Peran dalam keputusan pembelian (PIC_PERAN): dm | purchasing | user | lainnya. */
  peran?: string | null;
}

export interface Customer {
  id: string;
  name: string;
  cabang: string | null;
  // Legacy single-PIC fields, mirrored from the primary entry of `pics` on
  // every save. Still read as a fallback by getPrimaryPic() for customers
  // saved before multi-PIC existed.
  pic: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  catatan: string | null;
  pics: CustomerPic[] | null;
  /** Profil (diisi Sales) — segmen & sub-segmen: lib/customer-segments.ts; aplikasi: CUSTOMER_APLIKASI. */
  segmen?: string | null;
  subSegmen?: string | null;
  aplikasi?: string[];
  /** Estimasi potensi pembelian per tahun (Rupiah). */
  potensi?: number | null;
  kompetitor?: string | null;
}

export interface RfqItem {
  line: string;
  grade: string;
  material: string;
  dia: number | string;
  thick: number | string;
  width: number | string;
  length: number | string;
  pcs: number | string;
  berat: number | string;
  lokal: string;
  estimasi: string;
  // Purchasing's answer, filled in from the purchasing module. All of it lives
  // inside the `items` JSON column, so adding fields here needs no migration —
  // older rows simply have them undefined and render as '-'.
  hargaPurchasing?: number;
  currency?: string;
  uom?: string;
  deliveryTime?: string;
  /** Country of origin. Briefly relabelled "Keterangan" until `note` existed. */
  coo?: string;
  note?: string;
  /**
   * Per-material "cannot be quoted". Supersedes the document-level
   * Rfq.noQuote / Fupa.noQuote flag, which is still read as a fallback for
   * records marked before this became per-material.
   */
  noQuote?: boolean;
}

export interface Quotation {
  id: string;
  vendorId: string;
  vendorNama?: string;
  rfqId: string | null;
  fupaId: string | null;
  tglDiminta: string | null;
  channel: string | null;
  harga: number;
  leadTime: number;
  catatan: string | null;
  isWinner: boolean;
  requestedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The two document types the purchasing module works on. */
export type PurchDocType = 'RFQ' | 'FUPA';

export interface Fupa {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Kosong = TS (data lama). */
  unitUsaha?: string | null;
  noFupa: string | null;
  tglFupa: string | null;
  sourceRfqId: string | null;
  sourceNoRfq: string | null;
  cabang: string | null;
  reg: number | null;
  customer: string | null;
  requestedBy: string | null;
  prospectId: string | null;
  items: RfqItem[];
  catatan: string | null;
  status: 'Draft' | 'Terkirim' | 'Selesai';
  purchStatus: number;
  purchNotes: string | null;
  purchJawaban: string | null;
  sentToPurchasingAt: string | null;
  openedByPurchasingAt: string | null;
  /** PIC Purchasing yang membuka / menjawab. */
  openedByName?: string | null;
  jawabanByName?: string | null;
  noQuote: boolean;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  jawabanFupaDikirim: boolean;
  jawabanFupaAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Rfq {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Kosong = TS (data lama). */
  unitUsaha?: string | null;
  noRfq: string | null;
  tglRfq: string | null;
  cabang: string | null;
  reg: number | null;
  customer: string | null;
  requestedBy: string | null;
  prospectId: string | null;
  items: RfqItem[];
  catatan: string | null;
  status: 'Draft' | 'Terkirim' | 'Selesai';
  purchStatus: number;
  fupaId: string | null;
  sentToPurchasingAt: string | null;
  openedByPurchasingAt: string | null;
  /** PIC Purchasing yang membuka / menjawab. */
  openedByName?: string | null;
  jawabanByName?: string | null;
  noQuote: boolean;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  jawabanRfqDikirim: boolean;
  jawabanRfqAt: string | null;
  purchNotes: string | null;
  purchJawaban: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Vendor {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Kosong = TS (data lama). */
  unitUsaha?: string | null;
  nama: string;
  pic: string | null;
  wa: string | null;
  email: string | null;
  kategori: string | null;
  alamat: string | null;
  catatan: string | null;
  /** Profil vendor (lib/vendor-profile.ts). Baris lama: kosong / default. */
  tipe?: string | null;
  asal?: string | null;
  negara?: string | null;
  mataUang?: string | null;
  incoterm?: string | null;
  produk?: string[];
  tebalMin?: number | null;
  tebalMax?: number | null;
  moq?: string | null;
  leadTime?: string | null;
  syaratBayar?: string | null;
  pics?: { nama: string; jabatan?: string; wa?: string; email?: string }[];
  statusAvl?: string;
  statusAlasan?: string | null;
  statusOleh?: string | null;
  statusAt?: string | null;
  dokumen?: { id: string; jenis: string; nomor?: string; berlaku?: string; catatan?: string; attachmentId?: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface Attachment {
  id: string;
  rfqId: string | null;
  fupaId: string | null;
  prospectId?: string | null;
  /** Set on the GET with `withProspect`: the file belongs to the source prospect, not this document. */
  fromProspect?: boolean;
  name: string;
  type: string | null;
  size: number;
  key: string;
  uploadedBy: string | null;
  createdAt: string;
}

export interface RosterUser {
  id: string;
  username: string;
  name: string;
  role: Role;
  cabang: string | null;
  se?: string | null;
  /** Akun dijeda Admin — jangan ditawarkan untuk chat / tugas baru. */
  paused?: boolean;
}

export type ItemEntity = 'prospect' | 'rfq' | 'fupa' | 'fupb';

export interface ItemChatMessage {
  id: string;
  entity: ItemEntity;
  entityId: string;
  author: string;
  authorUsername: string;
  role: string | null;
  text: string;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  author: string;
  authorUsername: string;
  role: string | null;
  text: string;
  createdAt: string;
}

export interface ChatConversation {
  id: string;
  type: 'dm' | 'group' | 'broadcast';
  name: string | null;
  members: string[];
  createdBy: string;
  updatedAt: string;
  lastMessage: { text: string; author: string; createdAt: string } | null;
  unread: number;
}

export interface BudgetTarget {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Kosong = TS (data lama). */
  unitUsaha?: string | null;
  cabang: string;
  periode: string;
  amount: number;
  grossMarginTarget: number | null;
  grossMarginResult: number | null;
  /** Diisi otomatis dari target tahunan / 12. */
  fromAnnual?: boolean;
}

export interface SeTarget {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Kosong = TS (data lama). */
  unitUsaha?: string | null;
  se: string;
  cabang: string;
  periode: string;
  amount: number;
  updatedBy: string | null;
  updatedAt?: string;
}

export interface AnnualTarget {
  id: string;
  /** Unit usaha (lib/units.ts): TS | TAS | AA. Kosong = TS (data lama). */
  unitUsaha?: string | null;
  cabang: string;
  year: string;
  amount: number;
}

export type NotificationType =
  | 'rfq_new'
  | 'fupa_new'
  | 'fupa_submitted'
  | 'rfq_answered'
  | 'fupa_answered'
  | 'rfq_done'
  | 'fupa_done'
  | 'rfq_chat'
  | 'fupa_chat'
  | 'fupb_chat'
  | 'rfq_cancelled'
  | 'fupa_cancelled'
  | 'trip_submitted'
  | 'trip_approved'
  | 'trip_rejected'
  | 'trip_scheduled'
  | 'trip_cancelled'
  | 'kam_cross_branch'
  | 'target_allocate'
  | 'target_assigned'
  | 'admin_task'
  | 'prospect_chat'
  | 'followup_due'
  | 'followup_overdue'
  | 'issue_proposed'
  | 'issue_new'
  | 'issue_update'
  | 'issue_escalated'
  | 'issue_approval'
  | 'announcement'
  | 'po_eta'
  | 'po_arrived'
  | 'visit_assigned'
  | 'visit_update'
  | 'visit_plan'
  | 'ops_escalated'
  | 'margin_request'
  | 'margin_decided'
  | 'prospect_duplicate'
  | 'lead_new'
  | 'lead_update'
  | 'lead_overdue'
  | 'kontrak_request'
  | 'kontrak_decided'
  | 'kontrak_reminder'
  | 'handover'
  | 'fupb_new'
  | 'fupb_status'
  | 'faktur_mismatch';

export interface AppNotification {
  id: string;
  userId: string;
  type: NotificationType;
  entity: 'rfq' | 'fupa' | 'visitTrip' | 'prospect' | 'target' | 'activity' | 'issue' | 'announcement' | 'visitTask' | 'visitPlan' | 'kontrak' | 'handover' | 'fupb' | 'salesDashboard';
  entityId: string;
  title: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

export interface SalesActivity {
  id: string;
  tanggal: string;
  se: string;
  cabang: string | null;
  reg: number | null;
  tipe: 'kunjungan' | 'telepon' | 'meeting' | 'dokumen';
  customer: string;
  keterangan: string | null;
  /** PIC customer yang ditemui/dihubungi. Bisa kosong ([]) untuk data sebelum kolom ini ada. */
  pics: ActivityPic[];
  prospectId: string | null;
  /** "selesai" = sudah dilakukan; "rencana" = jadwal follow-up (tidak dihitung KPI). Baris lama tanpa kolom ini = selesai. */
  status?: 'selesai' | 'rencana';
  /** null = isian manual; "followup" = otomatis dari Follow-up WhatsApp; "aktivitas" = rencana dari hasil kontak; "perjalanan" = Perjalanan Dinas; "penawaran" = Surat Penawaran. */
  sumber?: string | null;
  /** sumber "penawaran": nomor surat penawaran. */
  refNo?: string | null;
  kanal?: string | null;
  hasil?: string | null;
  langkah?: string | null;
  lat?: number | null;
  lng?: number | null;
  akurasi?: number | null;
  followUpId?: string | null;
  /** sumber "perjalanan": asal perjalanan dinas & kunjungannya. */
  tripId?: string | null;
  tripVisitId?: string | null;
  /** Personil lain yang ikut ("didampingi …"). */
  pendamping?: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityPic {
  nama: string;
  jabatan: string;
  /** No. HP/WA (format 08…) dan email PIC; dihubungi = PIC yang dikontak. */
  phone?: string;
  email?: string;
  dihubungi?: boolean;
}

export interface ActivityTarget {
  id: string;
  se: string;
  periode: string;
  cabang: string | null;
  reg: number | null;
  targets: Partial<Record<'kunjungan' | 'telepon' | 'meeting' | 'dokumen', number>>;
  updatedBy: string | null;
}

export type TripStatus = 'draft' | 'diajukan' | 'disetujui' | 'ditolak' | 'selesai' | 'batal';
export type TripHasil = '' | 'tercapai' | 'sebagian' | 'tidak' | 'batal';

/** One customer visit inside a VisitTrip. */
export interface TripVisit {
  id: string;
  customer: string;
  /** PIC yang akan/telah ditemui (teks bebas, opsional). */
  pic: string;
  /** Tanggal rencana kunjungan (YYYY-MM-DD, opsional, di dalam rentang perjalanan). */
  tanggal: string;
  /** Tujuan kunjungan -- bagian rencana. */
  tujuan: string;
  /** Apa yang benar-benar terjadi -- ringkasan singkat, diisi setelah perjalanan disetujui. */
  realisasi: string;
  /** Uraian realisasi: cerita rinci suasana & isi kunjungan. Tercetak di lampiran laporan. */
  uraian?: string;
  hasil: TripHasil;
  /** true = kunjungan di luar rencana, ditambahkan saat realisasi. */
  tambahan: boolean;
  /** Personil yang ikut ke customer ini (user id); kosong/undefined = pemilik + semua peserta. */
  personilIds?: string[];
}

export interface TripPhoto {
  id: string;
  tripId: string;
  visitId: string;
  name: string;
  type: string | null;
  size: number;
  uploadedBy: string | null;
  createdAt: string;
}

export interface VisitTrip {
  id: string;
  ownerId: string;
  ownerName: string;
  ownerRole: Role;
  ownerCabang: string | null;
  ownerReg: number | null;
  cabang: string;
  reg: number | null;
  tglBerangkat: string;
  tglPulang: string;
  keperluan: string | null;
  visits: TripVisit[];
  /** Peserta selain pemilik (user id). */
  pesertaIds?: string[];
  status: TripStatus;
  submittedAt: string | null;
  approverName: string | null;
  approvedAt: string | null;
  approvalNote: string | null;
  catatanRealisasi: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SalesPlanItem {
  line: string;
  uraian: string;
  qty: number | string;
  harga: number | string;
  /** Set only when this row was pulled in via "Ambil dari Prospek" — the
   * source Prospect.id, kept so a prospect can be traced across every
   * period it was planned for (see buildProspectStarCounts in reports.ts).
   * Manually-typed rows never have this. */
  sourceProspectId?: string | null;
  /** Minggu ke- (1–5) target PO dalam bulan rencana — Rencana Mingguan. Kosong = belum dijadwalkan. */
  minggu?: number | null;
  catatan?: string | null;
  /** Kapan & oleh siapa baris ini masuk rencana (ISO datetime). */
  addedAt?: string | null;
  addedBy?: string | null;
}

/** Riwayat perubahan Rencana Mingguan (tambah / pindah minggu / hapus). */
export interface SalesPlanChange {
  id: string;
  periode: string;
  se: string;
  cabang: string | null;
  reg: number | null;
  action: 'tambah' | 'pindah' | 'ubah' | 'hapus';
  minggu: number | null;
  fromMinggu: number | null;
  prospectId: string | null;
  customer: string | null;
  items: SalesPlanItem[];
  nilai: number;
  reason: string | null;
  byName: string | null;
  createdAt: string;
}

export interface SalesPlan {
  id: string;
  periode: string;
  se: string;
  cabang: string | null;
  reg: number | null;
  items: SalesPlanItem[];
  value: number;
  requestedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PurchasingContact {
  wa: string;
  email: string;
}

export type Klasifikasi = 'Aktif' | 'Won' | 'Lost' | 'Activity';

export type ActivityAction =
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'create'
  | 'update'
  | 'status_change'
  | 'delete'
  | 'import'
  | 'export'
  | 'restore';

export type ActivityEntity =
  | 'prospect'
  | 'customer'
  | 'rfq'
  | 'user'
  | 'setting'
  | 'database'
  | 'session'
  | 'vendor'
  | 'fupa'
  | 'quotation'
  | 'budget'
  | 'salesPlan'
  | 'salesActivity'
  | 'activityTarget'
  | 'visitTrip'
  | 'chat'
  | 'customerGroup'
  | 'kontrak'
  | 'fupb';

export type ActivityChanges = Record<string, { label: string; from: unknown; to: unknown }>;

export interface ActivityLog {
  id: string;
  createdAt: string;
  userId: string | null;
  username: string;
  actorName: string;
  role: Role | null;
  actorCabang: string | null;
  actorReg: number | null;
  action: ActivityAction;
  entity: ActivityEntity;
  entityId: string | null;
  summary: string;
  changes: ActivityChanges | null;
  ip: string | null;
}

/** Key Account Management -- see lib/kam.ts. */
export type KamTier = 'strategic' | 'key' | 'development' | 'monitor';

export interface KamAction {
  id: string;
  text: string;
  pic: string;
  due: string;
  status: 'belum' | 'berjalan' | 'selesai' | 'batal';
}

export interface KamTierChange {
  at: string;
  from: KamTier | null;
  to: KamTier;
  reason: string;
  by: string;
}

export interface CustomerGroup {
  id: string;
  name: string;
  tier: KamTier;
  skor: number | null;
  pola: 'A' | 'B' | 'C' | null;
  segmen: string | null;
  homeCabang: string | null;
  supportCabang: string[];
  entities: string[];
  sponsor: string | null;
  ketuaId: string | null;
  sekretarisId: string | null;
  anggotaIds: string[];
  l12m: number | null;
  growthYtd: number | null;
  margin: number | null;
  avg3y: number | null;
  lastTrx: string | null;
  target: number | null;
  reviewNext: string | null;
  notes: string | null;
  actions: KamAction[];
  tierHistory: KamTierChange[];
  createdAt: string;
  updatedAt: string;
}

/** Tim KAM nasional (Setting 'kamTeam'). */
export interface KamTeam {
  sponsorId: string | null;
  ketuaId: string | null;
  sekretarisId: string | null;
  anggotaIds: string[];
}
