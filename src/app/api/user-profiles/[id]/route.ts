import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { buildProfile } from '@/lib/user-profile-server';
import { PROFILE_MONTHS } from '@/lib/user-profile';

/**
 * Profil satu user (Sales / BM / Admin Sales). `id` = "me" untuk Profil Saya.
 * Boleh dibuka oleh user itu sendiri dan atasannya sesuai hierarki.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const m = Number(new URL(req.url).searchParams.get('months'));
  const months = (PROFILE_MONTHS as readonly number[]).includes(m) ? m : 6;
  const res = await buildProfile(user, id === 'me' ? user.id : id, months);
  if (res === 'notfound') return NextResponse.json({ error: 'User tidak ditemukan.' }, { status: 404 });
  if (res === 'forbidden') return NextResponse.json({ error: 'Anda tidak berhak melihat profil ini.' }, { status: 403 });
  return NextResponse.json(res);
}
