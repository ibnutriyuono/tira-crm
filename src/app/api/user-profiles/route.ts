import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { buildTeamPerf } from '@/lib/user-profile-server';
import { canSeeTeamPerf, PROFILE_MONTHS } from '@/lib/user-profile';

/**
 * Kinerja Tim: daftar Sales, BM, dan Admin Sales dalam cakupan atasan
 * (BM cabangnya, RM regionalnya, GM / VP / Admin semua) dengan angka kunci.
 * ?months=1|3|6|12 (bawaan 6), ?cabang= (GM / VP / Admin).
 */
export async function GET(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  if (!canSeeTeamPerf(user.role)) return NextResponse.json({ error: 'Menu ini untuk BM, GM, VP, dan Admin.' }, { status: 403 });
  const url = new URL(req.url);
  const m = Number(url.searchParams.get('months'));
  const months = (PROFILE_MONTHS as readonly number[]).includes(m) ? m : 6;
  const cabang = user.role === 'bm' || user.role === 'rm' ? null : url.searchParams.get('cabang') || null;
  return NextResponse.json(await buildTeamPerf(user, months, cabang));
}
