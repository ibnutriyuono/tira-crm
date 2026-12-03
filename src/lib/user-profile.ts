/**
 * Profil User (Kinerja Tim / Profil Saya): rapor kerja Sales, BM, dan Admin
 * Sales yang dihitung otomatis dari data CRM. Tipe bersama server & klien;
 * perhitungannya di lib/user-profile-server.ts.
 */

export type ProfileKind = 'sales' | 'bm' | 'salesadmin';
export const PROFILE_MONTHS = [1, 3, 6, 12] as const;

/** Role yang punya profil. */
export function profileKindOf(role: string | null | undefined): ProfileKind | null {
  if (role === 'sales') return 'sales';
  if (role === 'bm') return 'bm';
  if (role === 'salesadmin') return 'salesadmin';
  return null;
}

/** Boleh membuka menu Kinerja Tim (daftar orang dalam cakupan). */
export function canSeeTeamPerf(role: string | null | undefined): boolean {
  return role === 'bm' || role === 'rm' || role === 'gm' || role === 'vp' || role === 'admin';
}

/** Punya "Profil Saya". */
export const hasOwnProfile = (role: string | null | undefined) => profileKindOf(role) !== null;

export interface StageStat {
  status: number;
  count: number;
  value: number;
  /** Rata-rata hari sejak masuk tahap ini. */
  avgDays: number;
}

export interface SalesStats {
  se: string;
  omzet: number;
  target: number;
  /** null bila target 0 / belum diisi. */
  targetPct: number | null;
  git: number;
  pipelineValue: number;
  pipelineCount: number;
  won: number;
  lost: number;
  winRate: number | null;
  /** Follow-up aktif saat ini (prospek tahap 1–4 dengan jadwal) dan yang sudah lewat. */
  fuActive: number;
  fuOverdue: number;
  fuOnTimePct: number | null;
  /** Prospek tahap 1–3 tanpa perubahan tahap > 14 hari. */
  stale: { count: number; value: number };
  visits: number;
  visitsWithLeader: number;
  activityDays: number;
  workDays: number;
  activityDaysPct: number | null;
  tasks: { given: number; done: number; rescheduled: number; open: number };
  rfqCount: number;
  quotesSent: number;
  /** Kelengkapan isian prospek aktif (customer, material, jadwal follow-up). */
  completenessPct: number | null;
  stages: StageStat[];
  lossFactors: { key: string; label: string; count: number }[];
  competitors: { name: string; count: number }[];
  segments: { name: string; value: number; pct: number }[];
  monthly: { periode: string; omzet: number; target: number }[];
}

export interface ManagerStats {
  cabang: string;
  omzet: number;
  target: number;
  targetPct: number | null;
  winRate: number | null;
  personalShare: number | null;
  approvals: { setuju: number; tolak: number; avgHours: number | null; under4hPct: number | null; late: number };
  issueApprovals: { asked: number; answered: number };
  issues: { processed: number; avgHandleDays: number | null; avgDoneDays: number | null; doneIn4Pct: number | null; escalated: number; topKategori: string | null };
  stale: { count: number; value: number; nudged: number };
  tasksGiven: { given: number; done: number };
  plans: { submitted: number; reviewed: number };
  leads: { total: number; assignedSameDay: number };
}

export interface AdminStats {
  cabang: string;
  poConfirmed: number;
  poAvgDays: number | null;
  poOver1: number;
  doCount: number;
  sjToDoAvg: number | null;
  doToFakturAvg: number | null;
  corrections: number;
  correctionPct: number | null;
  qtyOverPo: number;
  fakturLate: number;
  queue: { poUnconfirmed: number; arrivedNoDo: number; git: number; oldestGitDays: number | null; kontrakSoon: number };
  monthly: { periode: string; doCount: number; fakturCount: number }[];
}

export interface TeamRow {
  userId: string;
  name: string;
  role: string;
  kind: ProfileKind;
  cabang: string;
  isSelf: boolean;
  targetPct: number | null;
  winRate: number | null;
  fuOnTimePct: number | null;
  staleCount: number;
  /** Admin Sales: DO → faktur rata-rata (hari). */
  adminDoToFaktur: number | null;
  attention: string | null;
}

export interface Comparison {
  /** Rata-rata cabang (Sales + BM pribadi). */
  avg: { targetPct: number | null; winRate: number | null; fuOnTimePct: number | null; staleCount: number };
  /** Peringkat 1 = terbaik dari n; hanya untuk atasan (null untuk Profil Saya). */
  rank: { targetPct: number; winRate: number; fuOnTimePct: number; stale: number; n: number } | null;
}

export interface UserProfile {
  user: { id: string; name: string; role: string; cabang: string | null; reg: number | null; se: string | null; createdAt: string };
  kind: ProfileKind;
  months: number;
  periodes: string[];
  isSelf: boolean;
  sales: SalesStats | null;
  comparison: Comparison | null;
  manager: ManagerStats | null;
  team: TeamRow[] | null;
  admin: AdminStats | null;
  strengths: string[];
  attention: string[];
  generatedAt: string;
}

export interface TeamPerf {
  months: number;
  scopeLabel: string;
  rows: TeamRow[];
  summary: { cabangTargetPct: number | null; aboveTarget: number; salesCount: number; attention: number; stale: { count: number; value: number } };
  cabangs: string[];
}

export const pct = (a: number, b: number): number | null => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
