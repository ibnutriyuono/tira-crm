import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { logActivity } from '@/lib/activity';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { prisma } from '@/lib/prisma';
import { emitCrmEvent } from '@/lib/socket';
import { normalizeCabangUnits, UNITS } from '@/lib/units';
import { CABANG_UNITS_KEY, canManageUnits, getCabangUnits } from '@/lib/units-server';

/** Unit usaha yang dijual tiap cabang — dibaca semua user, diubah Admin / VP Steel. */
export async function GET() {
  const user = await requireUser();
  if (isResponse(user)) return user;
  return NextResponse.json({ cabangUnits: await getCabangUnits() });
}

/** { cabangUnits: { DKI: ['TS','TAS','AA'], 'WORKSHOP CIKARANG': ['TAS'] } }. Cabang dengan ketiga unit tidak disimpan (= default). */
export async function PUT(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  if (!canManageUnits(user)) return NextResponse.json({ error: 'Hanya Admin dan VP Steel yang dapat mengatur unit per cabang.' }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { cabangUnits?: unknown } | null;
  const map = normalizeCabangUnits(body?.cabangUnits);
  Object.keys(map).forEach((k) => {
    if (map[k].length === UNITS.length) delete map[k];
  });
  const value = map as unknown as Prisma.InputJsonValue;
  await prisma.setting.upsert({ where: { key: CABANG_UNITS_KEY }, update: { value }, create: { key: CABANG_UNITS_KEY, value } });
  emitCrmEvent('cabangUnits:updated', map);
  const ket = Object.entries(map).map(([c, u]) => `${c}: ${u.join('+')}`).join('; ');
  await logActivity({ user, action: 'update', entity: 'setting', entityId: CABANG_UNITS_KEY, summary: `Mengubah unit usaha per cabang${ket ? ` (${ket})` : ' (semua cabang menjual semua unit)'}` });
  return NextResponse.json({ cabangUnits: map });
}
