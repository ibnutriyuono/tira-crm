import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { prisma } from '@/lib/prisma';
import { canSeeHandover, toRow, undoHandover } from '@/lib/handover-server';

/** GET → detail (termasuk prospek yang dipindah) · PATCH { action: 'undo', note } → batalkan (≤ 7 hari). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const h = await prisma.salesHandover.findUnique({ where: { id } });
  if (!h || !canSeeHandover(user, h)) return NextResponse.json({ error: 'Serah terima tidak ditemukan.' }, { status: 404 });
  return NextResponse.json({ handover: toRow(h, true) });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const b = await req.json().catch(() => null);
  if (b?.action !== 'undo') return NextResponse.json({ error: 'Aksi tidak dikenal.' }, { status: 400 });
  const res = await undoHandover(user, id, String(b?.note || '').trim());
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: res.status });
  return NextResponse.json(res);
}
