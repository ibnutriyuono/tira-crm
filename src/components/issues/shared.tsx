'use client';

import { useEffect, useMemo, useState } from 'react';
import { useCan } from '@/hooks/useCan';
import { api } from '@/lib/api-client';
import { ROLE_LABELS, STATUS_META } from '@/lib/constants';
import { formatRupiah } from '@/lib/format';
import { buildGroupIndex, groupForCustomer } from '@/lib/kam';
import { localToday } from '@/lib/sales-activity';
import {
  HASIL_META,
  ISSUE_CATS,
  issueChat,
  ISSUE_STATUS_META,
  URGENSI,
  daysSince,
  isActiveIssue,
  issueCatLabel,
  urgensiLabel,
  type IssueHasil,
  type PipelineIssue,
  eskalasiLabel,
  issueLeadLabel,
} from '@/lib/issues';
import { canManagePurchIssue } from '@/lib/roles';
import type { Prospect } from '@/lib/types';
import { useDataStore } from '@/store/useDataStore';
import { ItemChat } from '../ItemChat';
import { openPurchDoc } from '@/hooks/useCrmSocket';

import { useT } from '@/store/useLangStore';
import { useUiStore } from '@/store/useUiStore';
import { ApprovalRequestFields, IssueApprovals } from './IssueApprovals';
import type { ApprovalInput } from '@/lib/issue-approval';
export interface RosterUser {
  id: string;
  username: string;
  name: string;
  role: string;
  cabang: string | null;
  se: string | null;
  paused?: boolean;
}

let rosterCache: RosterUser[] | null = null;
let rosterPromise: Promise<RosterUser[]> | null = null;
/** Daftar user (untuk memilih penanggung jawab), dimuat sekali per sesi. */
export function useRoster(): RosterUser[] {
  const [list, setList] = useState<RosterUser[]>(rosterCache || []);
  useEffect(() => {
    if (rosterCache) return;
    rosterPromise ||= api.get<{ roster: RosterUser[] }>('/api/users/roster').then((r) => (rosterCache = r.roster)).catch(() => []);
    let alive = true;
    rosterPromise.then((r) => alive && setList(r));
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

export const userLabel = (u: RosterUser) => `${u.name} · ${ROLE_LABELS[u.role] || u.role}${u.cabang ? ` ${u.cabang}` : ''}${u.paused ? ' · dijeda' : ''}`;
export const nameOf = (roster: RosterUser[], id: string) => roster.find((u) => u.id === id)?.name || '(user)';

const up = (s: string | null | undefined) => (s || '').trim().toUpperCase();

/** Usulan PJ otomatis per kategori (user id), dari role & cabang prospek. */
export function suggestPjIds(kategori: string, p: Pick<Prospect, 'cabang' | 'se' | 'customer'>, roster: RosterUser[], groups: ReturnType<typeof useDataStore.getState>['customerGroups']): string[] {
  const roles = ISSUE_CATS.find((c) => c.key === kategori)?.pjRoles || [];
  const out: string[] = [];
  roles.forEach((r) => {
    if (r === 'kam') {
      const g = groupForCustomer(buildGroupIndex(groups), p.customer);
      if (g?.ketuaId) out.push(g.ketuaId);
      return;
    }
    roster
      .filter((u) => {
        if (u.paused) return false;
        if (r === 'purchasing') return u.role === 'purchasing';
        if (r === 'sales') return u.role === 'sales' && up(u.se) === up(p.se);
        return u.role === r && up(u.cabang) === up(p.cabang);
      })
      .forEach((u) => out.push(u.id));
  });
  return Array.from(new Set(out)).slice(0, 4);
}

export function issueAgeText(i: PipelineIssue, today = localToday()): string {
  if (i.status === 'selesai') return 'selesai';
  const d = daysSince(i.dilaporAt || i.createdAt, today);
  return d ? `${d} hari` : 'baru';
}

/** Badge ⚑ di kartu/tabel prospek bila ada masalah aktif. */
export function IssueBadge({ prospectId, compact }: { prospectId: string; compact?: boolean }) {
  const issue = useDataStore((s) => s.issues.find((i) => i.prospectId === prospectId && isActiveIssue(i)));
  if (!issue) return null;
  const usulan = issue.status === 'usulan';
  const text = usulan ? `Diajukan ke ${issueLeadLabel(issue)}` : `${compact ? '' : `${issueCatLabel(issue.kategori)} · `}${issueAgeText(issue)}`;
  return (
    <span className={`badge ${usulan ? 'violet' : 'rust'} issue-badge`} title={`Masalah: ${issueCatLabel(issue.kategori)} — ${ISSUE_STATUS_META[issue.status].label}. ${issue.keterangan}`}>
      ⚑ {text}
    </span>
  );
}

function plusDays(n: number) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** PJ: chip user + tambah user dari daftar; PJ pertama = utama. */
export function PjPicker({ value, onChange, roster, suggested, disabled, addLabel, noPrimary, emptyLabel }: { value: string[]; onChange: (v: string[]) => void; roster: RosterUser[]; suggested: string[]; disabled?: boolean; addLabel?: string; noPrimary?: boolean; emptyLabel?: string }) {
  const tr = useT();
  return (
    <div className="issue-pj">
      <div className="issue-pj-chips">
        {value.length === 0 && <span className="field-note" style={{ margin: 0 }}>{emptyLabel || tr("Belum ada penanggung jawab.")}</span>}
        {value.map((id, i) => {
          const u = roster.find((x) => x.id === id);
          return (
            <span key={id} className="kam-chip">
              {u ? u.name : tr("(user)")}
              <span className="issue-pj-role">{u ? `${ROLE_LABELS[u.role] || u.role}${u.cabang ? ` ${u.cabang}` : ''}` : ''}</span>
              {i === 0 && !noPrimary ? <span className="badge steel issue-pj-tag">{tr("utama")}</span> : suggested.includes(id) ? <span className="badge amber issue-pj-tag">{tr("usulan")}</span> : null}
              {!disabled && (
                <button type="button" aria-label={`Hapus ${u?.name || ''}`} onClick={() => onChange(value.filter((x) => x !== id))}>
                  ×
                </button>
              )}
            </span>
          );
        })}
      </div>
      {!disabled && (
        <select value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
          <option value="">{addLabel || tr("+ Tambah penanggung jawab (pilih user)…")}</option>
          {roster.filter((u) => !value.includes(u.id) && u.role !== 'admin').map((u) => (
            <option key={u.id} value={u.id}>{userLabel(u)}</option>
          ))}
        </select>
      )}
    </div>
  );
}

/**
 * Form masalah:
 *  - "lapor"  : BM membuat laporan resmi (PJ wajib);
 *  - "usulan" : Sales mengajukan ke BM (tanpa PJ);
 *  - "terima" : BM memproses usulan Sales (isi PJ lalu Buat laporan, atau Tolak).
 */
export function IssueForm({ mode, prospect, issue, kategoriAwal, saran, onDone, onCancel }: {
  mode: 'lapor' | 'usulan' | 'terima';
  prospect: Prospect;
  issue?: PipelineIssue | null;
  kategoriAwal?: string;
  saran?: string | null;
  onDone: (i: PipelineIssue) => void;
  onCancel: () => void;
}) {
  const tr = useT();
  const roster = useRoster();
  const groups = useDataStore((s) => s.customerGroups);
  const toast = useDataStore((s) => s.toast);
  const [kategori, setKategori] = useState(issue?.kategori || kategoriAwal || 'harga');
  const [urgensi, setUrgensi] = useState(issue?.urgensi || 'sedang');
  const [keterangan, setKeterangan] = useState(issue?.keterangan || '');
  const [targetDate, setTargetDate] = useState(issue?.targetDate || plusDays(3));
  const [sug, setSug] = useState<string[]>([]);
  const [pjIds, setPjIds] = useState<string[]>([]);
  const [alasan, setAlasan] = useState('');
  const [busy, setBusy] = useState(false);
  const [approval, setApproval] = useState<ApprovalInput | null>(null);
  const withPj = mode !== 'usulan';

  // Usulan PJ awal setelah daftar user termuat.
  const [seeded, setSeeded] = useState(false);
  if (withPj && !seeded && roster.length) {
    const s = suggestPjIds(kategori, prospect, roster, groups);
    setSug(s);
    setPjIds(s);
    setSeeded(true);
  }

  function pickKategori(k: string) {
    setKategori(k);
    if (!withPj) return;
    const manual = pjIds.filter((id) => !sug.includes(id));
    const s = suggestPjIds(k, prospect, roster, groups);
    setSug(s);
    setPjIds([...s, ...manual.filter((id) => !s.includes(id))]);
  }

  async function submit() {
    setBusy(true);
    try {
      const body = { kategori, urgensi, keterangan, targetDate, pjIds, ...(mode !== 'terima' && approval ? { persetujuan: approval } : {}) };
      const r =
        mode === 'terima' && issue
          ? await api.put<{ issue: PipelineIssue }>(`/api/pipeline-issues/${issue.id}`, { action: 'terima', ...body })
          : await api.post<{ issue: PipelineIssue }>('/api/pipeline-issues', { mode, prospectId: prospect.id, saran: saran || undefined, ...body });
      useDataStore.getState().upsertIssue(r.issue);
      toast(mode === 'usulan' ? 'Masalah diajukan ke BM' : 'Masalah dilaporkan — penanggung jawab diberi tahu', 'success');
      onDone(r.issue);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    if (!issue) return;
    setBusy(true);
    try {
      const r = await api.put<{ issue: PipelineIssue }>(`/api/pipeline-issues/${issue.id}`, { action: 'tolak', alasan });
      useDataStore.getState().upsertIssue(r.issue);
      toast('Usulan ditolak — Sales diberi tahu', 'success');
      onDone(r.issue);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menolak', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="issue-form">
      <div className="issue-form-head">
        <b>{mode === 'usulan' ? tr("⚑ Ajukan masalah ke BM") : mode === 'terima' ? `⚑ Proses usulan dari ${issue?.diajukanNama || 'Sales'}` : tr("⚑ Laporkan masalah")}</b>
        <span className="field-note" style={{ margin: 0 }}>
          {prospect.customer} · <span className="mono">{formatRupiah(Number(prospect.value) || 0)}</span> · {prospect.se || '-'} {prospect.cabang || ''}
        </span>
      </div>
      <label>{tr("Kategori masalah *")}</label>
      <div className="sa-pills">
        {ISSUE_CATS.filter((c) => !c.purch || c.key === kategori).map((c) => (
          <button key={c.key} type="button" className={kategori === c.key ? 'on' : ''} aria-pressed={kategori === c.key} onClick={() => pickKategori(c.key)}>
            {c.label}
          </button>
        ))}
      </div>
      {withPj && (
        <>
          <label>{tr("Penanggung jawab * ·")} {pjIds.length} {tr("orang")}</label>
          <PjPicker value={pjIds} onChange={setPjIds} roster={roster} suggested={sug} />
          <div className="field-note" style={{ margin: 0 }}>{tr("Usulan otomatis dari kategori — boleh dihapus atau ditambah user lain. Semua PJ mendapat notifikasi & ikut diskusi kartu; yang pertama = PJ utama.")}</div>
        </>
      )}
      <div className="form-grid" style={{ marginTop: 6 }}>
        <div>
          <label>{tr("Urgensi")}</label>
          <div className="sa-pills">
            {URGENSI.map((u) => (
              <button key={u.key} type="button" className={urgensi === u.key ? 'on' : ''} aria-pressed={urgensi === u.key} onClick={() => setUrgensi(u.key)}>
                {u.label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label>{tr("Target selesai")}</label>
          <input type="date" value={targetDate || ''} onChange={(e) => setTargetDate(e.target.value)} />
        </div>
      </div>
      <label>{tr("Keterangan *")}</label>
      <textarea value={keterangan} onChange={(e) => setKeterangan(e.target.value)} placeholder={tr("cth. Customer minta harga ≤ 105rb/kg seperti repeat order lalu; harga baru 118rb/kg.")} rows={3} />
      <div className="field-note" style={{ margin: 0 }}>
        {mode === 'usulan' ? tr("BM akan menerima notifikasi dan membuat laporan resmi (menentukan penanggung jawab).") : tr("Belum ditangani 2 hari → notifikasi ke BM; belum selesai 4 hari → RM & GM. Lampiran: unggah di bagian Lampiran prospek.")}
      </div>
      {mode !== 'terima' && <ApprovalRequestFields value={approval} onChange={setApproval} cabang={prospect.cabang} />}
      {mode === 'terima' && (
        <div className="issue-reject">
          <input type="text" value={alasan} onChange={(e) => setAlasan(e.target.value)} placeholder={tr("Alasan bila usulan ditolak…")} />
          <button type="button" className="btn btn-outline btn-sm" disabled={busy || alasan.trim().length < 5} onClick={reject}>
            {tr("Tolak usulan")}
          </button>
        </div>
      )}
      <div className="issue-form-actions">
        <button type="button" className="btn btn-outline btn-sm" onClick={onCancel} disabled={busy}>
          {tr("Batal")}
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={submit} disabled={busy}>
          {mode === 'usulan' ? tr("Ajukan ke BM") : tr("Laporkan masalah")}
        </button>
      </div>
    </div>
  );
}

/** Kartu persetujuan di detail masalah (tidak tampil bila tidak ada & user tidak terlibat). */
function ApprovalsCard({ issue }: { issue: PipelineIssue }) {
  return (
    <div className="issue-card iap-wrap">
      <IssueApprovals issue={issue} />
    </div>
  );
}

/** Buka detail FUP B (dokumen asal laporan Purchasing). */
function openFupb(id: string) {
  useUiStore.setState({ fupbCtx: { id, view: 'detail' } });
  useUiStore.getState().openModal('fupb');
}

/** Panel detail masalah: ringkasan prospek (baca), dokumen terkait, laporan, diskusi kartu, tindak lanjut. */
export function IssueDetail({ issue }: { issue: PipelineIssue }) {
  const tr = useT();
  const roster = useRoster();
  const me = useDataStore((s) => s.currentUser);
  const realProspect = useDataStore((s) => s.prospects.find((p) => p.id === issue.prospectId)) || null;
  // Laporan Purchasing atas RFQ tanpa prospek: kartu pengganti (hanya untuk tampilan & proses usulan).
  const chat = issueChat(issue);
  const prospect = realProspect || (chat.entity !== 'prospect' ? ({ id: issue.prospectId, customer: issue.customer, value: 0, se: issue.se, cabang: issue.cabang, status: 2, uraian: '' } as unknown as Prospect) : null);
  const rfqs = useDataStore((s) => s.rfqs);
  const fupas = useDataStore((s) => s.fupas);
  const toast = useDataStore((s) => s.toast);
  const [solusi, setSolusi] = useState('');
  const [hasil, setHasil] = useState<IssueHasil>('deal');
  const [editPj, setEditPj] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [terima, setTerima] = useState(false);
  const canE = useCan('masalah', 'e');

  const docs = useMemo(() => {
    const list: { kind: 'RFQ' | 'FUPA' | 'FUPB'; id: string; no: string }[] = [
      ...rfqs.filter((r) => r.prospectId === issue.prospectId || (issue.docJenis === 'rfq' && r.id === issue.docId)).map((r) => ({ kind: 'RFQ' as const, id: r.id, no: r.noRfq || 'RFQ' })),
      ...fupas.filter((f) => f.prospectId === issue.prospectId || (issue.docJenis === 'fupa' && f.id === issue.docId)).map((f) => ({ kind: 'FUPA' as const, id: f.id, no: f.noFupa || 'FUP A' })),
    ];
    // FUP B (tanpa prospek): dokumen asal laporan Purchasing.
    if (issue.docJenis === 'fupb' && issue.docId) list.push({ kind: 'FUPB', id: issue.docId, no: issue.noDoc || 'FUP B' });
    return list.filter((d, i) => list.findIndex((x) => x.id === d.id) === i);
  }, [rfqs, fupas, issue.prospectId, issue.docJenis, issue.docId, issue.noDoc]);
  const isBm = !!me && (me.role === 'admin' || (issue.sumber === 'purchasing' ? canManagePurchIssue(me.role) : me.role === 'bm' && up(me.cabang) === up(issue.cabang)));
  const isPj = !!me && issue.pjIds.includes(me.id);
  const canHandle = canE && (isPj || isBm);
  const st = ISSUE_STATUS_META[issue.status];

  async function act(action: string, extra: Record<string, unknown> = {}, ok = 'Tersimpan') {
    setBusy(true);
    try {
      const r = await api.put<{ issue: PipelineIssue }>(`/api/pipeline-issues/${issue.id}`, { action, ...extra });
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
    <div className="issue-detail">
      <div className="issue-card">
        <div className="issue-detail-head">
          <div>
            <div className="kam-title" style={{ fontSize: 22 }}>{issue.customer}</div>
            <div className="field-note" style={{ margin: 0 }}>
              {realProspect ? tr("Prospek · hanya baca") : tr("Dokumen tanpa prospek")}
              {realProspect?.uraian ? ` · ${realProspect.uraian}` : ''}
              {issue.sumber === 'purchasing' && <span className="badge violet" style={{ marginLeft: 6 }}>{tr("Laporan Purchasing")} · {issue.noDoc}</span>}
            </div>
          </div>
          <span className={`badge ${st.badge}`}>{st.label}</span>
        </div>
        <div className="issue-facts">
          <div><span className="kam-role">{tr("NILAI PROSPEK")}</span><b className="mono">{realProspect ? formatRupiah(Number(realProspect.value) || 0) : '-'}</b></div>
          <div><span className="kam-role">TAHAP</span><b>{realProspect ? stageLabel(realProspect.status) : '-'}</b></div>
          <div><span className="kam-role">{tr("SALES · CABANG")}</span><b>{issue.se || '-'} · {issue.cabang || '-'}</b></div>
          <div><span className="kam-role">{tr("TARGET SELESAI")}</span><b>{issue.targetDate || '-'}</b></div>
        </div>
        <div className="issue-docs">
          <span className="kam-role">{tr("DOKUMEN TERKAIT")}</span>
          {docs.length === 0 ? (
            <span className="field-note" style={{ margin: 0 }}>{tr("— belum ada RFQ / FUP A / FUP B")}</span>
          ) : (
            docs.map((d) => (
              <button key={d.id} type="button" className="issue-doc" onClick={() => (d.kind === 'FUPB' ? openFupb(d.id) : openPurchDoc(d.kind as 'RFQ' | 'FUPA', d.id))}>
                {d.no} ↗
              </button>
            ))
          )}
        </div>
        <div className="issue-report">
          <div>
            <b>⚑ {issueCatLabel(issue.kategori)}</b> <span className={`badge ${URGENSI.find((u) => u.key === issue.urgensi)?.badge || 'slate'}`}>{urgensiLabel(issue.urgensi)}</span>{' '}
            <span className="field-note" style={{ margin: 0, display: 'inline' }}>
              {issue.status === 'usulan' ? `diajukan ${issue.diajukanNama || '-'}` : `dilaporkan ${issue.dilaporNama || '-'}${issue.diajukanNama ? ` (usulan ${issue.diajukanNama})` : ''}`} · {issueAgeText(issue)}
              {issue.eskalasi ? ` · ↑ dieskalasi ${eskalasiLabel(issue)}` : ''}
            </span>
          </div>
          <div style={{ marginTop: 3 }}>{issue.keterangan}</div>
          {issue.pjIds.length > 0 && <div className="field-note" style={{ margin: '4px 0 0' }}>{tr("Penanggung jawab:")} {issue.pjIds.map((id, i) => `${nameOf(roster, id)}${i === 0 ? ' (utama)' : ''}`).join(', ')}</div>}
          {issue.status === 'ditolak' && <div className="field-note" style={{ margin: '4px 0 0' }}>{tr("Ditolak:")} {issue.alasanTolak}</div>}
          {issue.status === 'selesai' && <div className="issue-done">✓ {issue.solusi} · {issue.hasil ? HASIL_META[issue.hasil] : ''} ({issue.selesaiNama})</div>}
        </div>
      </div>

      <ApprovalsCard issue={issue} />

      <div className="issue-card">
        <div className="issue-detail-head" style={{ marginBottom: 6 }}>
          <b>{tr("Diskusi")}</b>
          <span className="field-note" style={{ margin: 0 }}>{chat.entity === 'prospect' ? tr("thread yang sama dengan Diskusi di kartu prospek") : tr("thread Diskusi dokumen")}</span>
        </div>
        <ItemChat entity={chat.entity} entityId={chat.id} />
      </div>

      {issue.status === 'usulan' && isBm && canE && (
        <div className="issue-card">
          {terima && prospect ? (
            <IssueForm mode="terima" prospect={prospect} issue={issue} onDone={() => setTerima(false)} onCancel={() => setTerima(false)} />
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setTerima(true)} disabled={!prospect}>
              {tr("Proses usulan (tentukan PJ / tolak)")}
            </button>
          )}
        </div>
      )}

      {(issue.status === 'open' || issue.status === 'proses') && (
        <div className="issue-card issue-actions">
          <b>{tr("Tindak lanjut")}</b>
          {canHandle ? (
            <>
              {issue.status === 'open' && (
                <div className="issue-row">
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act('tangani', {}, 'Status → Ditangani')}>
                    {tr("Tangani")}
                  </button>
                  <span className="field-note" style={{ margin: 0 }}>{tr("Status → Ditangani; Sales, BM & PJ lain diberi tahu.")}</span>
                </div>
              )}
              <label>{tr("Solusi *")}</label>
              <textarea rows={2} value={solusi} onChange={(e) => setSolusi(e.target.value)} placeholder={tr("cth. Stok plate 6 mm tersedia di vendor — kirim 10 hari, harga sudah dikirim di RFQ.")} />
              <div className="issue-row">
                <span className="kam-role">HASIL</span>
                <div className="sa-pills">
                  {(Object.keys(HASIL_META) as IssueHasil[]).map((h) => (
                    <button key={h} type="button" className={hasil === h ? 'on' : ''} aria-pressed={hasil === h} onClick={() => setHasil(h)}>
                      {HASIL_META[h]}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ marginLeft: 'auto' }}
                  disabled={busy || solusi.trim().length < 5}
                  onClick={async () => {
                    if (await act('selesai', { solusi, hasil }, 'Masalah ditandai selesai')) setSolusi('');
                  }}
                >
                  {tr("Tandai Selesai")}
                </button>
              </div>
            </>
          ) : (
            <span className="field-note" style={{ margin: 0 }}>{tr("Ditangani oleh penanggung jawab. Anda bisa ikut berdiskusi di atas.")}</span>
          )}
          {isBm && canE && (
            <div style={{ marginTop: 8 }}>
              {editPj ? (
                <>
                  <label>{tr("Ubah penanggung jawab")}</label>
                  <PjPicker value={editPj} onChange={setEditPj} roster={roster} suggested={[]} />
                  <div className="issue-row">
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditPj(null)}>{tr("Batal")}</button>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy || !editPj.length} onClick={async () => { if (await act('ubah', { pjIds: editPj }, 'Penanggung jawab diperbarui')) setEditPj(null); }}>
                      {tr("Simpan PJ")}
                    </button>
                  </div>
                </>
              ) : (
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditPj(issue.pjIds)}>{tr("Ubah penanggung jawab")}</button>
              )}
            </div>
          )}
          <span className="field-note" style={{ margin: 0 }}>{tr("Penanggung jawab hanya mengubah status masalah & berdiskusi — data prospek tetap milik Sales.")}</span>
        </div>
      )}
    </div>
  );
}

export const stageLabel = (s: number | string) => STATUS_META[Number(s)]?.label || String(s);
