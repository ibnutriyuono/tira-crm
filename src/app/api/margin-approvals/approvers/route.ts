import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { cabangRegMap } from '@/lib/auth';
import { marginApproversFor } from '@/lib/margin-server';
import { MARGIN_LEVEL_LABEL, marginLevelLabel, type MarginLevel } from '@/lib/margin-tier';
import { unitOf } from '@/lib/units';

/**
 * Siapa yang menyetujui diskon untuk satu cabang, per tingkat:
 *   GET ?cabang=CLG → { bm: [{ name, role }], gm: [...], vp: [...] }
 * Sama dengan penerima pengajuan (tingkat kosong → naik ke tingkat di atasnya).
 * Hanya nama & role — tanpa kontak.
 */
export async function GET(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const sp = new URL(req.url).searchParams;
  const cabang = (sp.get('cabang') || user.cabang || '').trim().toUpperCase() || null;
  const unitUsaha = unitOf(sp.get('unitUsaha'));
  const regMap = await cabangRegMap();
  const reg = cabang ? (regMap[cabang] ?? null) : null;
  const out: Record<string, { name: string; role: string; label: string }[]> = {};
  for (const l of ['bm', 'gm', 'vp'] as MarginLevel[]) {
    const rows = await marginApproversFor(l, { cabang, reg, unitUsaha });
    out[l] = rows.map((r) => ({ name: r.name, role: r.role, label: r.role === 'admin' ? 'Admin' : r.role === 'vp' || r.role === 'gm' ? marginLevelLabel(r.role as MarginLevel, r.unitUsaha || 'TS') : MARGIN_LEVEL_LABEL[r.role as MarginLevel] || r.role.toUpperCase() }));
  }
  return NextResponse.json(out);
}
