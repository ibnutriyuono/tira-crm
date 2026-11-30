/**
 * Permintaan persetujuan di dalam laporan masalah (Sales, BM, Purchasing).
 *
 * Contoh: pelapor meminta persetujuan perubahan grade. Pelapor memilih
 * penyetuju (atasan / pihak terkait); tiap penyetuju menjawab Setuju atau
 * Tidak — "Tidak" wajib beralasan. Permintaan DISETUJUI bila semua penyetuju
 * setuju; DITOLAK begitu satu penyetuju tidak setuju. Pemohon boleh
 * membatalkan selama masih menunggu.
 *
 * Dipakai bersama oleh server (validasi, notifikasi) dan client (form, panel).
 */

export type ApprovalDecision = 'setuju' | 'tolak';
export type ApprovalStatus = 'menunggu' | 'disetujui' | 'ditolak' | 'dibatalkan';

export interface IssueApprovalReply {
  userId: string;
  nama: string;
  keputusan: ApprovalDecision;
  alasan: string;
  at: string;
}

export interface IssueApproval {
  id: string;
  judul: string;
  detail: string;
  mintaOleh: string;
  mintaNama: string;
  at: string;
  penyetujuIds: string[];
  jawaban: IssueApprovalReply[];
  status: ApprovalStatus;
  selesaiAt?: string | null;
}

export interface ApprovalInput {
  judul: string;
  detail: string;
  penyetujuIds: string[];
}

export const APPROVAL_STATUS_META: Record<ApprovalStatus, { label: string; badge: string }> = {
  menunggu: { label: 'Menunggu persetujuan', badge: 'amber' },
  disetujui: { label: 'Disetujui', badge: 'green' },
  ditolak: { label: 'Tidak disetujui', badge: 'rust' },
  dibatalkan: { label: 'Dibatalkan', badge: 'slate' },
};

/** Jenis permintaan yang sering — mengisi awal judul; bebas diubah. */
export const APPROVAL_TEMPLATES = [
  'Perubahan grade',
  'Perubahan ukuran / spesifikasi',
  'Harga khusus / diskon',
  'Perubahan waktu kirim',
  'Ganti vendor / mill',
  'Perubahan qty',
];

export const APPROVAL_MAX_APPROVERS = 5;

const s = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);

/** Rapikan input dari body request / form. null bila kosong (tidak meminta persetujuan). */
export function cleanApprovalInput(raw: unknown): ApprovalInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const judul = s(r.judul, 160);
  const detail = s(r.detail, 1000);
  const ids = Array.isArray(r.penyetujuIds) ? r.penyetujuIds : [];
  const penyetujuIds = Array.from(new Set(ids.map((x) => s(x, 40)).filter(Boolean))).slice(0, APPROVAL_MAX_APPROVERS);
  if (!judul && !detail && !penyetujuIds.length) return null;
  return { judul, detail, penyetujuIds };
}

export function approvalInputError(x: ApprovalInput, requesterId: string): string | null {
  if (x.judul.length < 5) return 'Isi apa yang dimintakan persetujuan (min. 5 karakter), cth. "Ganti grade Creusabro 4800 ke HB450".';
  if (!x.penyetujuIds.length) return 'Pilih minimal satu penyetuju.';
  if (x.penyetujuIds.includes(requesterId)) return 'Penyetuju tidak boleh diri sendiri.';
  return null;
}

/** Status dari jawaban: satu "tidak" → ditolak; semua "setuju" → disetujui. */
export function approvalStatusOf(a: Pick<IssueApproval, 'penyetujuIds' | 'jawaban' | 'status'>): ApprovalStatus {
  if (a.status === 'dibatalkan') return 'dibatalkan';
  if (a.jawaban.some((j) => j.keputusan === 'tolak')) return 'ditolak';
  if (a.penyetujuIds.length && a.penyetujuIds.every((id) => a.jawaban.some((j) => j.userId === id && j.keputusan === 'setuju'))) return 'disetujui';
  return 'menunggu';
}

export function approvalsOf(i: { persetujuan?: unknown }): IssueApproval[] {
  return Array.isArray(i.persetujuan) ? (i.persetujuan as IssueApproval[]) : [];
}

/** Permintaan yang masih menunggu jawaban user ini. */
export function approvalsAwaiting(i: { persetujuan?: unknown }, userId: string | null | undefined): IssueApproval[] {
  if (!userId) return [];
  return approvalsOf(i).filter((a) => a.status === 'menunggu' && a.penyetujuIds.includes(userId) && !a.jawaban.some((j) => j.userId === userId));
}

export const approvalPendingCount = (i: { persetujuan?: unknown }) => approvalsOf(i).filter((a) => a.status === 'menunggu').length;

/**
 * Usulan penyetuju = atasan pelapor (struktur baru, tanpa RM):
 * Sales / Admin Sales → BM cabangnya; BM → GM; Purchasing → GM Operation;
 * GM / GM Operation → VP. Hanya usulan — pelapor boleh menambah / mengganti.
 */
export function suggestApproverIds(
  me: { id: string; role: string; cabang?: string | null } | null | undefined,
  roster: { id: string; role: string; cabang: string | null; paused?: boolean }[],
  cabang?: string | null,
): string[] {
  if (!me) return [];
  const up = (x: string | null | undefined) => (x || '').trim().toUpperCase();
  const cab = up(cabang || me.cabang);
  const live = roster.filter((u) => !u.paused && u.id !== me.id);
  const byRole = (role: string, sameCab = false) => live.filter((u) => u.role === role && (!sameCab || up(u.cabang) === cab)).map((u) => u.id);
  const first = (...lists: string[][]) => lists.find((l) => l.length) || [];
  if (me.role === 'sales' || me.role === 'salesadmin') return first(byRole('bm', true), byRole('gm'));
  if (me.role === 'bm') return first(byRole('gm'), byRole('vp'));
  if (me.role === 'purchasing' || me.role === 'purchasing05') return first(byRole('gmops'), byRole('vp'));
  if (me.role === 'gm' || me.role === 'gmops' || me.role === 'rm') return byRole('vp');
  return [];
}
