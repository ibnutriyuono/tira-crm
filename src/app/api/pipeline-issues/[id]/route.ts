import { NextResponse } from 'next/server';
import { logActivity } from '@/lib/activity';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { prisma } from '@/lib/prisma';
import { emitCrmEvent } from '@/lib/socket';
import { guard } from '@/lib/permissions-server';
import { HASIL_META, URGENSI, issueCatLabel, issueInputError, urgensiLabel, type PipelineIssue } from '@/lib/issues';
import { announceApproval, canHandle, canReport, issueLeadIds, cleanPjIds, closeText, existingUserIds, makeApproval, notifyIssue, pjText, postSystemMessage, salesOf } from '@/lib/issues-server';
import { APPROVAL_STATUS_META, approvalInputError, approvalStatusOf, approvalsOf, cleanApprovalInput, type ApprovalDecision } from '@/lib/issue-approval';
import type { SafeUser } from '@/lib/types';

/**
 * Tindak lanjut satu masalah. action:
 *  - terima  (BM): usulan Sales -> laporan resmi (open), isi PJ & urgensi;
 *  - tolak   (BM): usulan ditolak, alasan wajib;
 *  - tangani (PJ / BM): open -> proses;
 *  - selesai (PJ / BM): solusi & hasil wajib;
 *  - ubah    (BM): ganti PJ / urgensi / target / keterangan;
 *  - minta_setuju / jawab_setuju / batal_setuju: permintaan persetujuan (lib/issue-approval.ts).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  const i = (await prisma.prospectIssue.findUnique({ where: { id } })) as unknown as PipelineIssue | null;
  if (!i) return NextResponse.json({ error: 'Masalah tidak ditemukan' }, { status: 404 });
  const b = ((await req.json().catch(() => null)) || {}) as Record<string, unknown>;
  const action = String(b.action || '');
  // Penyetuju cukup diminta — tidak perlu hak ubah modul Masalah untuk menjawab.
  if (action === 'minta_setuju' || action === 'jawab_setuju' || action === 'batal_setuju') return approvalAction(user, i, action, b);
  const denied = await guard(user, 'masalah', 'e');
  if (denied) return denied;
  const isBm = canReport(user, { cabang: i.cabang, sumber: i.sumber });
  const purch = i.sumber === 'purchasing';
  const leadLabel = purch ? 'GM Operation' : 'BM cabang';
  const cat = issueCatLabel(i.kategori);
  const sales = await salesOf(i.se);
  let data: Record<string, unknown> = {};
  let sys = '';
  let notifyTo: string[] = [];
  let title = '';
  let msg = '';
  let type: 'issue_new' | 'issue_update' = 'issue_update';

  if (action === 'terima' || action === 'tolak') {
    if (!isBm) return NextResponse.json({ error: `Hanya ${leadLabel} yang memproses usulan masalah ini.` }, { status: 403 });
    if (i.status !== 'usulan') return NextResponse.json({ error: 'Usulan ini sudah diproses.' }, { status: 409 });
    if (action === 'tolak') {
      const alasan = String(b.alasan || '').trim();
      if (alasan.length < 5) return NextResponse.json({ error: 'Tulis alasan penolakan.' }, { status: 400 });
      data = { status: 'ditolak', alasanTolak: alasan.slice(0, 500), dilaporOleh: user.id, dilaporNama: user.name };
      sys = `✕ Usulan masalah ditolak ${purch ? 'GM Operation' : 'BM'} (${user.name}): ${alasan}`;
      notifyTo = i.diajukanOleh ? [i.diajukanOleh] : sales;
      title = `Usulan masalah ditolak: ${i.customer}`;
      msg = `${cat} — ${alasan}`;
    } else {
      const pjIds = await existingUserIds(cleanPjIds(b.pjIds));
      const merged = { kategori: b.kategori ?? i.kategori, keterangan: b.keterangan ?? i.keterangan, urgensi: b.urgensi ?? i.urgensi, targetDate: b.targetDate ?? i.targetDate };
      const err = issueInputError(merged, true, pjIds);
      if (err) return NextResponse.json({ error: err }, { status: 400 });
      data = {
        status: 'open',
        kategori: String(merged.kategori),
        keterangan: String(merged.keterangan).trim().slice(0, 2000),
        urgensi: String(merged.urgensi || 'sedang'),
        targetDate: merged.targetDate ? String(merged.targetDate) : null,
        pjIds,
        dilaporOleh: user.id,
        dilaporNama: user.name,
        dilaporAt: new Date(),
      };
      const pjs = await pjText(pjIds);
      sys = `⚑ Masalah dilaporkan ${purch ? 'GM Operation' : 'BM'} (${user.name}) dari usulan ${i.diajukanNama || 'Sales'}: ${issueCatLabel(String(merged.kategori))} · urgensi ${urgensiLabel(String(merged.urgensi))} — PJ: ${pjs}`;
      notifyTo = [...pjIds, ...(i.diajukanOleh ? [i.diajukanOleh] : sales)];
      type = 'issue_new';
      title = `⚑ Masalah baru: ${i.customer}`;
      msg = `${issueCatLabel(String(merged.kategori))} · PJ: ${pjs}. ${String(merged.keterangan)}`;
    }
  } else if (action === 'tangani') {
    if (!canHandle(user, i)) return NextResponse.json({ error: `Hanya penanggung jawab atau ${leadLabel} yang menangani masalah ini.` }, { status: 403 });
    if (i.status !== 'open') return NextResponse.json({ error: 'Masalah ini tidak berstatus Terbuka.' }, { status: 409 });
    data = { status: 'proses', ditanganiAt: new Date(), ditanganiNama: user.name };
    sys = `Status → Ditangani (${user.name})`;
    notifyTo = [...sales, ...(await issueLeadIds(i)), ...i.pjIds];
    title = `Masalah ditangani: ${i.customer}`;
    msg = `${cat} — ditangani ${user.name}.`;
  } else if (action === 'selesai') {
    if (!canHandle(user, i)) return NextResponse.json({ error: `Hanya penanggung jawab atau ${leadLabel} yang menutup masalah ini.` }, { status: 403 });
    if (i.status !== 'open' && i.status !== 'proses') return NextResponse.json({ error: 'Masalah ini sudah ditutup.' }, { status: 409 });
    const solusi = String(b.solusi || '').trim();
    const hasil = String(b.hasil || '');
    if (solusi.length < 5) return NextResponse.json({ error: 'Isi solusi dulu.' }, { status: 400 });
    if (!(hasil in HASIL_META)) return NextResponse.json({ error: 'Pilih hasil: Done/Deal, Masih berjalan, atau Lose.' }, { status: 400 });
    data = { status: 'selesai', solusi: solusi.slice(0, 1000), hasil, selesaiAt: new Date(), selesaiNama: user.name, ...(i.ditanganiAt ? {} : { ditanganiAt: new Date(), ditanganiNama: user.name }) };
    sys = `${closeText(solusi, hasil)} (${user.name})`;
    notifyTo = [...sales, ...(await issueLeadIds(i)), ...i.pjIds];
    title = `✓ Masalah selesai: ${i.customer}`;
    msg = `${cat} — ${solusi} · ${HASIL_META[hasil as keyof typeof HASIL_META]}`;
  } else if (action === 'ubah') {
    if (!isBm) return NextResponse.json({ error: `Hanya ${leadLabel} yang mengubah laporan masalah ini.` }, { status: 403 });
    if (i.status !== 'open' && i.status !== 'proses') return NextResponse.json({ error: 'Masalah ini sudah ditutup.' }, { status: 409 });
    if ('pjIds' in b) {
      const pjIds = await existingUserIds(cleanPjIds(b.pjIds));
      if (!pjIds.length) return NextResponse.json({ error: 'Pilih minimal satu penanggung jawab.' }, { status: 400 });
      data.pjIds = pjIds;
      const added = pjIds.filter((x) => !i.pjIds.includes(x));
      if (added.length) {
        notifyTo = added;
        type = 'issue_new';
        title = `⚑ Anda ditambahkan sebagai PJ: ${i.customer}`;
        msg = `${cat}. ${i.keterangan}`;
      }
      sys = `PJ diubah (${user.name}): ${await pjText(pjIds)}`;
    }
    if ('urgensi' in b && URGENSI.some((u) => u.key === b.urgensi)) data.urgensi = String(b.urgensi);
    if ('targetDate' in b) data.targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(b.targetDate || '')) ? String(b.targetDate) : null;
    if ('keterangan' in b && String(b.keterangan || '').trim().length >= 10) data.keterangan = String(b.keterangan).trim().slice(0, 2000);
    if (!Object.keys(data).length) return NextResponse.json({ error: 'Tidak ada perubahan' }, { status: 400 });
  } else {
    return NextResponse.json({ error: 'Aksi tidak valid' }, { status: 400 });
  }

  const issue = (await prisma.prospectIssue.update({ where: { id }, data: data as never })) as unknown as PipelineIssue;
  emitCrmEvent('issue:updated', issue);
  if (sys) await postSystemMessage(i.prospectId, sys);
  if (notifyTo.length) await notifyIssue(issue, notifyTo, user, type, title, msg);
  await logActivity({ user, action: 'update', entity: 'prospect', entityId: i.prospectId, summary: `Masalah pipeline ${i.customer} (${cat}): ${action}` });
  return NextResponse.json({ issue });
}

/** Permintaan persetujuan di dalam masalah: minta, jawab (Setuju / Tidak + alasan), batalkan. */
async function approvalAction(user: SafeUser, i: PipelineIssue, action: string, b: Record<string, unknown>) {
  const live = ['usulan', 'open', 'proses'].includes(i.status);
  const list = approvalsOf(i);
  const sales = await salesOf(i.se);
  const involved = i.diajukanOleh === user.id || i.dilaporOleh === user.id || i.pjIds.includes(user.id) || sales.includes(user.id) || canReport(user, { cabang: i.cabang, sumber: i.sumber });
  let next = list;
  let sys = '';
  const notes: { to: string[]; type: 'issue_approval' | 'issue_update'; title: string; msg: string }[] = [];
  let created = null as ReturnType<typeof makeApproval> | null;

  if (action === 'minta_setuju') {
    if (!live) return NextResponse.json({ error: 'Masalah ini sudah ditutup.' }, { status: 409 });
    if (!involved) return NextResponse.json({ error: 'Hanya pelapor, penanggung jawab, Sales pemilik, atau atasan yang memproses masalah ini yang bisa meminta persetujuan.' }, { status: 403 });
    const x = cleanApprovalInput(b.persetujuan);
    if (!x) return NextResponse.json({ error: 'Isi permintaan persetujuan.' }, { status: 400 });
    x.penyetujuIds = await existingUserIds(x.penyetujuIds);
    const err = approvalInputError(x, user.id);
    if (err) return NextResponse.json({ error: err }, { status: 400 });
    if (list.filter((a) => a.status === 'menunggu').length >= 5) return NextResponse.json({ error: 'Masih ada 5 permintaan menunggu — selesaikan dulu.' }, { status: 409 });
    created = makeApproval(x, user);
    next = [...list, created];
  } else {
    const aid = String(b.approvalId || '');
    const a = list.find((x) => x.id === aid);
    if (!a) return NextResponse.json({ error: 'Permintaan persetujuan tidak ditemukan.' }, { status: 404 });
    if (a.status !== 'menunggu') return NextResponse.json({ error: `Permintaan ini sudah ${APPROVAL_STATUS_META[a.status].label.toLowerCase()}.` }, { status: 409 });
    if (action === 'batal_setuju') {
      if (a.mintaOleh !== user.id && user.role !== 'admin') return NextResponse.json({ error: 'Hanya peminta yang bisa membatalkan.' }, { status: 403 });
      const upd = { ...a, status: 'dibatalkan' as const, selesaiAt: new Date().toISOString() };
      next = list.map((x) => (x.id === aid ? upd : x));
      sys = `🗳 Permintaan persetujuan dibatalkan ${user.name}: ${a.judul}`;
      notes.push({ to: a.penyetujuIds, type: 'issue_update', title: `Permintaan persetujuan dibatalkan: ${i.customer}`, msg: a.judul });
    } else {
      if (!a.penyetujuIds.includes(user.id)) return NextResponse.json({ error: 'Anda bukan penyetuju permintaan ini.' }, { status: 403 });
      if (a.jawaban.some((j) => j.userId === user.id)) return NextResponse.json({ error: 'Anda sudah menjawab permintaan ini.' }, { status: 409 });
      const keputusan = String(b.keputusan) as ApprovalDecision;
      if (keputusan !== 'setuju' && keputusan !== 'tolak') return NextResponse.json({ error: 'Pilih Setuju atau Tidak.' }, { status: 400 });
      const alasan = String(b.alasan || '').trim().slice(0, 500);
      if (keputusan === 'tolak' && alasan.length < 5) return NextResponse.json({ error: 'Tulis alasan bila tidak menyetujui (min. 5 karakter).' }, { status: 400 });
      const jawaban = [...a.jawaban, { userId: user.id, nama: user.name, keputusan, alasan, at: new Date().toISOString() }];
      const status = approvalStatusOf({ ...a, jawaban });
      const upd = { ...a, jawaban, status, selesaiAt: status === 'menunggu' ? null : new Date().toISOString() };
      next = list.map((x) => (x.id === aid ? upd : x));
      sys = `${keputusan === 'setuju' ? '✓' : '✕'} ${user.name} ${keputusan === 'setuju' ? 'menyetujui' : 'tidak menyetujui'}: ${a.judul}${alasan ? ` — ${alasan}` : ''}${status !== 'menunggu' ? ` · hasil: ${APPROVAL_STATUS_META[status].label}` : ''}`;
      // Peminta selalu diberi tahu; PJ & atasan pemroses diberi tahu saat hasil akhirnya keluar.
      const to = new Set<string>([a.mintaOleh]);
      if (status !== 'menunggu') {
        i.pjIds.forEach((x) => to.add(x));
        (await issueLeadIds(i)).forEach((x) => to.add(x));
        if (i.diajukanOleh) to.add(i.diajukanOleh);
      }
      notes.push({
        to: Array.from(to),
        type: 'issue_update',
        title: status === 'menunggu' ? `${user.name} ${keputusan === 'setuju' ? 'menyetujui' : 'tidak menyetujui'}: ${i.customer}` : `🗳 ${APPROVAL_STATUS_META[status].label}: ${a.judul}`,
        msg: `${i.customer} · ${a.judul}${alasan ? ` — ${user.name}: ${alasan}` : ` — ${user.name}`}`,
      });
    }
  }

  const penyetujuIds = Array.from(new Set(next.flatMap((a) => a.penyetujuIds)));
  const issue = (await prisma.prospectIssue.update({ where: { id: i.id }, data: { persetujuan: next as never, penyetujuIds: penyetujuIds as never } })) as unknown as PipelineIssue;
  emitCrmEvent('issue:updated', issue);
  if (created) await announceApproval(issue, created, user);
  if (sys) await postSystemMessage(i.prospectId, sys);
  for (const n of notes) if (n.to.length) await notifyIssue(issue, n.to, user, n.type, n.title, n.msg);
  await logActivity({ user, action: 'update', entity: 'prospect', entityId: i.prospectId, summary: `Persetujuan masalah ${i.customer}: ${action}` });
  return NextResponse.json({ issue });
}
