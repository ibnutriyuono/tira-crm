import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { guard } from '@/lib/permissions-server';
import { assertProspectInScope } from '@/lib/prospect-access';
import { checkQuoteMargins } from '@/lib/margin-check';
import { fupaDiscountStatus, marginApproverIdsFor, prospectQuoteLines } from '@/lib/margin-server';
import { MARGIN_LEVEL_LABEL } from '@/lib/margin-tier';
import { getOpsRules } from '@/lib/ops-escalation';
import { notify } from '@/lib/notify';
import { prisma } from '@/lib/prisma';
import { emitCrmEvent } from '@/lib/socket';
import { logActivity } from '@/lib/activity';
import type { Prospect } from '@/lib/types';

/**
 * Cek diskon FUP A: { prospectId } → harga PO prospek dibanding harga jual
 * Purchasing / saran stok, tingkat persetujuan (BM / GM / VP) & statusnya.
 * { ..., ajukan: true, alasan, fupaId, nomor } mengajukan persetujuan ke
 * penyetuju tingkat tsb. (sama dengan Surat Penawaran). FUP A belum boleh
 * dikirim ke Purchasing selama `needs` true.
 */
export async function POST(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'rfq', 'v');
  if (denied) return denied;
  const body = ((await req.json().catch(() => null)) || {}) as Record<string, unknown>;
  const prospectId = String(body.prospectId || '').slice(0, 64);
  if (!prospectId) return NextResponse.json({ needs: false, noProspect: true });
  const scoped = await assertProspectInScope(user, prospectId);
  if (scoped.error) return scoped.error;
  const status = await fupaDiscountStatus(user, prospectId);
  if (!status) return NextResponse.json({ needs: false, noProspect: true });
  if (!body.ajukan || !status.needs) return NextResponse.json(status);

  const level = status.level || 'vp';
  const who = MARGIN_LEVEL_LABEL[level];
  if (status.approval?.status === 'menunggu') return NextResponse.json({ error: `Persetujuan diskon untuk prospek ini sudah diajukan dan menunggu ${who}.` }, { status: 409 });
  const alasan = String(body.alasan || '').trim().slice(0, 500);
  if (alasan.length < 5) return NextResponse.json({ error: 'Tulis alasan diskon (min. 5 karakter).' }, { status: 400 });
  const p = scoped.existing!;
  const rules = await getOpsRules();
  const items = prospectQuoteLines(p as unknown as Prospect);
  const lines = await checkQuoteMargins(prospectId, items, rules.discSe);
  const snap = lines.map((l) => ({ ...l, uraian: items[l.idx]?.uraian || '' }));
  const lowest = Math.min(...snap.filter((l) => l.below && l.margin != null).map((l) => l.margin as number));
  const fupaId = String(body.fupaId || '').slice(0, 64) || null;
  const nomor = String(body.nomor || '').slice(0, 80) || null;
  const a = await prisma.marginApproval.create({
    data: {
      prospectId,
      customer: p.customer || '-',
      cabang: p.cabang,
      se: p.se,
      nomor: nomor ? `FUP A ${nomor}` : 'FUP A',
      items: snap as unknown as Prisma.InputJsonValue,
      priceKey: status.key,
      minMargin: rules.discSe,
      level,
      lowestMargin: Number.isFinite(lowest) ? lowest : null,
      basis: 'diskon',
      maxDiscount: status.maxDiscount,
      source: 'fupa',
      fupaId,
      reg: p.reg ?? null,
      alasan,
      requestedById: user.id,
      requestedByName: user.name,
    },
  });
  emitCrmEvent('marginApproval:updated', { id: a.id });
  await notify({
    userIds: (await marginApproverIdsFor(level, { cabang: p.cabang, reg: p.reg ?? null })).filter((id) => id !== user.id),
    type: 'margin_request',
    entity: 'prospect',
    entityId: prospectId,
    title: `Persetujuan diskon FUP A (${who}): ${p.customer}`,
    message: `${user.name}${nomor ? ` · ${nomor}` : ''} · harga PO ${status.below} item diskon di atas ${rules.discSe}% dari harga jual Purchasing / saran stok (terbesar ${status.maxDiscount != null ? status.maxDiscount.toLocaleString('id-ID') : '-'}%${status.overVp ? `, melewati batas VP ${rules.discVp}%` : ''}). Alasan: ${alasan}`.slice(0, 300),
  });
  await logActivity({ user, action: 'create', entity: 'fupa', entityId: fupaId || prospectId, summary: `Mengajukan persetujuan diskon ${who} untuk FUP A ${nomor || ''} ${p.customer} (${status.below} item diskon di atas ${rules.discSe}%, terbesar ${status.maxDiscount ?? '-'}%)`.replace(/\s+/g, ' ') });
  return NextResponse.json(await fupaDiscountStatus(user, prospectId));
}
