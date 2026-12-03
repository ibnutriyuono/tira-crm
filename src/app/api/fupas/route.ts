import { docForRole } from '@/lib/rfq-price';
import { unitOf } from '@/lib/units';
import { nextFupaNo } from '@/lib/fupa-number';
import { normalizeItemLines } from '@/lib/format';
import type { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { logActivity } from '@/lib/activity';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { cabangRegMap, docScopeWhere } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { notifyFupaSubmitted } from '@/lib/fupa-notify';
import { emitCrmEvent } from '@/lib/socket';
import { notify, purchasingUserIds } from '@/lib/notify';
import { guard } from '@/lib/permissions-server';
import { fupaDiscountStatus } from '@/lib/margin-server';
import { MARGIN_LEVEL_LABEL } from '@/lib/margin-tier';

export async function GET() {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'v');
  if (denied) return denied;
  const fupas = await prisma.fupa.findMany({ where: await docScopeWhere(user, { table: 'fupa' }), orderBy: { createdAt: 'desc' } });
  return NextResponse.json({ fupas: fupas.map((f) => docForRole(f, user.role)) });
}

export async function POST(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'e');
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const sourceRfqId = body?.sourceRfqId ? String(body.sourceRfqId) : null;
  const sourceRfq = sourceRfqId ? await prisma.rfq.findUnique({ where: { id: sourceRfqId } }) : null;
  const prospectId = body?.prospectId || sourceRfq?.prospectId || null;

  // Region is denormalized the same way as on Rfq — prefer the source RFQ's,
  // then the prospect's, then the acting user's.
  const pUnit = prospectId ? await prisma.prospect.findUnique({ where: { id: String(prospectId) }, select: { reg: true, unitUsaha: true } }) : null;
  // Unit usaha ikut prospek / RFQ asalnya.
  const unitUsaha = pUnit?.unitUsaha || sourceRfq?.unitUsaha || unitOf(body?.unitUsaha);
  let reg: number | null = sourceRfq?.reg ?? null;
  if (reg == null && prospectId) {
    reg = pUnit?.reg ?? null;
  }
  const cabangKey = String(body?.cabang || sourceRfq?.cabang || '').trim().toUpperCase();
  if (reg == null && cabangKey) reg = (await cabangRegMap())[cabangKey] ?? null;
  if (reg == null) reg = user.reg ?? null;

  // Diskon harga PO di atas batas Sales perlu persetujuan (BM / GM / VP) sebelum ke Purchasing.
  if (body?.markSent && prospectId) {
    const disc = await fupaDiscountStatus(user, String(prospectId));
    if (disc?.needs) return NextResponse.json({ error: `Harga PO ada diskon ${disc.maxDiscount ?? '-'}% dari harga jual Purchasing / saran stok — perlu persetujuan ${MARGIN_LEVEL_LABEL[disc.level || 'vp']} sebelum dikirim ke Purchasing.`, discount: true }, { status: 409 });
  }

  const fupa = await prisma.fupa.create({
    data: {
      // Nomor kosong -> otomatis FUPA/<CABANG>/<TAHUN>/<urut>.
      noFupa: String(body?.noFupa || '').trim() || (await nextFupaNo(String(body?.cabang || sourceRfq?.cabang || ''), String(body?.tglFupa || ''))),
      tglFupa: String(body?.tglFupa || ''),
      sourceRfqId,
      unitUsaha,
      sourceNoRfq: String(body?.sourceNoRfq || sourceRfq?.noRfq || ''),
      cabang: String(body?.cabang || sourceRfq?.cabang || ''),
      reg,
      customer: String(body?.customer || sourceRfq?.customer || ''),
      requestedBy: String(body?.requestedBy || user.name),
      prospectId,
      items: Array.isArray(body?.items) ? (normalizeItemLines(body.items) as unknown as Prisma.InputJsonValue) : [],
      catatan: String(body?.catatan || ''),
      status: body?.markSent ? 'Terkirim' : 'Draft',
      sentToPurchasingAt: body?.markSent ? new Date() : null,
    },
  });

  // Record the RFQ -> FUP A transition on the source document.
  if (sourceRfq && sourceRfq.fupaId !== fupa.id) {
    const rfq = await prisma.rfq.update({ where: { id: sourceRfq.id }, data: { fupaId: fupa.id } });
    emitCrmEvent('rfq:updated', rfq);
  }

  emitCrmEvent('fupa:created', fupa);
  await logActivity({
    user,
    action: 'create',
    entity: 'fupa',
    entityId: fupa.id,
    summary: `Membuat FUP A ${fupa.noFupa || '(tanpa nomor)'} untuk "${fupa.customer || '-'}" (${fupa.status})`,
  });
  if (fupa.status === 'Terkirim') {
    await notifyFupaSubmitted(user, fupa);
    await notify({
      userIds: await purchasingUserIds(fupa.items, fupa.unitUsaha),
      type: 'fupa_new',
      entity: 'fupa',
      entityId: fupa.id,
      title: 'FUP A baru masuk',
      message: `${fupa.noFupa || '(tanpa nomor)'} dari ${fupa.cabang || '-'} — ${fupa.customer || '-'}`,
    });
  }
  return NextResponse.json({ fupa: docForRole(fupa, user.role) }, { status: 201 });
}
