'use client';

import { useState } from 'react';
import { api } from '@/lib/api-client';
import { PURCH_ISSUE_CATS, URGENSI, type PipelineIssue } from '@/lib/issues';
import { useDataStore } from '@/store/useDataStore';
import { useUiStore } from '@/store/useUiStore';
import { useT } from '@/store/useLangStore';
import { MaxToggle, useModalMax } from '../Modal';
import { PjPicker, useRoster } from '../issues/shared';
import { ApprovalRequestFields } from '../issues/IssueApprovals';
import type { ApprovalInput } from '@/lib/issue-approval';

export interface PurchIssueTarget {
  /** RFQ / FUP A / FUP B, atau PO (prospek) dari tab PO Indent. */
  rfqId?: string;
  fupaId?: string;
  fupbId?: string;
  prospectId?: string;
  noDoc: string;
  cabang: string;
  customer: string;
  sales?: string;
  hasProspect: boolean;
  items: string[];
}

/**
 * ⚑ Laporkan masalah dari Purchasing — langsung menjadi masalah terbuka
 * (tanpa menunggu GM Operation). Purchasing men-tag PIC penanggung jawab
 * (minimal satu); GM Operation ikut hanya bila di-tag. Sales pemilik
 * prospek diberi tahu.
 */
export function PurchIssueModal({ target, onClose }: { target: PurchIssueTarget; onClose: () => void }) {
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const [kategori, setKategori] = useState('');
  const [maxed, toggleMax] = useModalMax('Laporkan masalah');
  const [picked, setPicked] = useState<string[]>([]);
  const [ket, setKet] = useState('');
  const [solusi, setSolusi] = useState('');
  const [urgensi, setUrgensi] = useState('sedang');
  const [err, setErr] = useState('');
  const [pics, setPics] = useState<string[]>([]);
  const [targetDate, setTargetDate] = useState('');
  const [approval, setApproval] = useState<ApprovalInput | null>(null);
  const roster = useRoster();
  const pickable = roster.filter((u) => !u.paused);
  const [busy, setBusy] = useState(false);

  // Usulan PIC dari kategori (hanya bila belum ada yang di-tag): Sales pemilik dokumen / BM cabangnya.
  function pickKategori(k: string) {
    setKategori(k);
    if (pics.length) return;
    const roles = PURCH_ISSUE_CATS.find((c) => c.key === k)?.pjRoles || [];
    const up = (x: string | null | undefined) => (x || '').trim().toUpperCase();
    const sug = pickable.filter(
      (u) =>
        (roles.includes('sales') && u.role === 'sales' && !!target.sales && up(u.name) === up(target.sales)) ||
        (roles.includes('bm') && u.role === 'bm' && up(u.cabang) === up(target.cabang)),
    );
    if (sug.length) setPics(sug.map((u) => u.id));
  }

  async function send() {
    if (!kategori) return setErr('Pilih kategori masalah.');
    if (ket.trim().length < 10) return setErr('Isi uraian masalah (min. 10 karakter).');
    if (!pics.length) return setErr('Tag minimal satu PIC penanggung jawab.');
    setBusy(true);
    setErr('');
    try {
      const r = await api.post<{ issue: PipelineIssue }>('/api/pipeline-issues', {
        mode: 'purch',
        rfqId: target.rfqId,
        fupaId: target.fupaId,
        fupbId: target.fupbId,
        prospectId: target.prospectId,
        pjIds: pics,
        targetDate: targetDate || undefined,
        ...(approval ? { persetujuan: approval } : {}),
        kategori,
        keterangan: ket,
        solusi,
        urgensi,
        items: picked,
      });
      useDataStore.getState().upsertIssue(r.issue);
      toast(`Masalah ${target.noDoc} dibuka — PIC & GM Operation diberi tahu`, 'success');
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`pi-hist-back${maxed ? ' max' : ''}`}>
      <div className={`pi-hist pm${maxed ? ' max' : ''}`} role="dialog" aria-modal="true" aria-label={tr("Laporkan masalah")}>
        <div className="pi-hist-head">
          <b>⚑ {tr("Laporkan masalah —")} {target.noDoc}</b>
          <span className="pi-hist-tools">
            <MaxToggle on={maxed} onToggle={toggleMax} />
            <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Tutup")}>×</button>
          </span>
        </div>
        <label>{tr("Kategori *")}</label>
        <div className="sa-pills">
          {PURCH_ISSUE_CATS.map((c) => (
            <button key={c.key} type="button" className={kategori === c.key ? 'on' : ''} aria-pressed={kategori === c.key} onClick={() => pickKategori(c.key)}>
              {tr(c.label)}
            </button>
          ))}
        </div>
        {target.items.length > 0 && (
          <>
            <label>{tr("Item terkait")}</label>
            <div className="vr-items">
              {target.items.map((it) => (
                <label key={it}>
                  <input type="checkbox" checked={picked.includes(it)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, it] : x.filter((y) => y !== it)))} /> {it}
                </label>
              ))}
            </div>
          </>
        )}
        <label>{tr("Uraian masalah *")}</label>
        <textarea rows={3} value={ket} onChange={(e) => setKet(e.target.value)} placeholder={tr("cth. Harga mill naik 8% mulai November; penawaran vendor lama tidak berlaku lagi.")} />
        <label>{tr("Usulan solusi (opsional)")}</label>
        <input type="text" value={solusi} onChange={(e) => setSolusi(e.target.value)} placeholder={tr("cth. Tawarkan grade alternatif HB450 yang ready")} />
        <label>{tr("Tag PIC (penanggung jawab) *")} · {pics.length} {tr("orang")}</label>
        <PjPicker value={pics} onChange={setPics} roster={pickable} suggested={[]} />
        <div className="field-note" style={{ margin: '4px 0 0' }}>{tr("Minimal satu PIC; PIC pertama = PJ utama. GM Operation ikut hanya bila di-tag.")}</div>
        <div className="form-grid" style={{ marginTop: 6 }}>
          <div>
            <label>{tr("Urgensi")}</label>
            <div className="sa-pills">
              {URGENSI.map((u) => (
                <button key={u.key} type="button" className={urgensi === u.key ? 'on' : ''} onClick={() => setUrgensi(u.key)}>{tr(u.label)}</button>
              ))}
            </div>
          </div>
          <div>
            <label>{tr("Target selesai")}</label>
            <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
          </div>
        </div>
        <ApprovalRequestFields value={approval} onChange={setApproval} cabang={target.cabang} />
        <div className="pm-route">
          <div>{tr("Langsung dibuka sebagai masalah")} {target.hasProspect ? <>{tr("di prospek")} <b>{target.customer}</b></> : tr("(dokumen tanpa prospek — diskusi di thread dokumen)")}</div>
          <div>{tr("Diberi tahu:")} {tr("semua PIC yang di-tag")}{target.sales ? ` · ${target.sales} ${tr('(Sales pemilik)')}` : ''}</div>
          <div>{tr("Belum ditangani 2 hari → diingatkan ke GM Operation; belum selesai 4 hari → GM Operation & VP. Pantau di tab ⚑ Masalah → Dilaporkan oleh saya.")}</div>
        </div>
        {err && <div className="form-error">{err}</div>}
        <div className="toolbar-row" style={{ marginTop: 10, marginBottom: 0, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>{tr("Batal")}</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={send}>{tr("Laporkan masalah")}</button>
        </div>
      </div>
    </div>
  );
}

/** Buka tab ⚑ Masalah pada laporan tertentu. */
export const focusIssue = (id: string) => useUiStore.setState({ issueFocus: { id } });
