import { prisma } from './prisma';
import { omzetPeriode } from './faktur';
import { QCD_FAKTOR_LABEL } from './qcd';
import { isGmLevel } from './roles';
import type { SafeUser } from './types';
import {
  pct,
  profileKindOf,
  type AdminStats,
  type Comparison,
  type ManagerStats,
  type ProfileKind,
  type SalesStats,
  type TeamPerf,
  type TeamRow,
  type UserProfile,
} from './user-profile';

/**
 * Perhitungan Profil User. Semua angka dari data yang sudah ada:
 * prospek (tahap, nilai, PO/DO/faktur, QCD, follow-up), Aktivitas Harian,
 * Tugas Kunjungan, Rencana Mingguan, RFQ, riwayat item (penawaran, PO, kirim),
 * persetujuan diskon, dan masalah pipeline. HPP / margin tidak dipakai.
 */

const DAY = 86400000;
const up = (s: string | null | undefined) => (s || '').trim().toUpperCase();
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
const wibNow = () => new Date(Date.now() + 7 * 3600e3);
const todayStr = () => wibNow().toISOString().slice(0, 10);
const round1 = (v: number) => Math.round(v * 10) / 10;
const avg = (xs: number[]) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;

/** Periode YYYY-MM, `months` bulan terakhir s.d. bulan berjalan (WIB). */
export function periodesBack(months: number): string[] {
  const d = wibNow();
  const out: string[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
    out.push(x.toISOString().slice(0, 7));
  }
  return out;
}

function workDaysIn(periodes: string[]): string[] {
  const today = todayStr();
  const out: string[] = [];
  periodes.forEach((p) => {
    const [y, m] = p.split('-').map(Number);
    for (let d = new Date(Date.UTC(y, m - 1, 1)); d.getUTCMonth() === m - 1; d = new Date(d.getTime() + DAY)) {
      const s = d.toISOString().slice(0, 10);
      const wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6 && s <= today) out.push(s);
    }
  });
  return out;
}

// ---------------- akses ----------------

/** Siapa boleh membuka profil siapa: diri sendiri, BM → cabangnya, RM → regionalnya, GM/VP/Admin → semua. */
export function canViewProfile(viewer: SafeUser, target: { id: string; role: string; cabang: string | null; reg: number | null }): boolean {
  if (!profileKindOf(target.role)) return false;
  if (viewer.id === target.id) return true;
  if (isGmLevel(viewer.role) || viewer.role === 'admin') return true;
  if (viewer.role === 'rm') return viewer.reg != null && viewer.reg === target.reg;
  if (viewer.role === 'bm') return target.role !== 'bm' && up(viewer.cabang) !== '' && up(viewer.cabang) === up(target.cabang);
  return false;
}

type PUser = { id: string; name: string; role: string; cabang: string | null; reg: number | null; se: string | null; createdAt: Date };
const userSelect = { id: true, name: true, role: true, cabang: true, reg: true, se: true, createdAt: true } as const;

async function teamUsers(viewer: SafeUser, cabangFilter?: string | null): Promise<PUser[]> {
  const roles = ['sales', 'bm', 'salesadmin'];
  const where: Record<string, unknown> = { role: { in: roles }, pausedAt: null };
  if (viewer.role === 'bm') where.cabang = { equals: viewer.cabang || '__none__', mode: 'insensitive' };
  else if (viewer.role === 'rm') where.reg = viewer.reg ?? -1;
  if (cabangFilter) where.cabang = { equals: cabangFilter, mode: 'insensitive' };
  const users = (await prisma.user.findMany({ where: where as never, select: userSelect, orderBy: { name: 'asc' } })) as PUser[];
  return users.filter((u) => canViewProfile(viewer, u) || u.id === viewer.id);
}

// ---------------- data mentah per cakupan ----------------

type PRow = {
  id: string; se: string | null; cabang: string | null; customer: string; status: number; value: number; materials: unknown;
  tglPO: string | null; tglDelivery: string | null; tglFaktur: string | null; terfaktur: boolean; tglLose: string | null;
  statusChangedAt: Date; followUpAt: string | null; qcdFaktor: string | null; qcdKompetitor: string | null;
  noPo: string | null; leadAt: Date | null; leadAssignedAt: Date | null; createdAt: Date; updatedAt: Date;
};

interface Bundle {
  periodes: string[];
  from: string;
  fromDate: Date;
  prospects: PRow[];
  activities: { se: string; tanggal: string; tipe: string; pendamping: string | null }[];
  seTargets: { se: string; periode: string; amount: number }[];
  tasks: { assigneeId: string; assignedById: string; status: string; reschedules: unknown; createdAt: Date; dueDate: string }[];
  rfqs: { requestedBy: string | null; cabang: string | null }[];
  events: { prospectId: string; type: string; tgl: string | null; userId: string | null; createdAt: Date; items: unknown }[];
  segmen: Map<string, string>;
}

async function loadBundle(ses: string[], cabangs: string[], userIds: string[], months: number): Promise<Bundle> {
  const periodes = periodesBack(months);
  const from = `${periodes[0]}-01`;
  const fromDate = new Date(`${from}T00:00:00+07:00`);
  const seIn = ses.filter(Boolean);
  const cabIn = cabangs.filter(Boolean);
  const prospects = (await prisma.prospect.findMany({
    where: { OR: [{ se: { in: seIn.length ? seIn : ['__none__'] } }, { cabang: { in: cabIn.length ? cabIn : ['__none__'], mode: 'insensitive' } }] },
    select: {
      id: true, se: true, cabang: true, customer: true, status: true, value: true, materials: true, tglPO: true, tglDelivery: true, tglFaktur: true,
      terfaktur: true, tglLose: true, statusChangedAt: true, followUpAt: true, qcdFaktor: true, qcdKompetitor: true, noPo: true,
      leadAt: true, leadAssignedAt: true, createdAt: true, updatedAt: true,
    },
  })) as PRow[];
  const [activities, seTargets, tasks, rfqs, events, customers] = await Promise.all([
    prisma.salesActivity.findMany({ where: { se: { in: seIn.length ? seIn : ['__none__'] }, status: 'selesai', tanggal: { gte: from } }, select: { se: true, tanggal: true, tipe: true, pendamping: true } }),
    prisma.seTarget.findMany({ where: { se: { in: seIn.length ? seIn : ['__none__'] }, periode: { in: periodes } }, select: { se: true, periode: true, amount: true } }),
    prisma.visitTask.findMany({ where: { OR: [{ assigneeId: { in: userIds } }, { assignedById: { in: userIds } }], createdAt: { gte: fromDate } }, select: { assigneeId: true, assignedById: true, status: true, reschedules: true, createdAt: true, dueDate: true } }),
    prisma.rfq.findMany({ where: { createdAt: { gte: fromDate }, cabang: { in: cabIn.length ? cabIn : ['__none__'], mode: 'insensitive' } }, select: { requestedBy: true, cabang: true } }),
    prisma.prospectItemEvent.findMany({ where: { prospectId: { in: prospects.map((p) => p.id) }, createdAt: { gte: new Date(fromDate.getTime() - 60 * DAY) } }, select: { prospectId: true, type: true, tgl: true, userId: true, createdAt: true, items: true } }),
    prisma.customer.findMany({ where: { name: { in: [...new Set(prospects.map((p) => p.customer))] } }, select: { name: true, segmen: true } }),
  ]);
  const segmen = new Map<string, string>();
  customers.forEach((c) => c.segmen && segmen.set(up(c.name), c.segmen));
  return { periodes, from, fromDate, prospects, activities, seTargets, tasks, rfqs, events, segmen };
}

// ---------------- Sales (dan BM pribadi) ----------------

function inPer(d: string | null | undefined, periodes: string[]) {
  return !!d && periodes.includes(d.slice(0, 7));
}

function salesStats(b: Bundle, u: PUser): SalesStats {
  const se = up(u.se);
  const mine = b.prospects.filter((p) => se && up(p.se) === se);
  const today = todayStr();
  const now = Date.now();
  const monthly = b.periodes.map((periode) => ({ periode, omzet: 0, target: 0 }));
  let omzet = 0;
  let git = 0;
  mine.forEach((p) => {
    if (p.status !== 5) return;
    const bp = omzetPeriode(p);
    if (!b.periodes.includes(bp)) return;
    if (p.terfaktur) {
      omzet += num(p.value);
      const m = monthly.find((x) => x.periode === bp);
      if (m) m.omzet += num(p.value);
    } else git += num(p.value);
  });
  b.seTargets.filter((t) => up(t.se) === se).forEach((t) => {
    const m = monthly.find((x) => x.periode === t.periode);
    if (m) m.target += num(t.amount);
  });
  const target = monthly.reduce((a, m) => a + m.target, 0);
  const active = mine.filter((p) => p.status >= 1 && p.status <= 4);
  const won = mine.filter((p) => (p.status === 4 || p.status === 5) && inPer(p.tglPO, b.periodes)).length;
  const lostRows = mine.filter((p) => p.status === 6 && inPer(p.tglLose || p.statusChangedAt.toISOString(), b.periodes));
  const fuRows = active.filter((p) => p.followUpAt);
  const fuOverdue = fuRows.filter((p) => (p.followUpAt || '').slice(0, 10) < today).length;
  const staleRows = mine.filter((p) => p.status >= 1 && p.status <= 3 && now - p.statusChangedAt.getTime() > 14 * DAY);
  const acts = b.activities.filter((a) => up(a.se) === se);
  const wd = workDaysIn(b.periodes);
  const actDays = new Set(acts.map((a) => a.tanggal).filter((d) => wd.includes(d))).size;
  const visits = acts.filter((a) => a.tipe === 'kunjungan');
  const myTasks = b.tasks.filter((t) => t.assigneeId === u.id);
  const stages = [0, 1, 2, 3, 4].map((status) => {
    const rows = mine.filter((p) => p.status === status);
    return { status, count: rows.length, value: rows.reduce((a, p) => a + num(p.value), 0), avgDays: avg(rows.map((p) => (now - p.statusChangedAt.getTime()) / DAY)) || 0 };
  });
  const lf = new Map<string, number>();
  const comp = new Map<string, number>();
  lostRows.forEach((p) => {
    const k = p.qcdFaktor && QCD_FAKTOR_LABEL[p.qcdFaktor] ? p.qcdFaktor : 'lainnya';
    lf.set(k, (lf.get(k) || 0) + 1);
    const c = (p.qcdKompetitor || '').trim();
    if (c) comp.set(c, (comp.get(c) || 0) + 1);
  });
  const seg = new Map<string, number>();
  mine.filter((p) => (p.status >= 1 && p.status <= 5)).forEach((p) => {
    const s = b.segmen.get(up(p.customer)) || 'Belum diisi';
    seg.set(s, (seg.get(s) || 0) + num(p.value));
  });
  const segTotal = [...seg.values()].reduce((a, v) => a + v, 0);
  const complete = active.filter((p) => p.customer && Array.isArray(p.materials) && (p.materials as unknown[]).length > 0 && p.followUpAt).length;
  const myIds = new Set(mine.map((p) => p.id));
  const quotesSent = new Set(b.events.filter((e) => e.type === 'tawar' && myIds.has(e.prospectId) && e.createdAt >= b.fromDate).map((e) => e.prospectId)).size;
  return {
    se: u.se || '',
    omzet,
    target,
    targetPct: pct(omzet, target),
    git,
    pipelineValue: active.reduce((a, p) => a + num(p.value), 0),
    pipelineCount: active.length,
    won,
    lost: lostRows.length,
    winRate: pct(won, won + lostRows.length),
    fuActive: fuRows.length,
    fuOverdue,
    fuOnTimePct: pct(fuRows.length - fuOverdue, fuRows.length),
    stale: { count: staleRows.length, value: staleRows.reduce((a, p) => a + num(p.value), 0) },
    visits: visits.length,
    visitsWithLeader: visits.filter((a) => (a.pendamping || '').trim()).length,
    activityDays: actDays,
    workDays: wd.length,
    activityDaysPct: pct(actDays, wd.length),
    tasks: {
      given: myTasks.length,
      done: myTasks.filter((t) => t.status === 'dilaporkan').length,
      rescheduled: myTasks.filter((t) => Array.isArray(t.reschedules) && (t.reschedules as unknown[]).length > 0).length,
      open: myTasks.filter((t) => t.status === 'ditugaskan').length,
    },
    rfqCount: b.rfqs.filter((r) => up(r.requestedBy) === up(u.name)).length,
    quotesSent,
    completenessPct: pct(complete, active.length),
    stages,
    lossFactors: [...lf.entries()].sort((a, c) => c[1] - a[1]).map(([key, count]) => ({ key, label: QCD_FAKTOR_LABEL[key] || key, count })),
    competitors: [...comp.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([name, count]) => ({ name, count })),
    segments: [...seg.entries()].sort((a, c) => c[1] - a[1]).slice(0, 5).map(([name, value]) => ({ name, value, pct: pct(value, segTotal) || 0 })),
    monthly,
  };
}

// ---------------- Admin Sales ----------------

function adminStats(b: Bundle, u: PUser): AdminStats {
  const cab = up(u.cabang);
  const pros = b.prospects.filter((p) => up(p.cabang) === cab);
  const byId = new Map(pros.map((p) => [p.id, p]));
  const ev = b.events.filter((e) => byId.has(e.prospectId) && e.createdAt >= b.fromDate);
  const mineEv = ev.filter((e) => e.userId === u.id);
  const dayOf = (d: Date) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
  const po = mineEv.filter((e) => e.type === 'po');
  const poLag = po.map((e) => Math.max(0, daysBetween(e.tgl || dayOf(e.createdAt), dayOf(e.createdAt))));
  const kirim = mineEv.filter((e) => e.type === 'kirim');
  const sjLag = kirim.map((e) => Math.max(0, daysBetween(e.tgl || dayOf(e.createdAt), dayOf(e.createdAt))));
  const corrections = mineEv.filter((e) => e.type === 'koreksi' || e.type === 'kirim-batal').length;
  // DO → faktur (cabang): tanggal kirim terakhir sebelum faktur → tanggal faktur.
  const lastKirim = new Map<string, string>();
  b.events.filter((e) => e.type === 'kirim' && byId.has(e.prospectId)).forEach((e) => {
    const t = e.tgl || dayOf(e.createdAt);
    if (!lastKirim.has(e.prospectId) || t > (lastKirim.get(e.prospectId) as string)) lastKirim.set(e.prospectId, t);
  });
  const faktured = pros.filter((p) => p.status === 5 && p.terfaktur && inPer(p.tglFaktur, b.periodes));
  const ftLag = faktured.map((p) => (lastKirim.get(p.id) && p.tglFaktur ? Math.max(0, daysBetween(lastKirim.get(p.id) as string, p.tglFaktur)) : null)).filter((x): x is number => x !== null);
  const fakturLate = faktured.filter((p) => lastKirim.get(p.id) && (p.tglFaktur || '').slice(0, 7) > (lastKirim.get(p.id) as string).slice(0, 7)).length;
  const today = todayStr();
  const gitRows = pros.filter((p) => p.status === 5 && !p.terfaktur);
  const gitAges = gitRows.map((p) => (lastKirim.get(p.id) ? daysBetween(lastKirim.get(p.id) as string, today) : null)).filter((x): x is number => x !== null);
  const poConfirmedIds = new Set(b.events.filter((e) => e.type === 'po').map((e) => e.prospectId));
  const monthly = b.periodes.map((periode) => ({
    periode,
    doCount: ev.filter((e) => e.type === 'kirim' && (e.tgl || dayOf(e.createdAt)).startsWith(periode)).length,
    fakturCount: faktured.filter((p) => (p.tglFaktur || '').startsWith(periode)).length,
  }));
  return {
    cabang: u.cabang || '',
    poConfirmed: po.length,
    poAvgDays: avg(poLag),
    poOver1: poLag.filter((d) => d > 1).length,
    doCount: kirim.length,
    sjToDoAvg: avg(sjLag),
    doToFakturAvg: avg(ftLag),
    corrections,
    correctionPct: pct(corrections, kirim.length),
    qtyOverPo: 0,
    fakturLate,
    queue: {
      poUnconfirmed: pros.filter((p) => p.status === 4 && p.noPo && !poConfirmedIds.has(p.id)).length,
      arrivedNoDo: 0,
      git: gitRows.length,
      oldestGitDays: gitAges.length ? Math.round(Math.max(...gitAges)) : null,
      kontrakSoon: 0,
    },
    monthly,
  };
}

// ---------------- BM sebagai manajer ----------------

async function managerStats(b: Bundle, u: PUser, personal: SalesStats | null): Promise<ManagerStats> {
  const cab = up(u.cabang);
  const pros = b.prospects.filter((p) => up(p.cabang) === cab);
  let omzet = 0;
  pros.forEach((p) => {
    if (p.status === 5 && p.terfaktur && b.periodes.includes(omzetPeriode(p))) omzet += num(p.value);
  });
  const budgets = await prisma.budgetTarget.findMany({ where: { cabang: { equals: u.cabang || '__none__', mode: 'insensitive' }, periode: { in: b.periodes } }, select: { amount: true } });
  const target = budgets.reduce((a, t) => a + num(t.amount), 0);
  const won = pros.filter((p) => (p.status === 4 || p.status === 5) && inPer(p.tglPO, b.periodes)).length;
  const lost = pros.filter((p) => p.status === 6 && inPer(p.tglLose || p.statusChangedAt.toISOString(), b.periodes)).length;
  const [approvals, issues, plans] = await Promise.all([
    prisma.marginApproval.findMany({ where: { OR: [{ decidedById: u.id }, { cabang: { equals: u.cabang || '__none__', mode: 'insensitive' }, status: 'menunggu' }], createdAt: { gte: b.fromDate } }, select: { status: true, decidedById: true, createdAt: true, decidedAt: true } }),
    prisma.prospectIssue.findMany({ where: { cabang: { equals: u.cabang || '__none__', mode: 'insensitive' }, createdAt: { gte: b.fromDate } }, select: { kategori: true, createdAt: true, dilaporAt: true, ditanganiAt: true, selesaiAt: true, eskalasi: true, persetujuan: true, penyetujuIds: true, diajukanOleh: true } }),
    prisma.visitPlan.findMany({ where: { cabang: { equals: u.cabang || '__none__', mode: 'insensitive' }, submittedAt: { gte: b.fromDate } }, select: { reviewedById: true } }),
  ]);
  const decided = approvals.filter((a) => a.decidedById === u.id && a.decidedAt);
  const hours = decided.map((a) => ((a.decidedAt as Date).getTime() - a.createdAt.getTime()) / 3600e3);
  const lateApprovals = hours.filter((h) => h > 24).length + approvals.filter((a) => a.status === 'menunggu' && Date.now() - a.createdAt.getTime() > DAY).length;
  let asked = 0;
  let answered = 0;
  issues.forEach((i) => {
    const list = Array.isArray(i.persetujuan) ? (i.persetujuan as { penyetujuIds?: string[]; jawaban?: { userId: string }[] }[]) : [];
    list.forEach((a) => {
      if ((a.penyetujuIds || []).includes(u.id)) {
        asked++;
        if ((a.jawaban || []).some((j) => j.userId === u.id)) answered++;
      }
    });
  });
  const start = (i: (typeof issues)[number]) => (i.dilaporAt || i.createdAt).getTime();
  const handled = issues.filter((i) => i.ditanganiAt);
  const done = issues.filter((i) => i.selesaiAt);
  const kat = new Map<string, number>();
  issues.forEach((i) => kat.set(i.kategori, (kat.get(i.kategori) || 0) + 1));
  const now = Date.now();
  const staleRows = pros.filter((p) => p.status >= 1 && p.status <= 3 && now - p.statusChangedAt.getTime() > 14 * DAY);
  const nudged = staleRows.filter((p) => p.followUpAt && (p.followUpAt || '') >= todayStr()).length;
  const given = b.tasks.filter((t) => t.assignedById === u.id);
  const leads = pros.filter((p) => p.leadAt && p.leadAt >= b.fromDate);
  return {
    cabang: u.cabang || '',
    omzet,
    target,
    targetPct: pct(omzet, target),
    winRate: pct(won, won + lost),
    personalShare: personal ? pct(personal.omzet, omzet) : null,
    approvals: {
      setuju: decided.filter((a) => a.status === 'disetujui').length,
      tolak: decided.filter((a) => a.status === 'ditolak').length,
      avgHours: avg(hours),
      under4hPct: pct(hours.filter((h) => h <= 4).length, hours.length),
      late: lateApprovals,
    },
    issueApprovals: { asked, answered },
    issues: {
      processed: issues.length,
      avgHandleDays: avg(handled.map((i) => ((i.ditanganiAt as Date).getTime() - start(i)) / DAY)),
      avgDoneDays: avg(done.map((i) => ((i.selesaiAt as Date).getTime() - start(i)) / DAY)),
      doneIn4Pct: pct(done.filter((i) => (i.selesaiAt as Date).getTime() - start(i) <= 4 * DAY).length, issues.length),
      escalated: issues.filter((i) => i.eskalasi > 0).length,
      topKategori: [...kat.entries()].sort((a, c) => c[1] - a[1])[0]?.[0] || null,
    },
    stale: { count: staleRows.length, value: staleRows.reduce((a, p) => a + num(p.value), 0), nudged },
    tasksGiven: { given: given.length, done: given.filter((t) => t.status === 'dilaporkan').length },
    plans: { submitted: plans.length, reviewed: plans.filter((p) => p.reviewedById).length },
    leads: { total: leads.length, assignedSameDay: leads.filter((p) => p.leadAssignedAt && (p.leadAssignedAt.getTime() - (p.leadAt as Date).getTime()) <= DAY).length },
  };
}

// ---------------- catatan otomatis ----------------

const rp = (v: number) => (v >= 1e9 ? `Rp ${(v / 1e9).toFixed(1).replace('.', ',')} M` : `Rp ${Math.round(v / 1e6)} jt`);

function notesFor(s: SalesStats | null, cmp: Comparison | null, m: ManagerStats | null, a: AdminStats | null): { strengths: string[]; attention: string[] } {
  const st: string[] = [];
  const at: string[] = [];
  if (s) {
    if (s.targetPct != null && s.targetPct >= 100) st.push(`Omzet ${s.targetPct}% dari target.`);
    else if (s.targetPct != null && s.targetPct < 70) at.push(`Omzet baru ${s.targetPct}% dari target.`);
    if (s.target === 0) at.push('Target pribadi belum diisi untuk periode ini.');
    if (s.winRate != null && cmp?.avg.winRate != null && s.winRate > cmp.avg.winRate) st.push(`Win rate ${s.winRate}%, di atas rata-rata cabang (${cmp.avg.winRate}%).`);
    if (s.winRate != null && cmp?.avg.winRate != null && s.winRate < cmp.avg.winRate - 5) at.push(`Win rate ${s.winRate}%, di bawah rata-rata cabang (${cmp.avg.winRate}%).`);
    if (s.stale.count > 0) at.push(`${s.stale.count} prospek macet > 14 hari, total ${rp(s.stale.value)}.`);
    if (s.fuOverdue > 0) at.push(`${s.fuOverdue} follow-up sudah lewat jadwal.`);
    else if (s.fuActive > 0) st.push('Semua jadwal follow-up masih tepat waktu.');
    if (s.activityDaysPct != null && s.activityDaysPct < 70) at.push(`Catatan Aktivitas Harian hanya ${s.activityDaysPct}% hari kerja.`);
    if (s.lossFactors[0] && s.lost >= 3) at.push(`Paling sering kalah karena ${s.lossFactors[0].label.toLowerCase()} (${s.lossFactors[0].count} kali).`);
    if (s.segments[0] && s.segments[0].name !== 'Belum diisi' && s.segments[0].pct >= 30) st.push(`Fokus kuat di segmen ${s.segments[0].name} (${s.segments[0].pct}% nilai).`);
  }
  if (m) {
    if (m.approvals.avgHours != null && m.approvals.avgHours <= 8) st.push(`Persetujuan diskon dijawab rata-rata ${m.approvals.avgHours} jam.`);
    if (m.approvals.late > 0) at.push(`${m.approvals.late} persetujuan diskon lewat 1 hari.`);
    if (m.stale.count > m.stale.nudged) at.push(`${m.stale.count - m.stale.nudged} dari ${m.stale.count} prospek macet di cabang belum punya follow-up baru.`);
    if (m.issues.escalated > 0) at.push(`${m.issues.escalated} masalah pipeline tereskalasi ke GM.`);
    if (m.leads.total > 0 && m.leads.assignedSameDay === m.leads.total) st.push('Semua lead Marketing ditunjuk ≤ 1 hari.');
  }
  if (a) {
    if (a.doToFakturAvg != null && a.doToFakturAvg <= 2.5) st.push(`DO → faktur rata-rata ${a.doToFakturAvg} hari.`);
    if (a.doToFakturAvg != null && a.doToFakturAvg > 2.5) at.push(`DO → faktur rata-rata ${a.doToFakturAvg} hari (usulan batas 2,5 hari).`);
    if (a.poOver1 > 0) at.push(`${a.poOver1} PO dikonfirmasi lewat 1 hari.`);
    if (a.fakturLate > 0) at.push(`${a.fakturLate} faktur tercatat di bulan setelah pengiriman.`);
    if (a.queue.git > 0 && (a.queue.oldestGitDays || 0) > 7) at.push(`${a.queue.git} DO belum terfaktur, tertua ${a.queue.oldestGitDays} hari.`);
  }
  // Desimal gaya Indonesia di kalimat (88.3% → 88,3%).
  const id = (x: string) => x.replace(/(\d)\.(\d)/g, '$1,$2');
  return { strengths: st.slice(0, 4).map(id), attention: at.slice(0, 5).map(id) };
}

// ---------------- API ----------------

function rowFor(u: PUser, viewer: SafeUser, s: SalesStats | null, a: AdminStats | null): TeamRow {
  const kind = profileKindOf(u.role) as ProfileKind;
  let attention: string | null = null;
  if (s) {
    if (s.stale.count >= 3) attention = `${s.stale.count} prospek macet`;
    else if (s.fuOnTimePct != null && s.fuOnTimePct < 70) attention = `FU tepat waktu ${s.fuOnTimePct}%`;
    else if (s.targetPct != null && s.targetPct < 60) attention = `Target ${s.targetPct}%`;
  } else if (a) {
    if (a.doToFakturAvg != null && a.doToFakturAvg > 2.5) attention = `DO → faktur ${a.doToFakturAvg} hari`;
    else if (a.poOver1 > 0) attention = `${a.poOver1} PO lewat 1 hari`;
  }
  return {
    userId: u.id,
    name: u.name,
    role: u.role,
    kind,
    cabang: u.cabang || '',
    isSelf: u.id === viewer.id,
    targetPct: s?.targetPct ?? null,
    winRate: s?.winRate ?? null,
    fuOnTimePct: s?.fuOnTimePct ?? null,
    staleCount: s?.stale.count ?? 0,
    adminDoToFaktur: a?.doToFakturAvg ?? null,
    attention,
  };
}

function comparisonFor(stats: Map<string, SalesStats>, self: string, withRank: boolean): Comparison {
  const all = [...stats.entries()];
  const vals = (f: (s: SalesStats) => number | null) => all.map(([, s]) => f(s)).filter((v): v is number => v != null);
  const mean = (xs: number[]) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const rankBy = (f: (s: SalesStats) => number | null, lowBetter = false) => {
    const me = stats.get(self);
    const v = me ? f(me) : null;
    if (v == null) return all.length;
    return 1 + vals(f).filter((x) => (lowBetter ? x < v : x > v)).length;
  };
  return {
    avg: {
      targetPct: mean(vals((s) => s.targetPct)),
      winRate: mean(vals((s) => s.winRate)),
      fuOnTimePct: mean(vals((s) => s.fuOnTimePct)),
      staleCount: mean(vals((s) => s.stale.count)) || 0,
    },
    rank: withRank
      ? { targetPct: rankBy((s) => s.targetPct), winRate: rankBy((s) => s.winRate), fuOnTimePct: rankBy((s) => s.fuOnTimePct), stale: rankBy((s) => s.stale.count, true), n: all.length }
      : null,
  };
}

export async function buildProfile(viewer: SafeUser, targetId: string, months: number): Promise<UserProfile | 'forbidden' | 'notfound'> {
  const u = (await prisma.user.findUnique({ where: { id: targetId }, select: userSelect })) as PUser | null;
  if (!u) return 'notfound';
  if (!canViewProfile(viewer, u)) return 'forbidden';
  const kind = profileKindOf(u.role) as ProfileKind;
  // Rekan cabang untuk pembanding (Sales + BM pribadi).
  const peers = (await prisma.user.findMany({ where: { cabang: { equals: u.cabang || '__none__', mode: 'insensitive' }, role: { in: ['sales', 'bm', 'salesadmin'] }, pausedAt: null }, select: userSelect })) as PUser[];
  const sellers = peers.filter((p) => (p.role === 'sales' || p.role === 'bm') && p.se);
  const b = await loadBundle(sellers.map((p) => p.se as string), [u.cabang || ''], peers.map((p) => p.id), months);
  const stats = new Map<string, SalesStats>();
  sellers.forEach((p) => stats.set(p.id, salesStats(b, p)));
  const sales = kind !== 'salesadmin' && u.se ? stats.get(u.id) || salesStats(b, u) : null;
  const comparison = sales ? comparisonFor(stats, u.id, viewer.id !== u.id || viewer.role === 'bm') : null;
  const admin = kind === 'salesadmin' ? adminStats(b, u) : null;
  let manager: ManagerStats | null = null;
  let team: TeamRow[] | null = null;
  if (kind === 'bm') {
    manager = await managerStats(b, u, sales);
    team = peers
      .filter((p) => p.id === u.id || p.role !== 'bm')
      .map((p) => rowFor(p, viewer, stats.get(p.id) || null, p.role === 'salesadmin' ? adminStats(b, p) : null))
      .sort((x, y) => Number(y.userId === u.id) - Number(x.userId === u.id) || x.name.localeCompare(y.name));
  }
  const notes = notesFor(sales, comparison, manager, admin);
  return {
    user: { id: u.id, name: u.name, role: u.role, cabang: u.cabang, reg: u.reg, se: u.se, createdAt: u.createdAt.toISOString() },
    kind,
    months,
    periodes: b.periodes,
    isSelf: viewer.id === u.id,
    sales,
    comparison,
    manager,
    team,
    admin,
    strengths: notes.strengths,
    attention: notes.attention,
    generatedAt: new Date().toISOString(),
  };
}

export async function buildTeamPerf(viewer: SafeUser, months: number, cabang: string | null): Promise<TeamPerf> {
  const users = await teamUsers(viewer, cabang);
  const cabangs = [...new Set(users.map((u) => u.cabang || '').filter(Boolean))].sort();
  const sellers = users.filter((p) => (p.role === 'sales' || p.role === 'bm') && p.se);
  const b = await loadBundle(sellers.map((p) => p.se as string), cabangs, users.map((p) => p.id), months);
  const rows = users.map((u) => {
    const s = (u.role === 'sales' || u.role === 'bm') && u.se ? salesStats(b, u) : null;
    const a = u.role === 'salesadmin' ? adminStats(b, u) : null;
    return rowFor(u, viewer, s, a);
  });
  rows.sort((x, y) => Number(y.isSelf) - Number(x.isSelf) || Number(!!y.attention) - Number(!!x.attention) || x.cabang.localeCompare(y.cabang) || x.name.localeCompare(y.name));
  const sellerRows = rows.filter((r) => r.kind !== 'salesadmin');
  let omzet = 0;
  b.prospects.forEach((p) => {
    if (p.status === 5 && p.terfaktur && b.periodes.includes(omzetPeriode(p)) && cabangs.map(up).includes(up(p.cabang))) omzet += num(p.value);
  });
  const budgets = await prisma.budgetTarget.findMany({ where: { periode: { in: b.periodes }, cabang: { in: cabangs, mode: 'insensitive' } }, select: { amount: true } });
  const target = budgets.reduce((a, t) => a + num(t.amount), 0);
  const now = Date.now();
  const stale = b.prospects.filter((p) => cabangs.map(up).includes(up(p.cabang)) && p.status >= 1 && p.status <= 3 && now - p.statusChangedAt.getTime() > 14 * DAY);
  return {
    months,
    scopeLabel: viewer.role === 'bm' ? `Cabang ${viewer.cabang || '-'}` : viewer.role === 'rm' ? `Regional ${viewer.reg ?? '-'}` : cabang ? `Cabang ${cabang}` : 'Semua cabang',
    rows,
    summary: {
      cabangTargetPct: pct(omzet, target),
      aboveTarget: sellerRows.filter((r) => (r.targetPct || 0) >= 100).length,
      salesCount: sellerRows.length,
      attention: rows.filter((r) => r.attention).length,
      stale: { count: stale.length, value: stale.reduce((a, p) => a + num(p.value), 0) },
    },
    cabangs,
  };
}
