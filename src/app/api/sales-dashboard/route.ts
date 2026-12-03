import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { logActivity } from '@/lib/activity';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { cabangRegMap } from '@/lib/auth';
import { cabangKey } from '@/lib/constants';
import { notify } from '@/lib/notify';
import { getOpsRules } from '@/lib/ops-escalation';
import { prisma } from '@/lib/prisma';
import { compareFaktur, EMPTY_SALES_DASHBOARD, periodeShort, rpShortJt, type FakturCell, type SalesDashboardData } from '@/lib/sales-dashboard';
import { parseSalesDashboard } from '@/lib/sales-dashboard-import';
import { emitCrmEvent } from '@/lib/socket';
import type { SafeUser } from '@/lib/types';
import { userUnits } from '@/lib/units';

/**
 * Sales Dashboard Sage (sheet "Budget Vs Actual") vs DO terfaktur CRM.
 *   GET  → { data, tolerance } — penjualan per cabang per bulan (tanpa HPP/margin),
 *          dipotong ke cabang yang dicakup user.
 *   POST (form-data: file) → Admin: ganti data dengan file baru (menimpa yang lama),
 *          bandingkan dengan DO terfaktur, dan kirim notifikasi selisih.
 * Akses baca: Admin, VP Steel, GM (Tira Steel), RM (regionalnya), BM & Admin Sales (cabangnya).
 */

const KEY = 'salesDashboard';
const MAX_BYTES = 15 * 1024 * 1024;

async function readData(): Promise<SalesDashboardData> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const v = (row?.value || {}) as Partial<SalesDashboardData>;
  return { ...EMPTY_SALES_DASHBOARD, ...v, branches: Array.isArray(v.branches) ? v.branches : [], unknown: Array.isArray(v.unknown) ? v.unknown : [] };
}

/** Cabang yang boleh dilihat; null = semua; [] = tidak berhak. */
async function scopeCabangs(user: SafeUser): Promise<string[] | null> {
  if (!userUnits(user).includes('TS')) return [];
  if (user.role === 'admin' || user.role === 'vp' || user.role === 'gm') return null;
  if (user.role === 'bm' || user.role === 'salesadmin') return user.cabang ? [cabangKey(user.cabang)] : [];
  if (user.role === 'rm') {
    const map = await cabangRegMap();
    return Object.keys(map)
      .filter((c) => map[c] === (user.reg ?? -1))
      .map(cabangKey);
  }
  return [];
}

export async function GET() {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const scope = await scopeCabangs(user);
  if (scope && !scope.length) return NextResponse.json({ error: 'Tidak berhak melihat Sales Dashboard.' }, { status: 403 });
  const [data, rules] = await Promise.all([readData(), getOpsRules()]);
  const only = scope ? new Set(scope) : null;
  return NextResponse.json({ data: { ...data, branches: only ? data.branches.filter((b) => only.has(b.cabang)) : data.branches }, tolerance: rules.fakturSelisihRp });
}

const fmtCell = (c: FakturCell) => `${periodeShort(c.periode)} (CRM ${rpShortJt(c.crm)} · Sage ${rpShortJt(c.sage)} · selisih ${rpShortJt(c.diff)})`;

/** Notifikasi selisih: Admin Sales & BM per cabang; ringkasan ke Admin, GM (TS) dan VP Steel. */
async function notifyMismatches(data: SalesDashboardData, cells: FakturCell[], uploaderId: string) {
  if (!cells.length) return;
  const byCabang = new Map<string, FakturCell[]>();
  cells.forEach((c) => byCabang.set(c.cabang, [...(byCabang.get(c.cabang) || []), c]));
  const branchUsers = await prisma.user.findMany({ where: { pausedAt: null, role: { in: ['bm', 'salesadmin'] } }, select: { id: true, cabang: true } });
  const asOf = data.asOf ? ` per ${data.asOf}` : '';
  for (const [cabang, list] of byCabang) {
    const ids = branchUsers.filter((u) => cabangKey(u.cabang) === cabang).map((u) => u.id);
    if (!ids.length) continue;
    const shown = list.slice(-3).map(fmtCell).join('; ');
    await notify({
      userIds: ids,
      type: 'faktur_mismatch',
      entity: 'salesDashboard',
      entityId: cabang,
      title: `Faktur CRM ≠ Sales Dashboard: ${cabang} (${list.length} bulan)`,
      message: `${shown}${list.length > 3 ? `; +${list.length - 3} bulan lain` : ''}. Cek DO terfaktur & tanggal faktur di CRM${asOf}.`.slice(0, 300),
    });
  }
  const leads = await prisma.user.findMany({
    where: { pausedAt: null, OR: [{ role: 'admin' }, { role: 'vp', unitUsaha: null }, { role: 'gm', OR: [{ unitUsaha: null }, { unitUsaha: 'TS' }] }] },
    select: { id: true },
  });
  const total = cells.reduce((s, c) => s + c.diff, 0);
  await notify({
    userIds: leads.map((u) => u.id).filter((id) => id !== uploaderId),
    type: 'faktur_mismatch',
    entity: 'salesDashboard',
    entityId: 'all',
    title: `Faktur CRM ≠ Sales Dashboard: ${byCabang.size} cabang, ${cells.length} bulan`,
    message: `Cabang: ${Array.from(byCabang.keys()).join(', ')}. Total selisih CRM − Sage ${rpShortJt(total)}${asOf}.`.slice(0, 300),
  });
}

export async function POST(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  if (user.role !== 'admin') return NextResponse.json({ error: 'Hanya Admin yang dapat mengunggah Sales Dashboard.' }, { status: 403 });
  if (Number(req.headers.get('content-length') || 0) > MAX_BYTES) return NextResponse.json({ error: 'File terlalu besar (maks. 15 MB).' }, { status: 413 });
  let file: File | null = null;
  try {
    const f = (await req.formData()).get('file');
    file = f instanceof File ? f : null;
  } catch {
    return NextResponse.json({ error: 'Unggahan tidak terbaca.' }, { status: 400 });
  }
  if (!file) return NextResponse.json({ error: 'Pilih file Sales Dashboard.' }, { status: 400 });
  if (!/\.xlsx?$/i.test(file.name)) return NextResponse.json({ error: 'File harus Excel (.xls / .xlsx).' }, { status: 400 });
  let parsed;
  try {
    parsed = await parseSalesDashboard(Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'File tidak terbaca.' }, { status: 400 });
  }
  const data: SalesDashboardData = {
    fileName: file.name.slice(0, 200),
    uploadedAt: new Date().toISOString(),
    uploadedBy: user.name,
    asOf: parsed.asOf,
    year: parsed.year,
    branches: parsed.branches,
    unknown: parsed.unknown,
  };
  const value = data as unknown as Prisma.InputJsonValue;
  await prisma.setting.upsert({ where: { key: KEY }, update: { value }, create: { key: KEY, value } });

  const rules = await getOpsRules();
  const year = parsed.year || '';
  const dos = await prisma.prospect.findMany({
    where: { status: 5, terfaktur: true, unitUsaha: 'TS', OR: [{ tglFaktur: { startsWith: year } }, { tglDelivery: { startsWith: year } }, { tglPO: { startsWith: year } }] },
    select: { status: true, terfaktur: true, tglFaktur: true, tglDelivery: true, tglPO: true, cabang: true, value: true, unitUsaha: true },
  });
  const cmp = compareFaktur(data, dos, rules.fakturSelisihRp);
  await notifyMismatches(data, cmp.mismatches, user.id);
  emitCrmEvent('salesDashboard:updated', { uploadedAt: data.uploadedAt });
  await logActivity({
    user,
    action: 'update',
    entity: 'setting',
    entityId: KEY,
    summary: `Mengunggah Sales Dashboard ${data.fileName} (${data.branches.length} cabang, data ${data.asOf || '-'}): ${cmp.mismatches.length} sel cabang × bulan berselisih dengan DO terfaktur CRM`,
  });
  return NextResponse.json({ data, tolerance: rules.fakturSelisihRp, mismatches: cmp.mismatches.length, cells: cmp.cells.length, sheet: parsed.sheet });
}
