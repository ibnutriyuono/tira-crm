import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { HANDOVER_ROLES } from '@/lib/handover';
import { buildPreview } from '@/lib/handover-server';

/** GET ?fromUserId= → customer & pekerjaan terbuka Sales tersebut, calon penerima, peran KAM, target bulan depan. */
export async function GET(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  if (!HANDOVER_ROLES.includes(user.role)) return NextResponse.json({ error: 'Tidak berhak.' }, { status: 403 });
  const id = new URL(req.url).searchParams.get('fromUserId') || '';
  const res = await buildPreview(user, id);
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: res.status });
  return NextResponse.json(res);
}
