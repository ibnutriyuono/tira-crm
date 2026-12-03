import { NextResponse } from 'next/server';
import { resolveProspectUnit } from '@/lib/units-server';
import { loseDateProblem, resolveTglLose } from '@/lib/lose-date';
import { closeIssuesOnLose } from '@/lib/issues-server';
import { ensureCustomerFromProspect } from '@/lib/customer-sync';
import { syncFollowUpPlan } from '@/lib/followup-activity';
import { diffFields, logActivity, PROSPECT_FIELD_LABELS } from '@/lib/activity';
import { recordDuplicateAck } from '@/lib/prospect-duplicates-server';
import { invalidateMaterialLexicon } from '@/lib/material-lexicon-server';
import { cleanFaktor, cleanLevel, type QcdInput } from '@/lib/qcd';
import { carryItemTracking, deriveFromMaterials, ensureItemIds, requireQcdOnClose, isResponse, requireNoPoOnMoveToPo, requireUser, resolveProspectScope } from '@/lib/api-helpers';
import { STATUS_META } from '@/lib/constants';
import { canDeleteProspect } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { logMaterialRevision, logPenawaranSent } from '@/lib/item-events';
import { assertProspectInScope as assertInScope } from '@/lib/prospect-access';
import { emitCrmEvent } from '@/lib/socket';
import type { Material, Prospect } from '@/lib/types';
import { resolveFaktur } from '@/lib/faktur';
import { canSetFaktur } from '@/lib/roles';
import { notifyAdminTask } from '@/lib/admin-sales-server';
import { guard } from '@/lib/permissions-server';
import { notifyLeadProgress, stampLeadMilestones } from '@/lib/leads-server';
import { followUpDateProblem, followUpRequiredOnMove } from '@/lib/followup-rule';

/** The record's QCD as it will be after this request: request values win, existing ones fill the gaps. */
function mergeQcd(existing: Record<string, unknown> | null | undefined, body: Record<string, unknown> | null): QcdInput {
  const pick = (k: string) => (body && Object.prototype.hasOwnProperty.call(body, k) ? body[k] : existing?.[k]);
  return { qcdQualityLevel: pick('qcdQualityLevel'), qcdCostLevel: pick('qcdCostLevel'), qcdDeliveryLevel: pick('qcdDeliveryLevel'), qcdFaktor: pick('qcdFaktor'), qcdKompetitor: pick('qcdKompetitor') };
}

const statusLabel = (v: unknown) => STATUS_META[Number(v)]?.label ?? String(v);

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'prospek', 'e');
  if (denied) return denied;
  const { id } = await params;

  const scoped = await assertInScope(user, id);
  if (scoped.error) return scoped.error;

  const body = await req.json().catch(() => null);
  const customer = String(body?.customer || '').trim();
  if (!customer) return NextResponse.json({ error: 'Nama customer wajib diisi' }, { status: 400 });

  const materials: Material[] = Array.isArray(body?.materials) ? body.materials : [];
  if (!materials.some((m) => (m.uraian || '').trim())) {
    return NextResponse.json({ error: 'Isi minimal satu uraian material' }, { status: 400 });
  }
  const derived = deriveFromMaterials(materials);
  carryItemTracking(scoped.existing.materials, derived.materials);

  const status = Number(body?.status) || 0;
  const noPo = String(body?.noPo || '').trim();
  const poErr = requireNoPoOnMoveToPo(Number(scoped.existing.status), status, noPo);
  if (poErr) return poErr;
  const qcdErr = requireQcdOnClose(Number(scoped.existing.status), status, mergeQcd(scoped.existing, body));
  if (qcdErr) return qcdErr;
  // Pindah ke tahap pipeline aktif -> jadwal follow-up wajib (lib/followup-rule.ts).
  const fuGiven = !!body && Object.prototype.hasOwnProperty.call(body, 'followUpAt');
  if (followUpRequiredOnMove(Number(scoped.existing.status), status)) {
    const fuErr = followUpDateProblem(body?.followUpAt);
    if (fuErr) return NextResponse.json({ error: fuErr }, { status: 400 });
  }

  // Tanggal Lose Order: wajib sah saat diisi untuk prospek Lose (lib/lose-date.ts).
  const tglLose = resolveTglLose(Number(scoped.existing.status), status, body?.tglLose, scoped.existing.tglLose);
  if (status === 6 && String(body?.tglLose ?? '').trim()) {
    const loseErr = loseDateProblem(body.tglLose, body?.tglPenawaran ?? scoped.existing.tglPenawaran);
    if (loseErr && body.tglLose !== scoped.existing.tglLose) return NextResponse.json({ error: loseErr }, { status: 400 });
  }

  // Locked scope fields come from the account, not the request — see
  // api-helpers.ts#prospectScopeLocks.
  const { reg, cabang, se } = await resolveProspectScope(user, body);
  const ru = await resolveProspectUnit(user, body?.unitUsaha, cabang, scoped.existing.unitUsaha);
  if ('error' in ru) return NextResponse.json({ error: ru.error }, { status: 400 });
  const unitChanged = ru.unit !== (scoped.existing.unitUsaha || 'TS');

  const prospect = await prisma.prospect.update({
    where: { id },
    data: {
      unitUsaha: ru.unit,
      reg,
      cabang,
      se,
      customer,
      phone: String(body?.phone || '').trim(),
      tglPenawaran: body?.tglPenawaran || null,
      noPo: noPo || null,
      tglPO: body?.tglPO || null,
      tglDelivery: body?.tglDelivery || null,
      ...derived,
      kondisiStock: String(body?.kondisiStock || '').trim(),
      keterangan: String(body?.keterangan || '').trim(),
      status,
      ...(tglLose !== undefined ? { tglLose } : {}),
      penawaranTerkirim: !!body?.penawaranTerkirim,
      ...resolveFaktur(user.role, body, scoped.existing),
      qcdQuality: body?.qcdQuality ?? undefined,
      qcdCost: body?.qcdCost ?? undefined,
      qcdDelivery: body?.qcdDelivery ?? undefined,
      qcdKompetitor: body?.qcdKompetitor ?? undefined,
      qcdCatatan: body?.qcdCatatan ?? undefined,
      qcdQualityLevel: body?.qcdQualityLevel !== undefined ? cleanLevel(body.qcdQualityLevel) : undefined,
      qcdCostLevel: body?.qcdCostLevel !== undefined ? cleanLevel(body.qcdCostLevel) : undefined,
      qcdDeliveryLevel: body?.qcdDeliveryLevel !== undefined ? cleanLevel(body.qcdDeliveryLevel) : undefined,
      qcdFaktor: body?.qcdFaktor !== undefined ? cleanFaktor(body.qcdFaktor) : undefined,
      ...(fuGiven ? { followUpAt: String(body.followUpAt || '').trim() || null, followUpNote: String(body?.followUpNote || '').trim() || null } : {}),
    },
  });

  emitCrmEvent('prospect:updated', prospect);
  // Unit usaha pindah: RFQ / FUP A prospek ini ikut pindah unit (dan penanganannya).
  if (unitChanged) {
    const [rfqs, fupas] = await Promise.all([
      prisma.rfq.findMany({ where: { prospectId: id }, select: { id: true } }),
      prisma.fupa.findMany({ where: { prospectId: id }, select: { id: true } }),
    ]);
    for (const r of rfqs) emitCrmEvent('rfq:updated', await prisma.rfq.update({ where: { id: r.id }, data: { unitUsaha: ru.unit } }));
    for (const f of fupas) emitCrmEvent('fupa:updated', await prisma.fupa.update({ where: { id: f.id }, data: { unitUsaha: ru.unit } }));
  }
  if (Number(prospect.status) === 6 && Number(scoped.existing.status) !== 6) await closeIssuesOnLose(prospect as never, user);
  // Lead dari Marketing: Sales ditunjuk / status berubah -> beri tahu pembuatnya.
  await notifyLeadProgress(user, scoped.existing, prospect);
  await stampLeadMilestones(prospect);
  if (fuGiven) {
    try {
      await syncFollowUpPlan(user, prospect);
    } catch (err) {
      console.error('[follow-up] gagal sinkron rencana aktivitas', err);
    }
  }
  // Riwayat item: penawaran baru dikirim, atau material diubah sesudahnya.
  if (!scoped.existing.penawaranTerkirim && prospect.penawaranTerkirim) {
    await logPenawaranSent(user, prospect.id, prospect.materials, prospect.tglPenawaran);
  } else if (scoped.existing.penawaranTerkirim) {
    await logMaterialRevision(user, prospect.id, scoped.existing.materials, prospect.materials);
  }
  // Customer typed in Edit Prospek -> Kelola Customer (created / phone filled).
  await ensureCustomerFromProspect(user, prospect);
  await logActivity({
    user,
    action: 'update',
    entity: 'prospect',
    entityId: prospect.id,
    summary: `Mengubah prospek "${prospect.customer}"${user.role === 'salesadmin' && prospect.se ? ` atas nama SE ${prospect.se}` : ''}`,
    changes: diffFields(scoped.existing, prospect, PROSPECT_FIELD_LABELS),
  });
  await notifyAdminTask(user, scoped.existing, prospect);
  await recordDuplicateAck(user, body, prospect as unknown as Prospect);
  invalidateMaterialLexicon();
  return NextResponse.json({ prospect });
}

// Partial update — used for lightweight mutations that shouldn't require the
// full form payload: kanban drag status change, QCD popup save, phone edit
// from the follow-up modal, and "mark quotation sent".
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'prospek', 'e');
  if (denied) return denied;
  const { id } = await params;

  const scoped = await assertInScope(user, id);
  if (scoped.error) return scoped.error;

  const body = await req.json().catch(() => null);
  const data: Record<string, unknown> = {};
  const allowed = ['status', 'noPo', 'penawaranTerkirim', 'terfaktur', 'tglFaktur', 'noFaktur', 'phone', 'qcdQuality', 'qcdCost', 'qcdDelivery', 'qcdKompetitor', 'qcdCatatan', 'qcdQualityLevel', 'qcdCostLevel', 'qcdDeliveryLevel', 'qcdFaktor', 'followUpAt', 'followUpNote', 'tglLose'];
  for (const key of allowed) {
    if (body && Object.prototype.hasOwnProperty.call(body, key)) data[key] = body[key];
  }
  if (Object.keys(data).length === 0) return NextResponse.json({ error: 'Tidak ada perubahan' }, { status: 400 });
  if ('terfaktur' in data || 'tglFaktur' in data || 'noFaktur' in data) {
    if (!canSetFaktur(user.role)) return NextResponse.json({ error: 'Status faktur diisi oleh Admin Sales / BM.' }, { status: 403 });
    Object.assign(data, resolveFaktur(user.role, data, scoped.existing));
  }

  // Aging measures time without progress, so the clock only resets on a real
  // status move — not when a note or phone number is edited.
  if ('status' in data && Number(data.status) !== Number(scoped.existing?.status)) {
    data.statusChangedAt = new Date();
  }

  // Same PO gate as the full form (POST/PUT), applied here too since this is
  // exactly the endpoint the Kanban drag and the inline status dropdown use
  // to move status without going through the form at all — a partial PATCH
  // is the one path a "wajib" rule at the form level alone wouldn't cover.
  // Only checked when `status` is actually part of THIS request and is
  // really changing (mirrors the aging-clock check just above), so editing
  // an unrelated field on an old record already sitting at 4/5 without a
  // noPo on file is never blocked by this.
  if ('status' in data) {
    const nextNoPo = 'noPo' in data ? data.noPo : scoped.existing?.noPo;
    const poErr = requireNoPoOnMoveToPo(Number(scoped.existing?.status), Number(data.status), nextNoPo);
    if (poErr) return poErr;
    const qcdErr = requireQcdOnClose(Number(scoped.existing?.status), Number(data.status), mergeQcd(scoped.existing, data));
    if (qcdErr) return qcdErr;
    if (followUpRequiredOnMove(Number(scoped.existing?.status), Number(data.status))) {
      const fuErr = followUpDateProblem(data.followUpAt);
      if (fuErr) return NextResponse.json({ error: fuErr }, { status: 400 });
    }
  }
  // Tanggal Lose Order: diisi / dikoreksi untuk prospek Lose; dikosongkan saat keluar dari Lose.
  {
    const nextStatus = 'status' in data ? Number(data.status) : Number(scoped.existing.status);
    const given = 'tglLose' in data ? String(data.tglLose ?? '').trim() : '';
    if (nextStatus === 6 && given && given !== scoped.existing.tglLose) {
      const loseErr = loseDateProblem(given, scoped.existing.tglPenawaran);
      if (loseErr) return NextResponse.json({ error: loseErr }, { status: 400 });
    }
    const resolved = resolveTglLose(Number(scoped.existing.status), nextStatus, given, scoped.existing.tglLose);
    delete data.tglLose;
    if (resolved !== undefined) data.tglLose = resolved;
  }
  if (typeof data.followUpAt === 'string') data.followUpAt = data.followUpAt.trim() || null;
  if (typeof data.followUpNote === 'string') data.followUpNote = data.followUpNote.trim() || null;
  for (const k of ['qcdQualityLevel', 'qcdCostLevel', 'qcdDeliveryLevel'] as const) if (k in data) data[k] = cleanLevel(data[k]);
  if ('qcdFaktor' in data) data.qcdFaktor = cleanFaktor(data.qcdFaktor);
  if (typeof data.noPo === 'string') data.noPo = data.noPo.trim() || null;

  // "Penawaran terkirim": snapshot the offered qty per item (rows get their ids first).
  const sentNow = data.penawaranTerkirim === true && !scoped.existing.penawaranTerkirim;
  if (sentNow) {
    const withIds = ensureItemIds(scoped.existing.materials);
    if (withIds) data.materials = withIds;
  }

  const prospect = await prisma.prospect.update({ where: { id }, data });
  emitCrmEvent('prospect:updated', prospect);
  if (Number(prospect.status) === 6 && Number(scoped.existing.status) !== 6) await closeIssuesOnLose(prospect as never, user);
  // Lead dari Marketing: Sales ditunjuk / status berubah -> beri tahu pembuatnya.
  await notifyLeadProgress(user, scoped.existing, prospect);
  await stampLeadMilestones(prospect);
  await notifyAdminTask(user, scoped.existing, prospect);
  if (sentNow) await logPenawaranSent(user, prospect.id, prospect.materials, prospect.tglPenawaran);

  // Follow-up schedule changed: keep its "rencana" row in Aktivitas Harian in
  // step. Best-effort -- the schedule itself is already saved.
  if ('followUpAt' in data || 'followUpNote' in data) {
    try {
      await syncFollowUpPlan(user, prospect);
    } catch (err) {
      console.error('[follow-up] gagal sinkron rencana aktivitas', err);
    }
  }

  // A bare status flip is the kanban drag (or the inline status dropdown), and
  // it's the single most useful thing to see in the audit trail — give it its
  // own action and a summary that names both ends of the move.
  const changes = diffFields(scoped.existing, prospect, PROSPECT_FIELD_LABELS);
  const movedStatus = changes?.status;
  await logActivity({
    user,
    action: movedStatus ? 'status_change' : 'update',
    entity: 'prospect',
    entityId: prospect.id,
    summary: movedStatus
      ? `Memindahkan prospek "${prospect.customer}" dari "${statusLabel(movedStatus.from)}" ke "${statusLabel(movedStatus.to)}"${'followUpAt' in data && prospect.followUpAt ? ` · follow-up ${prospect.followUpAt}` : ''}`
      : changes?.penawaranTerkirim
        ? `Menandai penawaran prospek "${prospect.customer}" sebagai ${prospect.penawaranTerkirim ? 'Terkirim' : 'Pending'}`
        : changes?.followUpAt
          ? `Menjadwalkan follow-up prospek "${prospect.customer}" pada ${prospect.followUpAt || '-'}`
          : `Mengubah prospek "${prospect.customer}"`,
    changes,
  });
  return NextResponse.json({ prospect });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'prospek', 'd');
  if (denied) return denied;
  if (!canDeleteProspect(user)) {
    return NextResponse.json({ error: 'Hanya role GM dan Admin yang dapat menghapus prospek.' }, { status: 403 });
  }
  const { id } = await params;

  const scoped = await assertInScope(user, id);
  if (scoped.error) return scoped.error;

  await prisma.prospect.delete({ where: { id } });
  await prisma.prospectItemEvent.deleteMany({ where: { prospectId: id } }).catch(() => undefined);
  emitCrmEvent('prospect:deleted', { id });
  await logActivity({
    user,
    action: 'delete',
    entity: 'prospect',
    entityId: id,
    summary: `Menghapus prospek "${scoped.existing.customer}"`,
  });
  return NextResponse.json({ ok: true });
}
