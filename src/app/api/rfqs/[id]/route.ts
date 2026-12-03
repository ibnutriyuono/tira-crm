import { linkFupasOfRfq, resolveRfqProspect } from '@/lib/rfq-prospect';
import { getOpsRules } from '@/lib/ops-escalation';
import { docForRole, normalizeHppItems } from '@/lib/rfq-price';
import { docScopeWhere } from '@/lib/auth';
import { normalizeItemLines } from '@/lib/format';
import { logRfqAnswer } from '@/lib/purchasing-activity';
import { NextResponse } from 'next/server';
import { diffFields, logActivity, RFQ_FIELD_LABELS } from '@/lib/activity';
import { isResponse, mergeRfqItemsPreservingAnswer, requireUser } from '@/lib/api-helpers';
import { canEditPurchasing, canEditRfqAnswer } from '@/lib/auth';
import { docAllowedFor, itemsHaveLine } from '@/lib/doc-lines';
import { prisma } from '@/lib/prisma';
import { emitCrmEvent } from '@/lib/socket';
import { notify, purchasingUserIds, requesterUserIds } from '@/lib/notify';
import type { Prisma } from '@prisma/client';
import type { RfqItem } from '@/lib/types';
import { guard } from '@/lib/permissions-server';

/** Satu RFQ (versi sesuai role) — dipakai client ber-hak saat event socket membawa versi tanpa HPP. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'v');
  if (denied) return denied;
  const { id } = await params;
  const rfq = await prisma.rfq.findFirst({ where: { AND: [{ id }, await docScopeWhere(user)] } });
  if (!rfq) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });
  return NextResponse.json({ rfq: docForRole(rfq, user.role) });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'e');
  if (denied) return denied;
  const { id } = await params;

  const existing = await prisma.rfq.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });
  if (!docAllowedFor(user, existing)) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });

  const body = await req.json().catch(() => null);
  // Same rule as create — an edit must not be able to blank the number out.
  if (body?.noRfq !== undefined && !String(body.noRfq || '').trim()) {
    return NextResponse.json({ error: 'No. RFQ wajib diisi' }, { status: 400 });
  }
  // noRfq unik di database — cek dulu supaya yang muncul pesan yang bisa
  // dipahami, bukan error constraint mentah dari Prisma.
  const nomorBaru = body?.noRfq !== undefined ? String(body.noRfq).trim() : null;
  if (nomorBaru && nomorBaru !== existing.noRfq) {
    const bentrok = await prisma.rfq.findUnique({ where: { noRfq: nomorBaru }, select: { id: true } });
    if (bentrok) {
      return NextResponse.json({ error: `No. RFQ "${nomorBaru}" sudah dipakai RFQ lain.` }, { status: 409 });
    }
  }
  // Menghubungkan RFQ ke prospek (pilih / buat baru) — hanya bila diminta.
  let prospectId = existing.prospectId;
  if (body?.createProspect || (body?.prospectId && body.prospectId !== existing.prospectId)) {
    const linked = await resolveRfqProspect(user, { ...body, cabang: body?.cabang ?? existing.cabang, customer: body?.customer ?? existing.customer, items: Array.isArray(body?.items) ? body.items : existing.items });
    if ('error' in linked) return linked.error;
    prospectId = linked.prospectId;
  }
  // Re-derive the denormalized region whenever the RFQ is repointed at a
  // different prospect, so rm scoping doesn't drift from the source record.
  const repointed = prospectId && prospectId !== existing.prospectId ? await prisma.prospect.findUnique({ where: { id: prospectId }, select: { reg: true, unitUsaha: true } }) : null;
  const reg = repointed ? repointed.reg ?? existing.reg : existing.reg;
  // Unit usaha mengikuti prospek yang dihubungkan.
  const unitUsaha = repointed?.unitUsaha || existing.unitUsaha;

  const rfq = await prisma.rfq.update({
    where: { id },
    data: {
      noRfq: body?.noRfq ?? existing.noRfq,
      tglRfq: body?.tglRfq ?? existing.tglRfq,
      cabang: body?.cabang ?? existing.cabang,
      reg,
      unitUsaha,
      customer: body?.customer ?? existing.customer,
      requestedBy: body?.requestedBy ?? existing.requestedBy,
      prospectId,
      items: Array.isArray(body?.items)
        ? (mergeRfqItemsPreservingAnswer(existing.items as unknown as RfqItem[], normalizeItemLines(body.items)) as unknown as Prisma.InputJsonValue)
        : existing.items ?? undefined,
      catatan: body?.catatan ?? existing.catatan,
      status: body?.markSent ? 'Terkirim' : body?.status ?? existing.status,
      // Stamp only the first send, so re-saving a sent RFQ keeps the original date.
      ...(body?.markSent && !existing.sentToPurchasingAt ? { sentToPurchasingAt: new Date() } : {}),
    },
  });

  emitCrmEvent('rfq:updated', rfq);
  if (rfq.prospectId && rfq.prospectId !== existing.prospectId) await linkFupasOfRfq(rfq.id, rfq.prospectId);
  await logActivity({
    user,
    action: 'update',
    entity: 'rfq',
    entityId: rfq.id,
    summary: `Mengubah RFQ ${rfq.noRfq || '(tanpa nomor)'} untuk "${rfq.customer || '-'}"`,
    changes: diffFields(existing, rfq, RFQ_FIELD_LABELS),
  });
  // Draft -> Terkirim lewat "Kirim ke Purchasing" — sama pentingnya bagi
  // Purchasing dengan RFQ yang langsung dibuat dalam keadaan terkirim
  // (ditangani di POST), jadi dicek di sini juga.
  if (existing.status !== 'Terkirim' && rfq.status === 'Terkirim') {
    await notify({
      userIds: await purchasingUserIds(rfq.items, rfq.unitUsaha),
      type: 'rfq_new',
      entity: 'rfq',
      entityId: rfq.id,
      title: 'RFQ baru masuk',
      message: `${rfq.noRfq || '(tanpa nomor)'} dari ${rfq.cabang || '-'} — ${rfq.customer || '-'}`,
    });
  }
  return NextResponse.json({ rfq: docForRole(rfq, user.role) });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'e');
  if (denied) return denied;
  const { id } = await params;
  const body = await req.json().catch(() => null);

  // PIC Line 05 may act only on RFQs holding a Line 05 item; to them any
  // other RFQ does not exist.
  const existing = await prisma.rfq.findUnique({ where: { id }, select: { items: true, unitUsaha: true } });
  if (!existing) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });
  if (!docAllowedFor(user, existing)) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });

  // Opening the detail is what moves an RFQ to stage 2 "Diterima". Stamped once
  // and only for Purchasing/Admin — a Sales user peeking at their own document
  // must not make it look like Purchasing picked it up.
  if (body?.action === 'mark-opened') {
    if (!canEditPurchasing(user)) return NextResponse.json({ ok: false }, { status: 403 });
    const prev = await prisma.rfq.findUnique({ where: { id }, select: { openedByPurchasingAt: true } });
    if (!prev) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });
    if (prev.openedByPurchasingAt) return NextResponse.json({ ok: true });
    const rfq = await prisma.rfq.update({ where: { id }, data: { openedByPurchasingAt: new Date(), openedById: user.id, openedByName: user.name } });
    emitCrmEvent('rfq:updated', rfq);
    return NextResponse.json({ rfq: docForRole(rfq, user.role) });
  }

  // "No Quote" — the one Purchasing stage that is set by hand.
  if (typeof body?.noQuote === 'boolean') {
    if (!canEditPurchasing(user)) {
      return NextResponse.json({ error: 'Hanya Purchasing dan Admin yang dapat menandai No Quote.' }, { status: 403 });
    }
    const rfq = await prisma.rfq.update({ where: { id }, data: { noQuote: body.noQuote } });
    emitCrmEvent('rfq:updated', rfq);
    await logActivity({
      user,
      action: 'status_change',
      entity: 'rfq',
      entityId: id,
      summary: `${body.noQuote ? 'Menandai' : 'Membatalkan tanda'} No Quote pada RFQ ${rfq.noRfq || '(tanpa nomor)'}`,
    });
    return NextResponse.json({ rfq: docForRole(rfq, user.role) });
  }

  // Purchasing fills the per-material answer onto the RFQ's items and sends it back
  // to Sales. Gated by canEditRfqAnswer (purchasing, admin, gm).
  if (body?.action === 'answer' || body?.action === 'send-jawaban') {
    if (!canEditRfqAnswer(user, existing.items, existing.unitUsaha)) {
      return NextResponse.json({ error: 'Anda tidak berhak mengisi jawaban RFQ.' }, { status: 403 });
    }
    const prev = await prisma.rfq.findUnique({ where: { id } });
    if (!prev) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });

    // HPP × kurs ÷ (1 − margin%) → harga jual dihitung ulang di server (lib/rfq-price.ts).
    const items = Array.isArray(body?.items) ? normalizeHppItems(normalizeItemLines(body.items as RfqItem[]), (await getOpsRules()).stockMarginPct) : ((prev.items as unknown as RfqItem[]) ?? []);

    if (body.action === 'send-jawaban') {
      // An answer counts as given once a material is resolved either way —
      // priced, or explicitly unquotable. Demanding a price outright would
      // block the legitimate "nothing can be quoted" reply.
      const resolved = items.some((it: RfqItem) => Number(it.hargaPurchasing) > 0 || it.noQuote);
      if (!resolved) {
        return NextResponse.json(
          { error: 'Isi minimal satu Harga, atau tandai material sebagai No Quote, sebelum mengirim jawaban RFQ.' },
          { status: 400 },
        );
      }
    }

    const rfq = await prisma.rfq.update({
      where: { id },
      data: {
        items: items as unknown as Prisma.InputJsonValue,
        ...(typeof body.purchNotes === 'string' ? { purchNotes: body.purchNotes } : {}),
        ...(typeof body.purchJawaban === 'string' ? { purchJawaban: body.purchJawaban } : {}),
        ...(body.action === 'send-jawaban' ? { jawabanRfqDikirim: true, jawabanRfqAt: new Date() } : {}),
        // PIC penjawab: pengirim jawaban, atau yang pertama mengisi harga / COO.
        ...(body.action === 'send-jawaban' || (!prev.jawabanByName && items.some((it: RfqItem) => it.hargaPurchasing || it.coo))
          ? { jawabanById: user.id, jawabanByName: user.name }
          : {}),
      },
    });
    emitCrmEvent('rfq:updated', rfq);
    await logActivity({
      user,
      action: body.action === 'send-jawaban' ? 'status_change' : 'update',
      entity: 'rfq',
      entityId: rfq.id,
      summary:
        body.action === 'send-jawaban'
          ? `Mengirim jawaban RFQ ${rfq.noRfq || '(tanpa nomor)'} ke Sales`
          : `Mengisi jawaban Purchasing pada RFQ ${rfq.noRfq || '(tanpa nomor)'}`,
    });
    if (body.action === 'send-jawaban') {
      await logRfqAnswer(user, rfq);
      await notify({
        userIds: await requesterUserIds(rfq.requestedBy),
        type: 'rfq_answered',
        entity: 'rfq',
        entityId: rfq.id,
        title: 'Purchasing menjawab RFQ',
        message: `${rfq.noRfq || '(tanpa nomor)'} untuk "${rfq.customer || '-'}" sudah dijawab`,
      });
    }
    return NextResponse.json({ rfq: docForRole(rfq, user.role) });
  }

  // Purchasing-side status ladder, gated separately from the sales status.
  if (typeof body?.purchStatus === 'number') {
    if (!canEditPurchasing(user)) {
      return NextResponse.json({ error: 'Hanya Purchasing dan Admin yang dapat mengubah status pembelian.' }, { status: 403 });
    }
    const prev = await prisma.rfq.findUnique({ where: { id } });
    const rfq = await prisma.rfq.update({ where: { id }, data: { purchStatus: body.purchStatus } });
    emitCrmEvent('rfq:updated', rfq);
    await logActivity({
      user,
      action: 'status_change',
      entity: 'rfq',
      entityId: rfq.id,
      summary: `Mengubah status pembelian RFQ ${rfq.noRfq || '(tanpa nomor)'}`,
      changes: prev ? diffFields(prev, rfq, RFQ_FIELD_LABELS) : null,
    });
    return NextResponse.json({ rfq: docForRole(rfq, user.role) });
  }

  if (typeof body?.status !== 'string') return NextResponse.json({ error: 'Tidak ada perubahan' }, { status: 400 });

  const before = await prisma.rfq.findUnique({ where: { id } });
  const rfq = await prisma.rfq.update({ where: { id }, data: { status: body.status } });
  emitCrmEvent('rfq:updated', rfq);
  await logActivity({
    user,
    action: 'status_change',
    entity: 'rfq',
    entityId: rfq.id,
    summary: `Mengubah status RFQ ${rfq.noRfq || '(tanpa nomor)'} dari "${before?.status ?? '-'}" ke "${rfq.status}"`,
    changes: before ? diffFields(before, rfq, RFQ_FIELD_LABELS) : null,
  });
  if (before?.status !== 'Selesai' && rfq.status === 'Selesai') {
    await notify({
      userIds: await requesterUserIds(rfq.requestedBy),
      type: 'rfq_done',
      entity: 'rfq',
      entityId: rfq.id,
      title: 'RFQ ditandai Selesai',
      message: `${rfq.noRfq || '(tanpa nomor)'} untuk "${rfq.customer || '-'}"`,
    });
  }
  return NextResponse.json({ rfq: docForRole(rfq, user.role) });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'd');
  if (denied) return denied;
  const { id } = await params;

  const existing = await prisma.rfq.findUnique({ where: { id } });
  if (!docAllowedFor(user, existing)) return NextResponse.json({ error: 'RFQ tidak ditemukan' }, { status: 404 });
  await prisma.rfq.delete({ where: { id } });
  emitCrmEvent('rfq:deleted', { id });
  await logActivity({
    user,
    action: 'delete',
    entity: 'rfq',
    entityId: id,
    summary: `Menghapus RFQ ${existing?.noRfq || '(tanpa nomor)'} untuk "${existing?.customer || '-'}"`,
  });
  return NextResponse.json({ ok: true });
}
