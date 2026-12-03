import { logActivity } from './activity';
import { deriveFromSalesPlanItems } from './api-helpers';
import { getProspectMaterials, num } from './format';
import {
  HANDOVER_ROLES,
  canUndoHandover,
  reasonLabel,
  type HoCustomer,
  type HoKam,
  type HoPerson,
  type HoPreview,
  type HoRecipientSummary,
  type SalesHandoverRow,
} from './handover';
import { flowItems } from './item-flow';
import { notify } from './notify';
import { prisma } from './prisma';
import { customerKey } from './reports';
import { emitCrmEvent } from './socket';
import type { Prospect, SafeUser, SalesPlanItem } from './types';

const up = (s: string | null | undefined) => (s || '').trim().toUpperCase();
const pad = (n: number) => String(n).padStart(2, '0');
function thisMonth(): string {
  const t = new Date();
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}`;
}

type UserRow = { id: string; name: string; username: string; role: string; se: string | null; cabang: string | null; reg: number | null; pausedAt: Date | null };
const userSelect = { id: true, name: true, username: true, role: true, se: true, cabang: true, reg: true, pausedAt: true } as const;
const person = (u: UserRow): HoPerson => ({ id: u.id, name: u.name, se: up(u.se), cabang: up(u.cabang) || null, role: u.role, paused: !!u.pausedAt });

/** Boleh memproses serah terima untuk user ini? */
/** Tingkat jabatan: hanya boleh menyerahterimakan user di bawah tingkatnya (Admin: semua). */
const RANK: Record<string, number> = { sales: 1, bm: 2, rm: 3, gm: 4, vp: 5, admin: 9 };
/** Role yang bisa diserahterimakan. Sales / BM ber-Kode SE: customer & prospek; semua: tim Key Account & tugas kunjungan yang diberikan. */
export const HANDOVER_FROM_ROLES = ['sales', 'bm', 'rm', 'gm'];

export function canManageUser(actor: SafeUser, u: Pick<UserRow, 'cabang' | 'reg'> & { role?: string }): boolean {
  if (!HANDOVER_ROLES.includes(actor.role)) return false;
  if (u.role && actor.role !== 'admin' && (RANK[u.role] || 1) >= (RANK[actor.role] || 0)) return false;
  if (['admin', 'gm', 'vp'].includes(actor.role)) return true;
  if (actor.role === 'rm') return actor.reg != null && u.reg === actor.reg;
  return !!actor.cabang && up(u.cabang) === up(actor.cabang);
}

/** Sales (punya Kode SE) yang bisa diserahterimakan oleh actor. */
export async function fromCandidates(actor: SafeUser): Promise<HoPerson[]> {
  const rows = (await prisma.user.findMany({ where: { role: { in: HANDOVER_FROM_ROLES as never[] } }, select: userSelect, orderBy: { name: 'asc' } })) as UserRow[];
  return rows.filter((u) => u.id !== actor.id && (up(u.se) || u.role !== 'sales') && canManageUser(actor, u)).map(person);
}

/**
 * Calon penerima: Sales / BM aktif ber-Kode SE (untuk customer & prospek) dan
 * user aktif ber-role sama dengan user lama (untuk peran Key Account & tugas
 * kunjungan yang diberikan). Penerima ber-role sama boleh di luar cakupan
 * cabang pemroses (mis. RM baru di regional lain dipilih GM).
 */
async function recipientCandidates(actor: SafeUser, from: UserRow): Promise<HoPerson[]> {
  const rows = (await prisma.user.findMany({ where: { pausedAt: null, role: { in: Array.from(new Set(['sales', 'bm', from.role])) as never[] } }, select: userSelect, orderBy: { name: 'asc' } })) as UserRow[];
  return rows
    .filter((u) => u.id !== from.id && (!up(u.se) || up(u.se) !== up(from.se)))
    .filter((u) => (up(u.se) && ['sales', 'bm'].includes(u.role) && canManageUser(actor, { cabang: u.cabang, reg: u.reg })) || (u.role === from.role && from.role !== 'sales' && from.role !== 'bm') || (u.role === from.role && canManageUser(actor, { cabang: u.cabang, reg: u.reg })))
    .map(person);
}
const hasSe = (r: HoPerson) => !!r.se && ['sales', 'bm'].includes(r.role);

function isOpen(p: Prospect): { open: boolean; openPo: boolean } {
  const st = num(p.status);
  if (st <= 3) return { open: true, openPo: false };
  if (st === 4 || st === 5) {
    const flow = flowItems(p);
    const hasPo = flow.some((f) => (f.po || 0) > 0);
    const pending = hasPo ? flow.some((f) => (f.po || 0) > 0 && f.sent < (f.po || 0)) : st === 4;
    return { open: pending, openPo: pending };
  }
  return { open: false, openPo: false };
}

function prospectLabel(p: Prospect): string {
  const m = getProspectMaterials(p) as unknown as { uraian?: string }[];
  const first = (m[0]?.uraian || p.uraian || '').trim();
  return first ? `${first.slice(0, 60)}${m.length > 1 ? ` +${m.length - 1}` : ''}` : '-';
}

interface Loaded {
  from: UserRow;
  open: (Prospect & { _openPo: boolean })[];
  stays: number;
  plans: { id: string; periode: string; items: SalesPlanItem[] }[];
  tasks: { id: string; customer: string; prospectId: string | null }[];
  /** Tugas kunjungan yang DIBERIKAN user lama dan belum dilaporkan. */
  given: { id: string }[];
  groups: { id: string; name: string; entities: unknown; ketuaId: string | null; anggotaIds: unknown }[];
  targets: { id: string; periode: string; amount: number; cabang: string; unitUsaha: string }[];
}

async function load(fromUserId: string): Promise<Loaded | null> {
  const from = (await prisma.user.findUnique({ where: { id: fromUserId }, select: userSelect })) as UserRow | null;
  if (!from || !HANDOVER_FROM_ROLES.includes(from.role)) return null;
  const se = up(from.se);
  const month = thisMonth();
  // Tanpa Kode SE (BM / RM / GM): tidak ada customer, prospek, rencana atau target milik pribadi.
  const [prospects, plans, tasks, given, groups, targets] = await Promise.all([
    se ? prisma.prospect.findMany({ where: { se: { equals: se, mode: 'insensitive' } } }) : Promise.resolve([]),
    se ? prisma.salesPlan.findMany({ where: { se: { equals: se, mode: 'insensitive' }, periode: { gte: month } }, select: { id: true, periode: true, items: true } }) : Promise.resolve([]),
    prisma.visitTask.findMany({ where: { assigneeId: from.id, status: 'ditugaskan' }, select: { id: true, customer: true, prospectId: true } }),
    prisma.visitTask.findMany({ where: { assignedById: from.id, status: 'ditugaskan', NOT: { assigneeId: from.id } }, select: { id: true } }),
    prisma.customerGroup.findMany({ select: { id: true, name: true, entities: true, ketuaId: true, anggotaIds: true } }),
    se ? prisma.seTarget.findMany({ where: { se: { equals: se, mode: 'insensitive' }, periode: { gt: month } }, orderBy: { periode: 'asc' } }) : Promise.resolve([]),
  ]);
  const open: Loaded['open'] = [];
  let stays = 0;
  (prospects as unknown as Prospect[]).forEach((p) => {
    const o = isOpen(p);
    if (o.open) open.push({ ...p, _openPo: o.openPo });
    else stays += 1;
  });
  return {
    from,
    open,
    stays,
    plans: plans.map((p) => ({ id: p.id, periode: p.periode, items: (p.items as unknown as SalesPlanItem[]) || [] })),
    tasks,
    given,
    groups: groups as Loaded['groups'],
    targets: targets.filter((t) => t.amount > 0).map((t) => ({ id: t.id, periode: t.periode, amount: t.amount, cabang: t.cabang, unitUsaha: t.unitUsaha || 'TS' })),
  };
}

function kamOf(groups: Loaded['groups']): Map<string, string> {
  const m = new Map<string, string>();
  groups.forEach((g) => [g.name, ...(Array.isArray(g.entities) ? (g.entities as string[]) : [])].forEach((n) => m.set(customerKey(String(n)), g.name)));
  return m;
}

function myKam(groups: Loaded['groups'], userId: string): HoKam[] {
  const out: HoKam[] = [];
  groups.forEach((g) => {
    if (g.ketuaId === userId) out.push({ id: g.id, name: g.name, peran: 'ketua' });
    else if (Array.isArray(g.anggotaIds) && (g.anggotaIds as string[]).includes(userId)) out.push({ id: g.id, name: g.name, peran: 'anggota' });
  });
  return out;
}

function customersOf(L: Loaded): HoCustomer[] {
  const kam = kamOf(L.groups);
  const map = new Map<string, HoCustomer>();
  const get = (name: string, cabang: string | null) => {
    const key = customerKey(name);
    if (!map.has(key)) map.set(key, { key, name: name.trim(), cabang, kam: kam.get(key) || null, prospects: [], nilai: 0, plans: 0, tasks: 0 });
    return map.get(key)!;
  };
  const byId = new Map<string, HoCustomer>();
  L.open.forEach((p) => {
    const c = get(p.customer, up(p.cabang) || null);
    c.prospects.push({ id: p.id, status: num(p.status), label: prospectLabel(p), nilai: num(p.value), tglPenawaran: p.tglPenawaran || null, followUpAt: p.followUpAt || null, openPo: p._openPo });
    c.nilai += num(p.value);
    byId.set(p.id, c);
  });
  L.plans.forEach((pl) => pl.items.forEach((it) => it.sourceProspectId && byId.has(it.sourceProspectId) && (byId.get(it.sourceProspectId)!.plans += 1)));
  L.tasks.forEach((t) => {
    const c = (t.prospectId && byId.get(t.prospectId)) || get(t.customer, null);
    c.tasks += 1;
  });
  return Array.from(map.values()).sort((a, b) => b.nilai - a.nilai || a.name.localeCompare(b.name));
}

export async function buildPreview(actor: SafeUser, fromUserId: string): Promise<HoPreview | { error: string; status: number }> {
  const L = await load(fromUserId);
  if (!L) return { error: 'User tidak ditemukan atau role-nya tidak bisa diserahterimakan.', status: 404 };
  if (!canManageUser(actor, L.from)) return { error: 'Anda tidak berhak menyerahterimakan user ini.', status: 403 };
  return {
    from: person(L.from),
    customers: customersOf(L),
    kam: myKam(L.groups, L.from.id),
    targets: L.targets.map((t) => ({ periode: t.periode, amount: t.amount })),
    stays: L.stays,
    given: L.given.length,
    recipients: await recipientCandidates(actor, L.from),
  };
}

export interface ExecuteInput {
  fromUserId: string;
  reason: string;
  note?: string;
  effectiveDate: string;
  accountAction: 'jeda' | 'tetap';
  targetMode: 'tetap' | 'pindah';
  /** customerKey → userId penerima (yang tidak ada = tetap di Sales lama). */
  assign: Record<string, string>;
  /** groupId → userId penerima peran KAM. */
  kam: Record<string, string>;
  /** Penerus pemberi tugas untuk tugas kunjungan yang diberikan user lama. */
  givenTo?: string;
}

export async function executeHandover(actor: SafeUser, input: ExecuteInput): Promise<{ handover: SalesHandoverRow } | { error: string; status: number }> {
  const L = await load(input.fromUserId);
  if (!L) return { error: 'User tidak ditemukan atau role-nya tidak bisa diserahterimakan.', status: 404 };
  if (!canManageUser(actor, L.from)) return { error: 'Anda tidak berhak menyerahterimakan user ini.', status: 403 };
  if (L.from.id === actor.id) return { error: 'Tidak bisa menyerahterimakan akun sendiri.', status: 400 };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate || '')) return { error: 'Tanggal efektif wajib diisi.', status: 400 };

  const recips = new Map((await recipientCandidates(actor, L.from)).map((r) => [r.id, r]));
  const customers = customersOf(L);
  const assign = new Map<string, HoPerson>();
  for (const c of customers) {
    const to = input.assign?.[c.key];
    if (!to) continue;
    const r = recips.get(to);
    if (!r || !hasSe(r)) return { error: `Penerima untuk ${c.name} harus Sales / BM ber-Kode SE.`, status: 400 };
    assign.set(c.key, r);
  }
  const kamAssign = new Map<string, HoPerson>();
  for (const k of myKam(L.groups, L.from.id)) {
    const to = input.kam?.[k.id];
    if (!to) continue;
    const r = recips.get(to);
    if (!r) return { error: `Penerima peran Key Account ${k.name} tidak valid.`, status: 400 };
    kamAssign.set(k.id, r);
  }
  const givenTo = input.givenTo && L.given.length ? recips.get(input.givenTo) : undefined;
  if (input.givenTo && L.given.length && !givenTo) return { error: 'Penerus pemberi tugas tidak valid.', status: 400 };
  if (!assign.size && !kamAssign.size && !givenTo) return { error: 'Pilih minimal satu customer, peran Key Account atau penerus tugas kunjungan yang diserahterimakan.', status: 400 };

  const fromSe = up(L.from.se);
  const fromLabel = fromSe || L.from.name;
  const summary = new Map<string, HoRecipientSummary>();
  const sum = (r: HoPerson) => {
    if (!summary.has(r.id)) summary.set(r.id, { userId: r.id, se: r.se, name: r.name, customers: 0, prospects: 0, nilai: 0, plans: 0, tasks: 0, kam: 0, target: 0, given: 0 });
    return summary.get(r.id)!;
  };

  // --- 1. Prospek terbuka
  const prospectTo = new Map<string, HoPerson>();
  const movesProspects: { id: string; customer: string; from: string; to: string; label: string; nilai: number }[] = [];
  customers.forEach((c) => {
    const r = assign.get(c.key);
    if (!r) return;
    const s = sum(r);
    s.customers += 1;
    c.prospects.forEach((p) => {
      prospectTo.set(p.id, r);
      movesProspects.push({ id: p.id, customer: c.name, from: fromSe, to: r.se, label: p.label, nilai: p.nilai });
      s.prospects += 1;
      s.nilai += p.nilai;
    });
  });

  // --- 2. Rencana penjualan: baris dari prospek yang dipindah ikut ke penerima (periode sama).
  const planMoves: { periode: string; to: string; toUserId: string; prospectIds: string[] }[] = [];
  const planWrites: { periode: string; se: string; cabang: string | null; reg: number | null; add: SalesPlanItem[] }[] = [];
  const planRemove: { id: string; keep: SalesPlanItem[] }[] = [];
  L.plans.forEach((pl) => {
    const keep: SalesPlanItem[] = [];
    const byTo = new Map<string, { r: HoPerson; items: SalesPlanItem[] }>();
    pl.items.forEach((it) => {
      const r = it.sourceProspectId ? prospectTo.get(it.sourceProspectId) : undefined;
      if (!r) return keep.push(it);
      if (!byTo.has(r.id)) byTo.set(r.id, { r, items: [] });
      byTo.get(r.id)!.items.push(it);
    });
    if (!byTo.size) return;
    planRemove.push({ id: pl.id, keep });
    byTo.forEach(({ r, items }) => {
      sum(r).plans += items.length;
      planWrites.push({ periode: pl.periode, se: r.se, cabang: r.cabang, reg: null, add: items });
      planMoves.push({ periode: pl.periode, to: r.se, toUserId: r.id, prospectIds: Array.from(new Set(items.map((i) => i.sourceProspectId as string))) });
    });
  });

  // --- 3. Tugas kunjungan yang belum dilaporkan
  const custByProspect = new Map<string, string>();
  customers.forEach((c) => c.prospects.forEach((p) => custByProspect.set(p.id, c.key)));
  const taskMoves: { id: string; fromId: string; fromName: string; fromSe: string; toId: string }[] = [];
  L.tasks.forEach((t) => {
    const key = (t.prospectId && custByProspect.get(t.prospectId)) || customerKey(t.customer);
    const r = assign.get(key);
    if (!r) return;
    sum(r).tasks += 1;
    taskMoves.push({ id: t.id, fromId: L.from.id, fromName: L.from.name, fromSe, toId: r.id });
  });

  // --- 4. Tim Key Account
  const kamMoves: { id: string; peran: 'ketua' | 'anggota'; fromId: string; toId: string }[] = [];
  myKam(L.groups, L.from.id).forEach((k) => {
    const r = kamAssign.get(k.id);
    if (!r) return;
    sum(r).kam += 1;
    kamMoves.push({ id: k.id, peran: k.peran, fromId: L.from.id, toId: r.id });
  });

  // --- 4b. Tugas kunjungan yang diberikan user lama: pemberi tugas diganti penerus.
  const givenMoves: { id: string; fromId: string; fromName: string; fromRole: string; toId: string }[] = [];
  if (givenTo) {
    L.given.forEach((t) => givenMoves.push({ id: t.id, fromId: L.from.id, fromName: L.from.name, fromRole: L.from.role, toId: givenTo.id }));
    sum(givenTo).given = givenMoves.length;
  }

  // --- 5. Target bulan depan s.d. Desember: dibagi sebanding nilai prospek yang diterima.
  const targetMoves: { periode: string; se: string; before: number; after: number; cabang: string; unitUsaha: string }[] = [];
  if (input.targetMode === 'pindah' && fromSe && Array.from(summary.values()).some((s) => s.prospects > 0)) {
    const rs = Array.from(summary.values()).filter((s) => s.se && s.prospects > 0);
    const tot = rs.reduce((a, s) => a + s.nilai, 0);
    const existing = await prisma.seTarget.findMany({ where: { se: { in: rs.map((s) => s.se) }, periode: { in: L.targets.map((t) => t.periode) } } });
    const cur = new Map(existing.map((t) => [`${up(t.se)}|${t.periode}|${t.unitUsaha || 'TS'}`, t.amount]));
    L.targets.forEach((t) => {
      let left = t.amount;
      rs.forEach((s, i) => {
        const share = i === rs.length - 1 ? left : Math.round((tot > 0 ? (t.amount * s.nilai) / tot : t.amount / rs.length) / 1000) * 1000;
        left -= share;
        const before = cur.get(`${s.se}|${t.periode}|${t.unitUsaha}`) || 0;
        targetMoves.push({ periode: t.periode, se: s.se, before, after: before + share, cabang: recips.get(s.userId)?.cabang || t.cabang, unitUsaha: t.unitUsaha });
        s.target += share;
      });
      targetMoves.push({ periode: t.periode, se: fromSe, before: t.amount, after: 0, cabang: t.cabang, unitUsaha: t.unitUsaha });
    });
  }

  // --- Tulis semuanya dalam satu transaksi.
  const regOf = new Map<string, number | null>();
  (await prisma.user.findMany({ where: { id: { in: Array.from(summary.keys()) } }, select: { id: true, reg: true } })).forEach((u) => regOf.set(u.id, u.reg));
  const pause = input.accountAction === 'jeda' && !L.from.pausedAt && L.from.role !== 'admin';
  const reasonText = reasonLabel(input.reason);
  const by = actor.name || actor.username;

  const created = await prisma.$transaction(
    async (tx) => {
      for (const [id, r] of prospectTo) await tx.prospect.update({ where: { id }, data: { se: r.se } });
      for (const pr of planRemove) {
        const d = deriveFromSalesPlanItems(pr.keep as never);
        await tx.salesPlan.update({ where: { id: pr.id }, data: { items: d.items as never, value: d.value } });
      }
      for (const w of planWrites) {
        const ex = await tx.salesPlan.findUnique({ where: { se_periode: { se: w.se, periode: w.periode } } });
        const d = deriveFromSalesPlanItems([...(((ex?.items as unknown as SalesPlanItem[]) || []) as never[]), ...(w.add as never[])]);
        const recip = Array.from(summary.values()).find((s) => s.se === w.se);
        await tx.salesPlan.upsert({
          where: { se_periode: { se: w.se, periode: w.periode } },
          create: { se: w.se, periode: w.periode, cabang: w.cabang, reg: recip ? regOf.get(recip.userId) ?? null : null, items: d.items as never, value: d.value, requestedBy: by },
          update: { items: d.items as never, value: d.value },
        });
      }
      for (const t of taskMoves) {
        const r = recips.get(t.toId)!;
        await tx.visitTask.update({ where: { id: t.id }, data: { assigneeId: r.id, assigneeName: r.name, se: r.se } });
      }
      for (const g of givenMoves) {
        const r = recips.get(g.toId)!;
        await tx.visitTask.update({ where: { id: g.id }, data: { assignedById: r.id, assignedByName: r.name, assignedByRole: r.role } });
      }
      for (const k of kamMoves) {
        const g = await tx.customerGroup.findUnique({ where: { id: k.id }, select: { ketuaId: true, anggotaIds: true } });
        if (!g) continue;
        if (k.peran === 'ketua') await tx.customerGroup.update({ where: { id: k.id }, data: { ketuaId: k.toId } });
        else {
          const ids = (Array.isArray(g.anggotaIds) ? (g.anggotaIds as string[]) : []).filter((x) => x !== k.fromId);
          if (!ids.includes(k.toId) && g.ketuaId !== k.toId) ids.push(k.toId);
          await tx.customerGroup.update({ where: { id: k.id }, data: { anggotaIds: ids } });
        }
      }
      for (const t of targetMoves) {
        await tx.seTarget.upsert({
          where: { se_periode_unitUsaha: { se: t.se, periode: t.periode, unitUsaha: t.unitUsaha } },
          create: { se: t.se, periode: t.periode, cabang: t.cabang, unitUsaha: t.unitUsaha, amount: t.after, updatedBy: by },
          update: { amount: t.after, updatedBy: by },
        });
      }
      if (pause) await tx.user.update({ where: { id: L.from.id }, data: { pausedAt: new Date(), pausedReason: `Serah terima: ${reasonText}`, pausedBy: by } });
      return tx.salesHandover.create({
        data: {
          fromUserId: L.from.id,
          fromSe,
          fromName: L.from.name,
          cabang: up(L.from.cabang) || null,
          reg: L.from.reg,
          reason: input.reason,
          note: (input.note || '').trim().slice(0, 300) || null,
          effectiveDate: input.effectiveDate,
          accountAction: pause ? 'jeda' : 'tetap',
          targetMode: targetMoves.length ? 'pindah' : 'tetap',
          recipients: Array.from(summary.values()) as never,
          moves: { prospects: movesProspects, plans: planMoves, tasks: taskMoves, given: givenMoves, kam: kamMoves, targets: targetMoves, paused: pause } as never,
          byId: actor.id,
          byName: by,
          byRole: actor.role,
        },
      });
    },
    { timeout: 60000, maxWait: 10000 },
  );

  // --- Setelah tersimpan: siarkan, catat, beri tahu.
  const changed = await prisma.prospect.findMany({ where: { id: { in: Array.from(prospectTo.keys()) } } });
  changed.forEach((p) => emitCrmEvent('prospect:updated', p));
  if (planRemove.length || planWrites.length) {
    const plans = await prisma.salesPlan.findMany({ where: { OR: [{ id: { in: planRemove.map((p) => p.id) } }, ...planWrites.map((w) => ({ se: w.se, periode: w.periode }))] } });
    plans.forEach((p) => emitCrmEvent('salesPlan:updated', p));
  }
  [...taskMoves, ...givenMoves].forEach((t) => emitCrmEvent('visitTask:updated', { id: t.id }));
  if (kamMoves.length) (await prisma.customerGroup.findMany({ where: { id: { in: kamMoves.map((k) => k.id) } } })).forEach((g) => emitCrmEvent('customerGroup:updated', g));
  if (targetMoves.length) (await prisma.seTarget.findMany({ where: { OR: targetMoves.map((t) => ({ se: t.se, periode: t.periode })) } })).forEach((t) => emitCrmEvent('seTarget:updated', t));
  if (pause) {
    const u = await prisma.user.findUnique({ where: { id: L.from.id } });
    if (u) emitCrmEvent('user:updated', { id: u.id, pausedAt: u.pausedAt });
    emitCrmEvent('user:paused', { id: L.from.id });
  }

  for (const m of movesProspects) {
    await logActivity({ user: actor, action: 'update', entity: 'prospect', entityId: m.id, summary: `Serah terima SE ${m.from} → ${m.to} (${reasonText})` });
  }
  const recipText = Array.from(summary.values()).map((s) => `${s.se || s.name} (${[s.customers ? `${s.customers} customer, ${s.prospects} prospek` : '', s.kam ? `${s.kam} peran KAM` : '', s.given ? `${s.given} tugas diberikan` : ''].filter(Boolean).join(', ')})`).join(', ');
  await logActivity({
    user: actor,
    action: 'update',
    entity: 'user',
    entityId: L.from.id,
    summary: `Serah terima ${fromSe ? `Sales ${fromSe} (${L.from.name})` : `${L.from.name} (${L.from.role.toUpperCase()})`} → ${recipText} · ${reasonText}, efektif ${input.effectiveDate}${pause ? ' · akun dijeda' : ''}`,
  });

  const recipientsList = Array.from(summary.values());
  for (const s of recipientsList) {
    const names = customers.filter((c) => assign.get(c.key)?.id === s.userId).map((c) => c.name);
    await notify({
      userIds: [s.userId],
      type: 'handover',
      entity: 'handover',
      entityId: created.id,
      title: `Serah terima dari ${fromLabel}: ${[s.customers ? `${s.customers} customer, ${s.prospects} prospek` : '', s.kam ? `${s.kam} peran Key Account` : '', s.given ? `${s.given} tugas kunjungan yang diberikan` : ''].filter(Boolean).join(' · ')}`,
      message: `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` +${names.length - 4}` : ''}${s.kam && s.customers ? ` · ${s.kam} peran Key Account` : ''}${s.given ? ` · laporan ${s.given} tugas kunjungan kini masuk ke Anda` : ''}${s.target ? ` · target bulan depan ikut pindah` : ''} — efektif ${input.effectiveDate}, oleh ${by}.`,
    });
  }
  const cab = up(L.from.cabang);
  const watchers = cab
    ? (await prisma.user.findMany({ where: { role: { in: ['bm', 'salesadmin'] }, cabang: { equals: cab, mode: 'insensitive' }, pausedAt: null }, select: { id: true } })).map((u) => u.id)
    : [];
  await notify({
    userIds: watchers.filter((id) => id !== actor.id && !summary.has(id)),
    type: 'handover',
    entity: 'handover',
    entityId: created.id,
    title: `Serah terima ${fromLabel} → ${recipientsList.map((s) => s.se || s.name).join(', ')}`,
    message: `${reasonText} · ${movesProspects.length} prospek terbuka${kamMoves.length ? `, ${kamMoves.length} peran KAM` : ''}${givenMoves.length ? `, ${givenMoves.length} tugas diberikan` : ''} dipindah · efektif ${input.effectiveDate}, oleh ${by}.`,
  });

  return { handover: toRow(created) };
}

export function toRow(h: any, withMoves = false): SalesHandoverRow {
  return {
    id: h.id,
    fromUserId: h.fromUserId,
    fromSe: h.fromSe,
    fromName: h.fromName,
    cabang: h.cabang,
    reason: h.reason,
    note: h.note,
    effectiveDate: h.effectiveDate,
    accountAction: h.accountAction,
    targetMode: h.targetMode,
    recipients: (h.recipients as HoRecipientSummary[]) || [],
    moves: withMoves ? { prospects: ((h.moves as any)?.prospects || []) } : null,
    byId: h.byId,
    byName: h.byName,
    byRole: h.byRole,
    undoneAt: h.undoneAt ? new Date(h.undoneAt).toISOString() : null,
    undoneBy: h.undoneBy,
    undoNote: h.undoNote,
    createdAt: new Date(h.createdAt).toISOString(),
  };
}

/** Riwayat yang terlihat user: pemroses / Sales lama / penerima, atau dalam cakupan pengelola. */
export async function listHandovers(actor: SafeUser): Promise<SalesHandoverRow[]> {
  const rows = await prisma.salesHandover.findMany({ orderBy: { createdAt: 'desc' }, take: 300 });
  return rows.filter((h) => canSeeHandover(actor, h)).map((h) => toRow(h));
}

export function canSeeHandover(actor: SafeUser, h: any): boolean {
  if (h.byId === actor.id || h.fromUserId === actor.id) return true;
  if (((h.recipients as HoRecipientSummary[]) || []).some((r) => r.userId === actor.id)) return true;
  return canManageUser(actor, { cabang: h.cabang, reg: h.reg });
}

/**
 * Batalkan serah terima (≤ UNDO_DAYS hari): kembalikan yang masih seperti
 * saat dipindah. Yang sudah diubah lagi sesudahnya (mis. prospek dipindah ke
 * SE lain, tugas sudah dilaporkan) dibiarkan dan dihitung sebagai dilewati.
 */
export async function undoHandover(actor: SafeUser, id: string, note: string): Promise<{ handover: SalesHandoverRow; skipped: number } | { error: string; status: number }> {
  const h = await prisma.salesHandover.findUnique({ where: { id } });
  if (!h) return { error: 'Serah terima tidak ditemukan.', status: 404 };
  if (!(h.byId === actor.id || actor.role === 'admin' || canManageUser(actor, { cabang: h.cabang, reg: h.reg }))) return { error: 'Anda tidak berhak membatalkan serah terima ini.', status: 403 };
  if (!canUndoHandover(toRow(h))) return { error: 'Serah terima ini sudah dibatalkan atau lewat batas waktu pembatalan.', status: 400 };
  const mv = (h.moves as any) || {};
  let skipped = 0;
  const by = actor.name || actor.username;
  const touchedProspects: string[] = [];
  const touchedPlans = new Set<string>();

  await prisma.$transaction(
    async (tx) => {
      for (const p of (mv.prospects || []) as { id: string; from: string; to: string }[]) {
        const cur = await tx.prospect.findUnique({ where: { id: p.id }, select: { se: true } });
        if (!cur || up(cur.se) !== up(p.to)) {
          skipped += 1;
          continue;
        }
        await tx.prospect.update({ where: { id: p.id }, data: { se: p.from } });
        touchedProspects.push(p.id);
      }
      for (const pm of (mv.plans || []) as { periode: string; to: string; prospectIds: string[] }[]) {
        const recip = await tx.salesPlan.findUnique({ where: { se_periode: { se: pm.to, periode: pm.periode } } });
        if (!recip) continue;
        const items = (recip.items as unknown as SalesPlanItem[]) || [];
        const back = items.filter((it) => it.sourceProspectId && pm.prospectIds.includes(it.sourceProspectId) && touchedProspects.includes(it.sourceProspectId));
        if (!back.length) continue;
        const stay = items.filter((it) => !back.includes(it));
        const a = deriveFromSalesPlanItems(stay as never);
        await tx.salesPlan.update({ where: { id: recip.id }, data: { items: a.items as never, value: a.value } });
        const orig = await tx.salesPlan.findUnique({ where: { se_periode: { se: h.fromSe, periode: pm.periode } } });
        const b = deriveFromSalesPlanItems([...(((orig?.items as unknown as SalesPlanItem[]) || []) as never[]), ...(back as never[])]);
        const saved = await tx.salesPlan.upsert({
          where: { se_periode: { se: h.fromSe, periode: pm.periode } },
          create: { se: h.fromSe, periode: pm.periode, cabang: h.cabang, reg: h.reg, items: b.items as never, value: b.value, requestedBy: by },
          update: { items: b.items as never, value: b.value },
        });
        touchedPlans.add(recip.id);
        touchedPlans.add(saved.id);
      }
      for (const t of (mv.tasks || []) as { id: string; fromId: string; fromName: string; fromSe: string; toId: string }[]) {
        const cur = await tx.visitTask.findUnique({ where: { id: t.id }, select: { assigneeId: true, status: true } });
        if (!cur || cur.assigneeId !== t.toId || cur.status !== 'ditugaskan') {
          skipped += 1;
          continue;
        }
        await tx.visitTask.update({ where: { id: t.id }, data: { assigneeId: t.fromId, assigneeName: t.fromName, se: t.fromSe } });
      }
      for (const g of (mv.given || []) as { id: string; fromId: string; fromName: string; fromRole: string; toId: string }[]) {
        const cur = await tx.visitTask.findUnique({ where: { id: g.id }, select: { assignedById: true, status: true } });
        if (!cur || cur.assignedById !== g.toId || cur.status !== 'ditugaskan') {
          skipped += 1;
          continue;
        }
        await tx.visitTask.update({ where: { id: g.id }, data: { assignedById: g.fromId, assignedByName: g.fromName, assignedByRole: g.fromRole } });
      }
      for (const k of (mv.kam || []) as { id: string; peran: string; fromId: string; toId: string }[]) {
        const g = await tx.customerGroup.findUnique({ where: { id: k.id }, select: { ketuaId: true, anggotaIds: true } });
        if (!g) continue;
        if (k.peran === 'ketua') {
          if (g.ketuaId === k.toId) await tx.customerGroup.update({ where: { id: k.id }, data: { ketuaId: k.fromId } });
          else skipped += 1;
        } else {
          const ids = (Array.isArray(g.anggotaIds) ? (g.anggotaIds as string[]) : []).filter((x) => x !== k.toId);
          if (!ids.includes(k.fromId)) ids.push(k.fromId);
          await tx.customerGroup.update({ where: { id: k.id }, data: { anggotaIds: ids } });
        }
      }
      for (const t of (mv.targets || []) as { periode: string; se: string; before: number; after: number; unitUsaha?: string }[]) {
        const cur = await tx.seTarget.findUnique({ where: { se_periode_unitUsaha: { se: t.se, periode: t.periode, unitUsaha: t.unitUsaha || 'TS' } } });
        if (!cur || Math.abs(cur.amount - t.after) > 1) {
          skipped += 1;
          continue;
        }
        await tx.seTarget.update({ where: { id: cur.id }, data: { amount: t.before, updatedBy: by } });
      }
      if (mv.paused) {
        const u = await tx.user.findUnique({ where: { id: h.fromUserId }, select: { pausedReason: true, pausedAt: true } });
        if (u?.pausedAt && (u.pausedReason || '').startsWith('Serah terima')) await tx.user.update({ where: { id: h.fromUserId }, data: { pausedAt: null, pausedReason: null, pausedBy: null } });
      }
      await tx.salesHandover.update({ where: { id }, data: { undoneAt: new Date(), undoneBy: by, undoNote: note.slice(0, 300) || null } });
    },
    { timeout: 60000, maxWait: 10000 },
  );

  (await prisma.prospect.findMany({ where: { id: { in: touchedProspects } } })).forEach((p) => emitCrmEvent('prospect:updated', p));
  (await prisma.salesPlan.findMany({ where: { id: { in: Array.from(touchedPlans) } } })).forEach((p) => emitCrmEvent('salesPlan:updated', p));
  ([...(mv.tasks || []), ...(mv.given || [])] as { id: string }[]).forEach((t) => emitCrmEvent('visitTask:updated', { id: t.id }));
  if ((mv.kam || []).length) (await prisma.customerGroup.findMany({ where: { id: { in: (mv.kam as { id: string }[]).map((k) => k.id) } } })).forEach((g) => emitCrmEvent('customerGroup:updated', g));
  if ((mv.targets || []).length) (await prisma.seTarget.findMany({ where: { OR: (mv.targets as { se: string; periode: string }[]).map((t) => ({ se: t.se, periode: t.periode })) } })).forEach((t) => emitCrmEvent('seTarget:updated', t));
  if (mv.paused) emitCrmEvent('user:updated', { id: h.fromUserId, pausedAt: null });

  for (const pid of touchedProspects) {
    await logActivity({ user: actor, action: 'update', entity: 'prospect', entityId: pid, summary: `Serah terima dibatalkan: SE kembali ke ${h.fromSe}` });
  }
  await logActivity({ user: actor, action: 'update', entity: 'user', entityId: h.fromUserId, summary: `Membatalkan serah terima ${h.fromSe || h.fromName}${note ? ` — ${note}` : ''}${skipped ? ` (${skipped} data sudah berubah, dilewati)` : ''}` });
  const recips = ((h.recipients as unknown as HoRecipientSummary[]) || []).map((r) => r.userId);
  await notify({
    userIds: recips.filter((x) => x !== actor.id),
    type: 'handover',
    entity: 'handover',
    entityId: id,
    title: `Serah terima dari ${h.fromSe || h.fromName} dibatalkan`,
    message: `Yang diserahkan kembali ke ${h.fromSe || h.fromName}. Oleh ${by}${note ? ` — ${note}` : ''}.`,
  });
  const fresh = await prisma.salesHandover.findUnique({ where: { id } });
  return { handover: toRow(fresh, true), skipped };
}
