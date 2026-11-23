import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { logActivity } from '@/lib/activity';
import { cabangRegMap } from '@/lib/auth';
import { canCreateFupb, cleanItems, fupbScopeWhere, isFupbPurch, nextFupbNo, purchRecipients, toFupbRow, totalsOf } from '@/lib/fupb-server';
import { notify } from '@/lib/notify';
import { prisma } from '@/lib/prisma';
import { todayStr } from '@/lib/format';

/**
 * FUP B (usulan pembelian ke Purchasing / IPC).
 *   GET  → { fupb, canCreate, canProcess }  dalam cakupan user
 *   POST → buat & ajukan
 */
export async function GET() {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const rows = await prisma.fupb.findMany({ where: await fupbScopeWhere(user), orderBy: { createdAt: 'desc' }, take: 1000 });
  return NextResponse.json({ fupb: rows.map(toFupbRow), canCreate: canCreateFupb(user), canProcess: isFupbPurch(user) });
}

export async function POST(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  if (!canCreateFupb(user)) return NextResponse.json({ error: 'Role Anda tidak bisa membuat FUP B.' }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (!b) return NextResponse.json({ error: 'Data tidak valid.' }, { status: 400 });
  // Cabang: BM / Admin Sales / Sales ber-cabang terkunci ke cabangnya.
  const lockCab = ['bm', 'salesadmin'].includes(user.role) || (user.role === 'sales' && !!user.cabang);
  const cabang = String((lockCab ? user.cabang : b.cabang) || '').trim().toUpperCase();
  if (!cabang) return NextResponse.json({ error: 'Cabang wajib diisi.' }, { status: 400 });
  const pengaju = String(b.pengaju || user.name || '').trim().slice(0, 120);
  if (!pengaju) return NextResponse.json({ error: 'Nama yang mengajukan wajib diisi.' }, { status: 400 });
  const items = cleanItems(b.items);
  if (!items.length) return NextResponse.json({ error: 'Isi minimal satu material dengan qty.' }, { status: 400 });
  const tgl = /^\d{4}-\d{2}-\d{2}$/.test(String(b.tglFupb || '')) ? String(b.tglFupb) : todayStr();
  const reg = (await cabangRegMap())[cabang] ?? user.reg ?? null;
  const by = user.name || user.username;

  let created = null;
  for (let attempt = 0; attempt < 3 && !created; attempt++) {
    try {
      created = await prisma.fupb.create({
        data: {
          noFupb: await nextFupbNo(cabang, tgl),
          tglFupb: tgl,
          cabang,
          reg,
          pengaju,
          customer: String(b.customer || '').trim().slice(0, 160) || null,
          kontrakId: String(b.kontrakId || '') || null,
          kontrakNomor: String(b.kontrakNomor || '').slice(0, 60) || null,
          items: items as never,
          ...totalsOf(items),
          catatan: String(b.catatan || '').trim().slice(0, 1000) || null,
          status: 'diajukan',
          history: [{ at: new Date().toISOString(), by, status: 'dibuat' }] as never,
          createdById: user.id,
          createdBy: by,
        },
      });
    } catch (e) {
      if (!(e instanceof Error && /Unique constraint/i.test(e.message)) || attempt === 2) throw e;
    }
  }
  if (!created) return NextResponse.json({ error: 'Gagal menyimpan.' }, { status: 500 });
  await logActivity({ user, action: 'create', entity: 'fupb', entityId: created.id, summary: `Mengajukan FUP B ${created.noFupb} (${cabang}) — ${items.length} item, ${Math.round(created.totalBerat).toLocaleString('id-ID')} kg` });
  await notify({
    userIds: (await purchRecipients()).filter((id) => id !== user.id),
    type: 'fupb_new',
    entity: 'fupb',
    entityId: created.id,
    title: `FUP B baru ${created.noFupb} dari ${cabang}`,
    message: `${pengaju}${created.customer ? ` · ${created.customer}` : ''} · ${items.length} item · ${Math.round(created.totalBerat).toLocaleString('id-ID')} kg${created.estimasi ? ` · dibutuhkan ${created.estimasi}` : ''}`,
  });
  return NextResponse.json({ fupb: toFupbRow(created) });
}
