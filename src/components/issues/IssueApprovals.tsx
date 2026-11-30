'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { ROLE_LABELS } from '@/lib/constants';
import { formatDateTimeID } from '@/lib/format';
import {
  APPROVAL_MAX_APPROVERS,
  APPROVAL_STATUS_META,
  APPROVAL_TEMPLATES,
  approvalsOf,
  suggestApproverIds,
  type ApprovalInput,
  type IssueApproval,
} from '@/lib/issue-approval';
import { canManagePurchIssue } from '@/lib/roles';
import { ISSUE_STATUS_META, issueCatLabel, urgensiLabel, type PipelineIssue } from '@/lib/issues';
import { useDataStore } from '@/store/useDataStore';
import { useT } from '@/store/useLangStore';
import { PjPicker, nameOf, useRoster } from './shared';

const up = (s: string | null | undefined) => (s || '').trim().toUpperCase();

/**
 * Isian "Minta persetujuan" — dipakai di form lapor / ajukan masalah (Sales,
 * BM, Purchasing) dan di detail masalah. value null = tidak meminta.
 */
export function ApprovalRequestFields({ value, onChange, cabang, standalone }: { value: ApprovalInput | null; onChange: (v: ApprovalInput | null) => void; cabang?: string | null; standalone?: boolean }) {
  const tr = useT();
  const roster = useRoster();
  const me = useDataStore((s) => s.currentUser);
  const sug = suggestApproverIds(me, roster, cabang);
  if (!value) {
    return (
      <div className="iap-toggle">
        <button type="button" className="btn btn-outline btn-sm" onClick={() => onChange({ judul: '', detail: '', penyetujuIds: sug })}>
          🗳 {tr('Minta persetujuan atasan / pihak terkait')}
        </button>
        <span className="field-note" style={{ margin: 0 }}>{tr('cth. perubahan grade, ukuran, harga khusus, waktu kirim')}</span>
      </div>
    );
  }
  const set = (p: Partial<ApprovalInput>) => onChange({ ...value, ...p });
  return (
    <div className="iap-form">
      <div className="iap-form-head">
        <b>🗳 {tr('Minta persetujuan')}</b>
        {!standalone && (
          <button type="button" className="link-btn" onClick={() => onChange(null)}>{tr('Tidak jadi')}</button>
        )}
      </div>
      <div className="sa-pills">
        {APPROVAL_TEMPLATES.map((t) => (
          <button key={t} type="button" className={value.judul.startsWith(t) ? 'on' : ''} onClick={() => set({ judul: value.judul.startsWith(t) ? value.judul : `${t}: ` })}>
            {tr(t)}
          </button>
        ))}
      </div>
      <label>{tr('Yang dimintakan persetujuan *')}</label>
      <input type="text" value={value.judul} maxLength={160} onChange={(e) => set({ judul: e.target.value })} placeholder={tr('cth. Perubahan grade: Creusabro 4800 t12 → HB450 t12 (stok ready)')} />
      <label>{tr('Penjelasan')}</label>
      <textarea rows={2} value={value.detail} maxLength={1000} onChange={(e) => set({ detail: e.target.value })} placeholder={tr('Alasan & dampak: harga, waktu kirim, persetujuan customer…')} />
      <label>{tr('Penyetuju *')} · {value.penyetujuIds.length}/{APPROVAL_MAX_APPROVERS}</label>
      <PjPicker value={value.penyetujuIds} onChange={(ids) => set({ penyetujuIds: ids.slice(0, APPROVAL_MAX_APPROVERS) })} roster={roster.filter((u) => !u.paused && u.id !== me?.id)} suggested={sug} noPrimary addLabel={tr('+ Tambah penyetuju (pilih user)…')} emptyLabel={tr('Belum ada penyetuju.')} />
      <div className="field-note" style={{ margin: 0 }}>{tr('Usulan otomatis = atasan Anda. Semua penyetuju harus setuju; satu yang tidak setuju (dengan alasan) membuat permintaan ditolak.')}</div>
    </div>
  );
}

/** Daftar permintaan persetujuan sebuah masalah + tombol Setuju / Tidak + minta baru. */
export function IssueApprovals({ issue, compact }: { issue: PipelineIssue; compact?: boolean }) {
  const tr = useT();
  const roster = useRoster();
  const me = useDataStore((s) => s.currentUser);
  const toast = useDataStore((s) => s.toast);
  const [draft, setDraft] = useState<ApprovalInput | null>(null);
  const [busy, setBusy] = useState(false);
  const list = approvalsOf(issue);
  const live = ['usulan', 'open', 'proses'].includes(issue.status);
  const isLead = !!me && (me.role === 'admin' || (issue.sumber === 'purchasing' ? canManagePurchIssue(me.role) : me.role === 'bm' && up(me.cabang) === up(issue.cabang)));
  const involved = !!me && (issue.diajukanOleh === me.id || issue.dilaporOleh === me.id || issue.pjIds.includes(me.id) || (me.role === 'sales' && up(me.se) === up(issue.se)) || isLead);
  if (!list.length && !(live && involved)) return null;

  async function put(body: Record<string, unknown>, ok: string) {
    setBusy(true);
    try {
      const r = await api.put<{ issue: PipelineIssue }>(`/api/pipeline-issues/${issue.id}`, body);
      useDataStore.getState().upsertIssue(r.issue);
      toast(ok, 'success');
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`iap${compact ? ' compact' : ''}`}>
      {!compact && (
        <div className="issue-detail-head" style={{ marginBottom: 6 }}>
          <b>🗳 {tr('Persetujuan')}</b>
          <span className="field-note" style={{ margin: 0 }}>{tr('permintaan persetujuan atasan / pihak terkait untuk masalah ini')}</span>
        </div>
      )}
      {list.map((a) => (
        <ApprovalCard key={a.id} a={a} issue={issue} busy={busy} meId={me?.id || ''} roster={roster} live={live} onPut={put} />
      ))}
      {live && involved && (
        draft ? (
          <div className="iap-new">
            <ApprovalRequestFields value={draft} onChange={setDraft} cabang={issue.cabang} standalone />
            <div className="issue-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setDraft(null)} disabled={busy}>{tr('Batal')}</button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={async () => { if (await put({ action: 'minta_setuju', persetujuan: draft }, 'Permintaan persetujuan dikirim')) setDraft(null); }}>
                {tr('Kirim permintaan')}
              </button>
            </div>
          </div>
        ) : (
          <ApprovalRequestFields value={null} onChange={setDraft} cabang={issue.cabang} />
        )
      )}
    </div>
  );
}

function ApprovalCard({ a, issue, busy, meId, roster, live, onPut }: { a: IssueApproval; issue: PipelineIssue; busy: boolean; meId: string; roster: ReturnType<typeof useRoster>; live: boolean; onPut: (b: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const tr = useT();
  const [alasan, setAlasan] = useState('');
  const [printing, setPrinting] = useState(false);
  const me = useDataStore((s) => s.currentUser);
  const toast = useDataStore((s) => s.toast);
  // Formulir Persetujuan (PDF A4) — data permintaan, keputusan tiap penyetuju & kotak tanda tangan.
  async function printForm(mode: 'print' | 'pdf') {
    setPrinting(true);
    try {
      const { approvalPdf, approvalRefNo, pdfDownload, pdfPrint } = await import('@/lib/purch-pdf');
      const doc = await approvalPdf({
        issue: {
          id: issue.id,
          customer: issue.customer,
          cabang: issue.cabang,
          se: issue.se,
          kategoriLabel: issueCatLabel(issue.kategori),
          urgensiLabel: urgensiLabel(issue.urgensi),
          statusLabel: ISSUE_STATUS_META[issue.status]?.label || issue.status,
          keterangan: issue.keterangan,
          noDoc: issue.noDoc,
          sumber: issue.sumber,
          pjNames: issue.pjIds.map((id) => nameOf(roster, id)),
        },
        approval: { ...a, statusLabel: APPROVAL_STATUS_META[a.status].label },
        people: roster.map((u) => ({ id: u.id, name: u.name, role: u.role, cabang: u.cabang })),
        roleLabel: (r) => ROLE_LABELS[r] || r,
        printedBy: me?.name || '-',
      });
      if (mode === 'pdf') pdfDownload(doc, `Persetujuan_${approvalRefNo(a, issue.cabang)}.pdf`);
      else pdfPrint(doc);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal membuat PDF', 'error');
    } finally {
      setPrinting(false);
    }
  }
  const meta = APPROVAL_STATUS_META[a.status];
  const mine = live && a.status === 'menunggu' && a.penyetujuIds.includes(meId) && !a.jawaban.some((j) => j.userId === meId);
  const canCancel = live && a.status === 'menunggu' && a.mintaOleh === meId;
  return (
    <div className={`iap-card ${a.status}${mine ? ' mine' : ''}`}>
      <div className="iap-card-h">
        <b>{a.judul}</b>
        <span className="iap-card-tools">
          <button type="button" className="btn btn-outline btn-sm" disabled={printing} onClick={() => void printForm('print')} title={tr('Cetak formulir persetujuan')}>🖨 {tr('Cetak')}</button>
          <button type="button" className="btn btn-outline btn-sm" disabled={printing} onClick={() => void printForm('pdf')} title={tr('Unduh PDF formulir persetujuan')}>⤓ PDF</button>
          <span className={`badge ${meta.badge}`}>{tr(meta.label)}</span>
        </span>
      </div>
      {a.detail && <div className="iap-detail">{a.detail}</div>}
      <div className="field-note" style={{ margin: '2px 0 6px' }}>{tr('Diminta')} {a.mintaNama} · {formatDateTimeID(a.at)}</div>
      <ul className="iap-voters">
        {a.penyetujuIds.map((id) => {
          const j = a.jawaban.find((x) => x.userId === id);
          const u = roster.find((x) => x.id === id);
          return (
            <li key={id}>
              <span className={`iap-dot ${j ? j.keputusan : 'menunggu'}`} aria-hidden="true">{j ? (j.keputusan === 'setuju' ? '✓' : '✕') : '…'}</span>
              <span className="iap-who"><b>{nameOf(roster, id)}</b>{u ? <span className="muted"> · {ROLE_LABELS[u.role] || u.role}{u.cabang ? ` ${u.cabang}` : ''}</span> : null}</span>
              <span className="iap-ans">
                {j ? (
                  <>
                    <b className={j.keputusan === 'setuju' ? 'ok' : 'bad'}>{j.keputusan === 'setuju' ? tr('Setuju') : tr('Tidak setuju')}</b>
                    {j.alasan ? ` — ${j.alasan}` : ''}
                    <span className="muted"> · {formatDateTimeID(j.at)}</span>
                  </>
                ) : (
                  <span className="muted">{a.status === 'menunggu' ? tr('belum menjawab') : '-'}</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {mine && (
        <div className="iap-answer">
          <label htmlFor={`iap-${a.id}`}>{tr('Alasan / catatan')} <span className="muted">({tr('wajib bila Tidak')})</span></label>
          <textarea id={`iap-${a.id}`} rows={2} value={alasan} maxLength={500} onChange={(e) => setAlasan(e.target.value)} placeholder={tr('cth. Setuju, HB450 setara untuk aplikasi chute ini — informasikan ke customer.')} />
          <div className="issue-row">
            <button type="button" className="btn btn-primary btn-sm iap-yes" disabled={busy} onClick={() => void onPut({ action: 'jawab_setuju', approvalId: a.id, keputusan: 'setuju', alasan }, 'Anda menyetujui permintaan ini')}>
              ✓ {tr('Setuju')}
            </button>
            <button type="button" className="btn btn-outline btn-sm iap-no" disabled={busy || alasan.trim().length < 5} title={alasan.trim().length < 5 ? tr('Tulis alasan dulu (min. 5 karakter)') : undefined} onClick={() => void onPut({ action: 'jawab_setuju', approvalId: a.id, keputusan: 'tolak', alasan }, 'Anda tidak menyetujui permintaan ini')}>
              ✕ {tr('Tidak setuju')}
            </button>
          </div>
        </div>
      )}
      {canCancel && (
        <button type="button" className="link-btn" disabled={busy} onClick={() => void onPut({ action: 'batal_setuju', approvalId: a.id }, 'Permintaan dibatalkan')}>
          {tr('Batalkan permintaan')}
        </button>
      )}
    </div>
  );
}
