import { NextResponse } from 'next/server';
import { resolveProspectUnit } from '@/lib/units-server';
import { loseDateProblem, resolveTglLose } from '@/lib/lose-date';
import { ensureCustomerFromProspect } from '@/lib/customer-sync';
import { prospectScopeWhere } from '@/lib/auth';
import { logActivity } from '@/lib/activity';
import { logPenawaranSent } from '@/lib/item-events';
import { notifyKamCrossBranch } from '@/lib/kam-server';
import { cleanFaktor, cleanLevel } from '@/lib/qcd';
import { deriveFromMaterials, requireQcdOnClose, isResponse, requireNoPoOnMoveToPo, requireUser, resolveProspectScope } from '@/lib/api-helpers';
import { prisma } from '@/lib/prisma';
import { emitCrmEvent } from '@/lib/socket';
import type { Material, Prospect } from '@/lib/types';
import { recordDuplicateAck } from '@/lib/prospect-duplicates-server';
import { invalidateMaterialLexicon } from '@/lib/material-lexicon-server';
import { resolveFaktur } from '@/lib/faktur';
import { notifyAdminTask } from '@/lib/admin-sales-server';
import { guard } from '@/lib/permissions-server';

export async function GET() {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'prospek', 'v');
  if (denied) return denied;

  const prospects = await prisma.prospect.findMany({
    where: prospectScopeWhere(user),
    orderBy: { createdAt: 'desc' },
  });
  return NextResponse.json({ prospects });
}

export async function POST(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const denied = await guard(user, 'prospek', 'e');
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const customer = String(body?.customer || '').trim();
  if (!customer) return NextResponse.json({ error: 'Nama customer wajib diisi' }, { status: 400 });

  const materials: Material[] = Array.isArray(body?.materials) ? body.materials : [];
  if (!materials.some((m) => (m.uraian || '').trim())) {
    return NextResponse.json({ error: 'Isi minimal satu uraian material' }, { status: 400 });
  }
  const derived = deriveFromMaterials(materials);

  const status = Number(body?.status) || 0;
  const noPo = String(body?.noPo || '').trim();
  const poErr = requireNoPoOnMoveToPo(null, status, noPo);
  if (poErr) return poErr;
  const qcdErr = requireQcdOnClose(null, status, body || {});
  if (qcdErr) return qcdErr;
  if (status === 6 && String(body?.tglLose ?? '').trim()) {
    const loseErr = loseDateProblem(body.tglLose, body?.tglPenawaran);
    if (loseErr) return NextResponse.json({ error: loseErr }, { status: 400 });
  }
  const tglLose = resolveTglLose(null, status, body?.tglLose, null);

  // Locked scope fields come from the account, not the request — see
  // api-helpers.ts#prospectScopeLocks.
  const { reg, cabang, se } = await resolveProspectScope(user, body);
  // Unit usaha (TS / TAS / AA) dipilih sales saat membuat prospek.
  const ru = await resolveProspectUnit(user, body?.unitUsaha, cabang);
  if ('error' in ru) return NextResponse.json({ error: ru.error }, { status: 400 });

  const prospect = await prisma.prospect.create({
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
      ...(tglLose ? { tglLose } : {}),
      penawaranTerkirim: !!body?.penawaranTerkirim,
      ...resolveFaktur(user.role, body, null),
      qcdQuality: body?.qcdQuality || '',
      qcdCost: body?.qcdCost || '',
      qcdDelivery: body?.qcdDelivery || '',
      qcdKompetitor: body?.qcdKompetitor || '',
      qcdCatatan: body?.qcdCatatan || '',
      qcdQualityLevel: cleanLevel(body?.qcdQualityLevel),
      qcdCostLevel: cleanLevel(body?.qcdCostLevel),
      qcdDeliveryLevel: cleanLevel(body?.qcdDeliveryLevel),
      qcdFaktor: cleanFaktor(body?.qcdFaktor),
    },
  });

  emitCrmEvent('prospect:created', prospect);
  await notifyAdminTask(user, null, prospect);
  await notifyKamCrossBranch({ user, customer: prospect.customer, cabang: prospect.cabang, entity: 'prospect', entityId: prospect.id, what: 'prospek baru' });
  if (prospect.penawaranTerkirim) await logPenawaranSent(user, prospect.id, prospect.materials, prospect.tglPenawaran);
  await logActivity({
    user,
    action: 'create',
    entity: 'prospect',
    entityId: prospect.id,
    summary: `Menambah prospek "${prospect.customer}"${user.role === 'salesadmin' && prospect.se ? ` atas nama SE ${prospect.se}` : ''}`,
  });
  // Customer typed here -> Kelola Customer (created / phone filled).
  await ensureCustomerFromProspect(user, prospect);
  await recordDuplicateAck(user, body, prospect as unknown as Prospect);
  invalidateMaterialLexicon();
  return NextResponse.json({ prospect }, { status: 201 });
}
