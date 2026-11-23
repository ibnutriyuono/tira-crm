/**
 * Serah terima Sales — tipe & label yang dipakai klien dan server.
 *
 * Yang dipindah (per customer, ke penerima yang dipilih):
 *  - prospek terbuka: Sales Activity s.d. Negosiasi, dan PO / DO yang belum
 *    terkirim penuh (jadwal follow-up ikut, karena tersimpan di prospek);
 *  - baris Rencana Penjualan bulan berjalan & sesudahnya yang berasal dari
 *    prospek tersebut;
 *  - Tugas Kunjungan yang belum dilaporkan untuk customer tersebut;
 * plus tim Key Account (ketua / anggota), tugas kunjungan yang DIBERIKAN user
 * lama (pemberi tugas dialihkan) dan — bila dipilih — target bulan depan s.d.
 * Desember. BM / RM / GM tanpa Kode SE hanya punya peran KAM & tugas yang
 * diberikan. Deal yang sudah selesai / kalah, aktivitas harian dan
 * target bulan berjalan tetap atas nama Sales lama.
 */

export type HandoverReason = 'resign' | 'pindah_cabang' | 'rotasi' | 'cuti';
export const HANDOVER_REASONS: { key: HandoverReason; label: string }[] = [
  { key: 'resign', label: 'Resign' },
  { key: 'pindah_cabang', label: 'Pindah cabang' },
  { key: 'rotasi', label: 'Rotasi / bagi ulang customer' },
  { key: 'cuti', label: 'Cuti panjang' },
];
export const reasonLabel = (r: string) => HANDOVER_REASONS.find((x) => x.key === r)?.label || r;

/** Serah terima bisa dibatalkan sampai sekian hari setelah diproses. */
export const UNDO_DAYS = 7;

export interface HoPerson {
  id: string;
  name: string;
  se: string;
  cabang: string | null;
  role: string;
  paused?: boolean;
}

export interface HoProspect {
  id: string;
  status: number;
  label: string;
  nilai: number;
  tglPenawaran: string | null;
  followUpAt: string | null;
  /** PO / DO yang belum terkirim penuh. */
  openPo: boolean;
}

export interface HoCustomer {
  key: string;
  name: string;
  cabang: string | null;
  /** Nama grup Key Account bila customer ini anggota grup. */
  kam: string | null;
  prospects: HoProspect[];
  nilai: number;
  /** Baris rencana penjualan (bulan berjalan & sesudahnya). */
  plans: number;
  /** Tugas kunjungan yang belum dilaporkan. */
  tasks: number;
}

export interface HoKam {
  id: string;
  name: string;
  peran: 'ketua' | 'anggota';
}

export interface HoPreview {
  from: HoPerson;
  customers: HoCustomer[];
  kam: HoKam[];
  /** Target SE lama bulan depan s.d. Desember. */
  targets: { periode: string; amount: number }[];
  /** Prospek yang tetap atas nama SE lama (selesai / kalah). */
  stays: number;
  /** Tugas kunjungan yang diberikan user lama ke orang lain dan belum dilaporkan. */
  given: number;
  recipients: HoPerson[];
}

export interface HoRecipientSummary {
  userId: string;
  se: string;
  name: string;
  customers: number;
  prospects: number;
  nilai: number;
  plans: number;
  tasks: number;
  kam: number;
  target: number;
  /** Tugas kunjungan yang pemberi tugasnya dialihkan ke penerima ini. */
  given?: number;
}

export interface SalesHandoverRow {
  id: string;
  fromUserId: string;
  fromSe: string;
  fromName: string;
  cabang: string | null;
  reason: string;
  note: string | null;
  effectiveDate: string;
  accountAction: string;
  targetMode: string;
  recipients: HoRecipientSummary[];
  /** Hanya untuk tampilan detail: customer & prospek yang dipindah. */
  moves?: { prospects?: { id: string; customer: string; from: string; to: string; label?: string; nilai?: number }[] } | null;
  byId: string;
  byName: string;
  byRole: string;
  undoneAt: string | null;
  undoneBy: string | null;
  undoNote: string | null;
  createdAt: string;
}

export function canUndoHandover(h: Pick<SalesHandoverRow, 'createdAt' | 'undoneAt'>, now = Date.now()): boolean {
  return !h.undoneAt && now - new Date(h.createdAt).getTime() <= UNDO_DAYS * 86400000;
}

/** Role yang boleh memproses serah terima (scope: BM cabangnya, RM regionalnya, GM / VP / Admin semua). */
export const HANDOVER_ROLES = ['bm', 'rm', 'gm', 'vp', 'admin'];
