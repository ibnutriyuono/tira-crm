import { cabangKey } from './constants';
import type { Role } from '@prisma/client';
import { itemsHaveLine } from './doc-lines';
import { prisma } from './prisma';
import { emitCrmEvent } from './socket';
import { emailNewNotifications } from './email-notify';

/**
 * One entry per notification KIND the app raises, so the client can render an
 * icon/color per type without string-matching free text. Keep this in sync
 * with NOTIF_META in the Notifikasi tab component.
 */
export type NotifType =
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

interface NotifyInput {
  userIds: string[];
  type: NotifType;
  entity: 'rfq' | 'fupa' | 'visitTrip' | 'prospect' | 'target' | 'activity' | 'issue' | 'visitTask' | 'visitPlan' | 'announcement' | 'kontrak' | 'handover' | 'fupb' | 'salesDashboard';
  entityId: string;
  title: string;
  message: string;
}

/**
 * Writes one Notification row per recipient (deduplicated) and emits each
 * over the socket. Silently no-ops on an empty recipient list — every call
 * site resolves recipients dynamically (role lookup, name match), so "no one
 * to notify" is an expected outcome, not an error.
 */
export async function notify({ userIds, type, entity, entityId, title, message }: NotifyInput): Promise<void> {
  const wanted = Array.from(new Set(userIds.filter(Boolean)));
  if (wanted.length === 0) return;
  // Akun yang dijeda Admin tidak menerima notifikasi (tidak bisa login juga).
  const paused = new Set(
    (await prisma.user.findMany({ where: { id: { in: wanted }, pausedAt: { not: null } }, select: { id: true } })).map((u) => u.id),
  );
  const uniq = wanted.filter((id) => !paused.has(id));
  if (uniq.length === 0) return;
  const rows = await Promise.all(
    uniq.map((userId) => prisma.notification.create({ data: { userId, type, entity, entityId, title, message } })),
  );
  rows.forEach((n) => emitCrmEvent('notification:new', n));
  // Email (bila server email diatur): dikirim di belakang layar, tidak menahan respons.
  void emailNewNotifications(rows).catch((err) => console.error('[email] notifikasi:', err));
}

/**
 * All Purchasing staff — the standing audience for "a new document arrived"
 * and "a discussion message was posted", mirroring the role scoping already
 * used for the toast/badge notifications (Bagian 16/17): admin/gm see every
 * document company-wide already, so paging them here would be noise for a
 * module they check rather than live in.
 */
export async function purchasingUserIds(items?: unknown, unitUsaha?: unknown): Promise<string[]> {
  const unit = String(unitUsaha ?? 'TS').trim().toUpperCase();
  // Unit Tira Andalan Steel: hanya Estimator. Alpha Austenite: Purchasing AA.
  if (unit === 'TAS') {
    const rows = await prisma.user.findMany({ where: { pausedAt: null, role: 'purchasing05' }, select: { id: true } });
    return rows.map((r) => r.id);
  }
  if (unit === 'AA') {
    const rows = await prisma.user.findMany({ where: { pausedAt: null, role: 'purchasing', unitUsaha: 'AA' }, select: { id: true } });
    return rows.map((r) => r.id);
  }
  // Tira Steel: Purchasing TS; Estimator (PIC Line 05) hanya untuk dokumen berisi item Line 05.
  const roles: Role[] = itemsHaveLine(items) ? ['purchasing', 'purchasing05'] : ['purchasing'];
  const rows = await prisma.user.findMany({ where: { pausedAt: null, role: { in: roles }, NOT: { unitUsaha: 'AA' } }, select: { id: true } });
  return rows.map((r) => r.id);
}

/**
 * Resolves the user(s) who filed a document, by matching `requestedBy`
 * (free text, not a foreign key — see the field's own comment in
 * schema.prisma) against every user's display name. Matches on name AND
 * username, same as docScopeWhere's sales-ownership check, so a user typed
 * in by either form still resolves. Returns every match rather than the
 * first: two users sharing a display name should both be notified rather
 * than risk silently missing the real one.
 */
export async function requesterUserIds(requestedBy: string | null): Promise<string[]> {
  const name = (requestedBy || '').trim();
  if (!name) return [];
  const rows = await prisma.user.findMany({
    where: { pausedAt: null, OR: [{ name: { equals: name, mode: 'insensitive' } }, { username: { equals: name, mode: 'insensitive' } }] },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * Who is notified when a trip is submitted: for a BM's trip the RM(s) of the
 * BM's region AND the GM(s) -- either may approve (canApproveTrip), and the
 * GM wants sight of every BM trip. For an RM's trip, the GM(s).
 */
export async function tripApproverIds(ownerRole: string, ownerReg: number | null, ownerCabang?: string | null): Promise<string[]> {
  const or: Record<string, unknown>[] = [];
  if (ownerRole === 'sales') {
    // BM cabang Sales yang menyetujui; RM regional & GM boleh juga, tapi
    // yang diberi tahu cukup BM-nya (bila cabang tanpa BM: RM, lalu GM).
    const c = (ownerCabang || '').trim();
    const bm = c ? await prisma.user.findMany({ where: { pausedAt: null, role: 'bm', cabang: { equals: c, mode: 'insensitive' } }, select: { id: true } }) : [];
    if (bm.length) return bm.map((r) => r.id);
    if (ownerReg != null) {
      const rm = await prisma.user.findMany({ where: { pausedAt: null, role: 'rm', reg: ownerReg }, select: { id: true } });
      if (rm.length) return rm.map((r) => r.id);
    }
    or.push({ role: 'gm' });
  } else if (ownerRole === 'bm') {
    or.push({ role: 'gm' });
    if (ownerReg != null) or.push({ role: 'rm', reg: ownerReg });
  } else if (ownerRole === 'rm') {
    or.push({ role: 'gm' });
  } else {
    return [];
  }
  const rows = await prisma.user.findMany({ where: { pausedAt: null, OR: or }, select: { id: true } });
  return rows.map((r) => r.id);
}

/**
 * Who should know a manager is coming to a branch: the BM(s) of the
 * destination branch and the RM(s) of its region. The traveller is excluded
 * by the caller.
 */
export async function tripHostIds(cabang: string, reg: number | null): Promise<string[]> {
  const or: Record<string, unknown>[] = [{ role: 'bm', cabang: { equals: cabang, mode: 'insensitive' } }];
  if (reg != null) or.push({ role: 'rm', reg });
  const rows = await prisma.user.findMany({ where: { pausedAt: null, OR: or }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** Users holding a Sales code (SE) — the owner of a prospect / activity. */
export async function seUserIds(se: string | null | undefined): Promise<string[]> {
  const code = (se || '').trim();
  if (!code) return [];
  const rows = await prisma.user.findMany({ where: { pausedAt: null, se: { equals: code, mode: 'insensitive' } }, select: { id: true } });
  return rows.map((r) => r.id);
}

/**
 * Akun aktif dengan role tertentu di satu cabang. Cabang dibandingkan dalam
 * bentuk baku (lib/constants cabangKey) — akun yang cabangnya tertulis
 * "sby ", "Sby" atau "Surabaya" tetap ikut, supaya notifikasi cabang tidak
 * hilang diam-diam karena beda penulisan.
 */
export async function branchUserIds(cabang: string | null | undefined, roles: Role[]): Promise<string[]> {
  const c = cabangKey(cabang);
  if (!c) return [];
  const rows = await prisma.user.findMany({ where: { pausedAt: null, role: { in: roles }, cabang: { not: null } }, select: { id: true, cabang: true } });
  return rows.filter((r) => cabangKey(r.cabang) === c).map((r) => r.id);
}

/** BM(s) of a branch. */
export async function bmUserIds(cabang: string | null | undefined): Promise<string[]> {
  return branchUserIds(cabang, ['bm']);
}

/**
 * Pimpinan operasional yang menerima urusan Purchasing (AVL vendor, masalah
 * dari Purchasing): GM Operation; bila belum ada akun GM Operation → VP;
 * bila belum ada juga → Admin, supaya persetujuan tidak hilang.
 */
export async function opsLeadIds(): Promise<string[]> {
  for (const role of ['gmops', 'vp', 'admin'] as const) {
    const rows = await prisma.user.findMany({ where: { pausedAt: null, role }, select: { id: true } });
    if (rows.length) return rows.map((r) => r.id);
  }
  return [];
}

/** VP — tingkat eskalasi tertinggi. */
export async function vpIds(): Promise<string[]> {
  const rows = await prisma.user.findMany({ where: { pausedAt: null, role: 'vp' }, select: { id: true } });
  return rows.map((r) => r.id);
}
