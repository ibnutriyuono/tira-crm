import { nextFupaNo } from '@/lib/fupa-number';
import { docForRole } from '@/lib/rfq-price';
import { normalizeItemLines } from '@/lib/format';
import type { Prisma } from '@prisma/client';
import { logFupaAnswer } from '@/lib/purchasing-activity';
import { NextResponse } from 'next/server';
import { diffFields, FUPA_FIELD_LABELS, logActivity } from '@/lib/activity';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { canEditPurchasing, docScopeWhere } from '@/lib/auth';
import { itemsHaveLine } from '@/lib/doc-lines';
import { prisma } from '@/lib/prisma';
import { notifyFupaSubmitted } from '@/lib/fupa-notify';
import { emitCrmEvent } from '@/lib/socket';
import { notify, purchasingUserIds, requesterUserIds } from '@/lib/notify';
import { guard } from '@/lib/permissions-server';
import { fupaDiscountStatus } from '@/lib/margin-server';
import { MARGIN_LEVEL_LABEL } from '@/lib/margin-tier';
import { canDeleteFupa } from '@/lib/roles';

/** Satu FUP A (versi sesuai role) — untuk client ber-hak saat event socket membawa versi tanpa catatan internal. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'v');
  if (denied) return denied;
  const { id } = await params;
  const fupa = await prisma.fupa.findFirst({ where: { AND: [{ id }, await docScopeWhere(user, { table: 'fupa' })] } });
  if (!fupa) return NextResponse.json({ error: 'FUP A tidak ditemukan' }, { status: 404 });
  return NextResponse.json({ fupa: docForRole(fupa, user.role) });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'e');
  if (denied) return denied;
  const { id } = await params;

  const existing = await prisma.fupa.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: 'FUP A tidak ditemukan' }, { status: 404 });
  if (user.role === 'purchasing05' && !itemsHaveLine(existing.items)) return NextResponse.json({ error: 'FUP A tidak ditemukan' }, { status: 404 });

  const body = await req.json().catch(() => null);
  // Diskon harga PO di atas batas Sales perlu persetujuan (BM / GM / VP) sebelum ke Purchasing.
  if ((body?.markSent || body?.status === 'Terkirim') && existing.status !== 'Terkirim' && existing.prospectId) {
    const disc = await fupaDiscountStatus(user, existing.prospectId);
    if (disc?.needs) return NextResponse.json({ error: `Harga PO ada diskon ${disc.maxDiscount ?? '-'}% dari harga jual Purchasing / saran stok — perlu persetujuan ${MARGIN_LEVEL_LABEL[disc.level || 'vp']} sebelum dikirim ke Purchasing.`, discount: true }, { status: 409 });
  }
  const fupa = await prisma.fupa.update({
    where: { id },
    data: {
      noFupa: String(body?.noFupa ?? existing.noFupa ?? '').trim() || (await nextFupaNo(body?.cabang ?? existing.cabang, body?.tglFupa ?? existing.tglFupa)),
      tglFupa: body?.tglFupa ?? existing.tglFupa,
      cabang: body?.cabang ?? existing.cabang,
      customer: body?.customer ?? existing.customer,
      catatan: body?.catatan ?? existing.catatan,
      items: Array.isArray(body?.items) ? (normalizeItemLines(body.items) as unknown as Prisma.InputJsonValue) : existing.items ?? undefined,
      status: body?.markSent ? 'Terkirim' : body?.status ?? existing.status,
      // First hand-off only, so re-sending doesn't reset the original stamp.
      ...(body?.markSent && !existing.sentToPurchasingAt ? { sentToPurchasingAt: new Date() } : {}),
    },
  });

  emitCrmEvent('fupa:updated', fupa);
  await logActivity({
    user,
    action: 'update',
    entity: 'fupa',
    entityId: fupa.id,
    summary: `Mengubah FUP A ${fupa.noFupa || '(tanpa nomor)'} untuk "${fupa.customer || '-'}"`,
    changes: diffFields(existing, fupa, FUPA_FIELD_LABELS),
  });
  if (existing.status !== 'Terkirim' && fupa.status === 'Terkirim') {
    await notifyFupaSubmitted(user, fupa);
    await notify({
      userIds: await purchasingUserIds(fupa.items),
      type: 'fupa_new',
      entity: 'fupa',
      entityId: fupa.id,
      title: 'FUP A baru masuk',
      message: `${fupa.noFupa || '(tanpa nomor)'} dari ${fupa.cabang || '-'} — ${fupa.customer || '-'}`,
    });
  }
  return NextResponse.json({ fupa: docForRole(fupa, user.role) });
}

/** Purchasing-side status moves (the PSTATUS ladder). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'e');
  if (denied) return denied;
  const { id } = await params;
  const body = await req.json().catch(() => null);

  const existing = await prisma.fupa.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: 'FUP A tidak ditemukan' }, { status: 404 });
  if (user.role === 'purchasing05' && !itemsHaveLine(existing.items)) return NextResponse.json({ error: 'FUP A tidak ditemukan' }, { status: 404 });

  // Opening the detail is what moves a FUP A to stage 2 "Diterima" — stamped
  // once, and only for Purchasing/Admin.
  if (body?.action === 'mark-opened') {
    if (!canEditPurchasing(user)) return NextResponse.json({ ok: false }, { status: 403 });
    if (existing.openedByPurchasingAt) return NextResponse.json({ ok: true });
    const fupa = await prisma.fupa.update({ where: { id }, data: { openedByPurchasingAt: new Date(), openedById: user.id, openedByName: user.name } });
    emitCrmEvent('fupa:updated', fupa);
    return NextResponse.json({ fupa: docForRole(fupa, user.role) });
  }

  // "No Quote" — the one Purchasing stage that is set by hand.
  if (typeof body?.noQuote === 'boolean') {
    if (!canEditPurchasing(user)) {
      return NextResponse.json({ error: 'Hanya Purchasing dan Admin yang dapat menandai No Quote.' }, { status: 403 });
    }
    const fupa = await prisma.fupa.update({ where: { id }, data: { noQuote: body.noQuote } });
    emitCrmEvent('fupa:updated', fupa);
    await logActivity({
      user,
      action: 'status_change',
      entity: 'fupa',
      entityId: id,
      summary: `${body.noQuote ? 'Menandai' : 'Membatalkan tanda'} No Quote pada FUP A ${fupa.noFupa || '(tanpa nomor)'}`,
    });
    return NextResponse.json({ fupa: docForRole(fupa, user.role) });
  }

  if (typeof body?.purchStatus === 'number') {
    if (!canEditPurchasing(user)) {
      return NextResponse.json({ error: 'Hanya Purchasing dan Admin yang dapat mengubah status pembelian.' }, { status: 403 });
    }
    const fupa = await prisma.fupa.update({ where: { id }, data: { purchStatus: body.purchStatus } });
    emitCrmEvent('fupa:updated', fupa);
    await logActivity({
      user,
      action: 'status_change',
      entity: 'fupa',
      entityId: id,
      summary: `Mengubah status pembelian FUP A ${fupa.noFupa || '(tanpa nomor)'}`,
      changes: diffFields(existing, fupa, FUPA_FIELD_LABELS),
    });
    return NextResponse.json({ fupa: docForRole(fupa, user.role) });
  }

  if (typeof body?.purchNotes === 'string' || typeof body?.purchJawaban === 'string') {
    if (!canEditPurchasing(user)) {
      return NextResponse.json({ error: 'Hanya Purchasing dan Admin yang dapat mengisi catatan pembelian.' }, { status: 403 });
    }
    // FUP A has no Harga/COO columns to key an "answered" signal off the way Rfq
    // does, so the written reply is the trigger. Stamped once, on the first
    // non-empty save — later edits refine the same answer, they aren't new ones.
    const answering = typeof body.purchJawaban === 'string' && body.purchJawaban.trim() !== '' && !existing.jawabanFupaDikirim;
    const fupa = await prisma.fupa.update({
      where: { id },
      data: {
        ...(typeof body.purchNotes === 'string' ? { purchNotes: body.purchNotes } : {}),
        ...(typeof body.purchJawaban === 'string' ? { purchJawaban: body.purchJawaban } : {}),
        ...(answering ? { jawabanFupaDikirim: true, jawabanFupaAt: new Date(), jawabanById: user.id, jawabanByName: user.name } : {}),
      },
    });
    emitCrmEvent('fupa:updated', fupa);
    await logActivity({
      user,
      action: 'update',
      entity: 'fupa',
      entityId: id,
      summary: `Mengisi catatan/jawaban Purchasing pada FUP A ${fupa.noFupa || '(tanpa nomor)'}`,
    });
    // Jawaban (bukan sekadar catatan internal) masuk Aktivitas Harian Purchasing.
    if (typeof body.purchJawaban === 'string' && body.purchJawaban.trim() && body.purchJawaban.trim() !== (existing.purchJawaban || '').trim()) {
      await logFupaAnswer(user, fupa);
    }
    if (answering) {
      await notify({
        userIds: await requesterUserIds(fupa.requestedBy),
        type: 'fupa_answered',
        entity: 'fupa',
        entityId: fupa.id,
        title: 'Purchasing menjawab FUP A',
        message: `${fupa.noFupa || '(tanpa nomor)'} untuk "${fupa.customer || '-'}" sudah dijawab`,
      });
    }
    return NextResponse.json({ fupa: docForRole(fupa, user.role) });
  }

  if (typeof body?.status === 'string') {
    if (body.status === 'Terkirim' && existing.status !== 'Terkirim' && existing.prospectId) {
      const disc = await fupaDiscountStatus(user, existing.prospectId);
      if (disc?.needs) return NextResponse.json({ error: `Harga PO ada diskon ${disc.maxDiscount ?? '-'}% dari harga jual Purchasing / saran stok — perlu persetujuan ${MARGIN_LEVEL_LABEL[disc.level || 'vp']} sebelum dikirim ke Purchasing.`, discount: true }, { status: 409 });
    }
    const fupa = await prisma.fupa.update({ where: { id }, data: { status: body.status } });
    emitCrmEvent('fupa:updated', fupa);
    await logActivity({
      user,
      action: 'status_change',
      entity: 'fupa',
      entityId: id,
      summary: `Mengubah status FUP A ${fupa.noFupa || '(tanpa nomor)'} dari "${existing.status}" ke "${fupa.status}"`,
    });
    if (existing.status !== 'Selesai' && fupa.status === 'Selesai') {
      await notify({
        userIds: await requesterUserIds(fupa.requestedBy),
        type: 'fupa_done',
        entity: 'fupa',
        entityId: fupa.id,
        title: 'FUP A ditandai Selesai',
        message: `${fupa.noFupa || '(tanpa nomor)'} untuk "${fupa.customer || '-'}"`,
      });
    }
    return NextResponse.json({ fupa: docForRole(fupa, user.role) });
  }

  return NextResponse.json({ error: 'Tidak ada perubahan' }, { status: 400 });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  if (!canDeleteFupa(user.role)) return NextResponse.json({ error: 'FUP A hanya dapat dihapus oleh Admin, GM, GM Operation atau VP.' }, { status: 403 });
  const { id } = await params;

  const existing = await prisma.fupa.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: 'FUP A tidak ditemukan' }, { status: 404 });
  if (user.role === 'purchasing05' && !itemsHaveLine(existing.items)) return NextResponse.json({ error: 'FUP A tidak ditemukan' }, { status: 404 });

  await prisma.fupa.delete({ where: { id } });
  // Clear the promoted-to pointer so the source RFQ stops claiming a FUP A.
  if (existing.sourceRfqId) {
    const rfq = await prisma.rfq.findUnique({ where: { id: existing.sourceRfqId } });
    if (rfq?.fupaId === id) emitCrmEvent('rfq:updated', await prisma.rfq.update({ where: { id: rfq.id }, data: { fupaId: null } }));
  }

  emitCrmEvent('fupa:deleted', { id });
  await logActivity({ user, action: 'delete', entity: 'fupa', entityId: id, summary: `Menghapus FUP A ${existing.noFupa || '(tanpa nomor)'}` });
  return NextResponse.json({ ok: true });
}
