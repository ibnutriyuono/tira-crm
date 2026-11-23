import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { logActivity } from '@/lib/activity';
import { FUPB_ACTIONS, FUPB_STATUS, type FupbHistory } from '@/lib/fupb';
import { canEditFupb, cleanItems, fupbScopeWhere, isFupbPurch, ownerRecipients, purchRecipients, toFupbRow, totalsOf } from '@/lib/fupb-server';
import { notify } from '@/lib/notify';
import { prisma } from '@/lib/prisma';
import { todayStr } from '@/lib/format';

type Ctx = { params: Promise<{ id: string }> };

async function load(user: Parameters<typeof fupbScopeWhere>[0], id: string) {
  return prisma.fupb.findFirst({ where: { AND: [{ id }, await fupbScopeWhere(user)] } });
}

export async function GET(_req: Request, { params }: Ctx) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const f = await load(user, (await params).id);
  if (!f) return NextResponse.json({ error: 'FUP B tidak ditemukan.' }, { status: 404 });
  return NextResponse.json({ fupb: toFupbRow(f), canEdit: canEditFupb(user, f), canProcess: isFupbPurch(user) });
}

/** Ubah isi (pengaju / cabangnya, selama Diajukan / Diterima). */
export async function PUT(req: Request, { params }: Ctx) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const f = await load(user, (await params).id);
  if (!f) return NextResponse.json({ error: 'FUP B tidak ditemukan.' }, { status: 404 });
  if (!canEditFupb(user, f)) return NextResponse.json({ error: 'FUP B ini tidak bisa diubah lagi (sudah diproses) atau bukan milik Anda.' }, { status: 403 });
  const b = await req.json().catch(() => null);
  const items = cleanItems(b?.items);
  if (!items.length) return NextResponse.json({ error: 'Isi minimal satu material dengan qty.' }, { status: 400 });
  const by = user.name || user.username;
  const hist = [...((f.history as unknown as FupbHistory[]) || []), { at: new Date().toISOString(), by, status: 'diubah' as const }];
  const saved = await prisma.fupb.update({
    where: { id: f.id },
    data: {
      tglFupb: /^\d{4}-\d{2}-\d{2}$/.test(String(b?.tglFupb || '')) ? String(b.tglFupb) : f.tglFupb || todayStr(),
      pengaju: String(b?.pengaju || f.pengaju).trim().slice(0, 120),
      customer: String(b?.customer || '').trim().slice(0, 160) || null,
      kontrakId: String(b?.kontrakId || '') || null,
      kontrakNomor: String(b?.kontrakNomor || '').slice(0, 60) || null,
      items: items as never,
      ...totalsOf(items),
      catatan: String(b?.catatan || '').trim().slice(0, 1000) || null,
      history: hist as never,
    },
  });
  await logActivity({ user, action: 'update', entity: 'fupb', entityId: f.id, summary: `Mengubah FUP B ${f.noFupb}` });
  if (f.status === 'diterima') {
    await notify({ userIds: (await purchRecipients()).filter((x) => x !== user.id), type: 'fupb_status', entity: 'fupb', entityId: f.id, title: `FUP B ${f.noFupb} diubah pengaju`, message: `${by} mengubah isi usulan · ${items.length} item.` });
  }
  return NextResponse.json({ fupb: toFupbRow(saved) });
}

/** Ubah status: terima / proses / selesai / tolak / buka (Purchasing / IPC), batal (pengaju). Juga simpan catatan Purchasing. */
export async function PATCH(req: Request, { params }: Ctx) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const f = await load(user, (await params).id);
  if (!f) return NextResponse.json({ error: 'FUP B tidak ditemukan.' }, { status: 404 });
  const b = await req.json().catch(() => null);
  const note = String(b?.note || '').trim().slice(0, 1000);
  const by = user.name || user.username;

  if (b?.action === 'note') {
    if (!isFupbPurch(user)) return NextResponse.json({ error: 'Hanya Purchasing / IPC.' }, { status: 403 });
    const saved = await prisma.fupb.update({ where: { id: f.id }, data: { purchNote: note || null } });
    return NextResponse.json({ fupb: toFupbRow(saved) });
  }

  const act = FUPB_ACTIONS[String(b?.action || '')];
  if (!act) return NextResponse.json({ error: 'Aksi tidak dikenal.' }, { status: 400 });
  if (act.side === 'purch' && !isFupbPurch(user)) return NextResponse.json({ error: 'Hanya Purchasing / IPC yang bisa memproses FUP B.' }, { status: 403 });
  if (!act.from.includes(f.status as never)) return NextResponse.json({ error: `Tidak bisa ${act.label.toLowerCase()} dari status ${FUPB_STATUS[f.status as keyof typeof FUPB_STATUS]?.label || f.status}.` }, { status: 400 });
  if (act.side === 'owner' && !(canEditFupb(user, f) || user.role === 'admin')) return NextResponse.json({ error: 'Hanya pengaju / cabangnya yang bisa membatalkan.' }, { status: 403 });
  if (act.needNote && !note) return NextResponse.json({ error: 'Alasan wajib diisi.' }, { status: 400 });

  const hist = [...((f.history as unknown as FupbHistory[]) || []), { at: new Date().toISOString(), by, status: act.to, ...(note ? { note } : {}) }];
  const saved = await prisma.fupb.update({
    where: { id: f.id },
    data: { status: act.to, history: hist as never, ...(act.side === 'purch' && note ? { purchNote: note } : {}) },
  });
  const label = FUPB_STATUS[act.to].label;
  await logActivity({ user, action: 'status_change', entity: 'fupb', entityId: f.id, summary: `FUP B ${f.noFupb} → ${label}${note ? ` — ${note}` : ''}` });
  const to = act.side === 'purch' ? await ownerRecipients(f) : await purchRecipients();
  await notify({
    userIds: to.filter((x) => x !== user.id),
    type: 'fupb_status',
    entity: 'fupb',
    entityId: f.id,
    title: `FUP B ${f.noFupb}: ${label}`,
    message: `${by}${note ? ` — ${note}` : ''}`,
  });
  return NextResponse.json({ fupb: toFupbRow(saved) });
}
