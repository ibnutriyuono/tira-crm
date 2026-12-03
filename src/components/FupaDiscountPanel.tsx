'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { formatDateID } from '@/lib/format';
import { getSocket } from '@/lib/socket-client';
import { useDataStore } from '@/store/useDataStore';
import { useT } from '@/store/useLangStore';

interface Line {
  idx: number;
  below: boolean;
  ref: number | null;
  refSrc?: 'rfq' | 'stok';
  discount: number | null;
  uom?: string;
}
export interface FupaDiscount {
  needs: boolean;
  noProspect?: boolean;
  self?: boolean;
  marginSe: number;
  level: string | null;
  levelLabel: string;
  maxDiscount: number | null;
  rugi?: boolean;
  lowestMargin?: number | null;
  below: number;
  checked: number;
  lines: Line[];
  uraian: string[];
  approval: { id: string; status: string; source: string; level: string; decidedByName: string | null; decisionNote: string | null; decidedAt: string | null; createdAt: string; covers: boolean } | null;
}

const fmt1 = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 1 });

/**
 * Cek diskon FUP A: harga PO prospek dibanding harga jual Purchasing / saran
 * stok. Diskon di atas batas Sales perlu persetujuan bertingkat (BM / GM / VP)
 * seperti Surat Penawaran; selama belum disetujui FUP A tidak bisa dikirim ke
 * Purchasing. `ensureSaved` menyimpan draft dulu supaya pengajuan menempel ke FUP A.
 */
export function FupaDiscountPanel({
  prospectId,
  nomor,
  canEdit,
  ensureSaved,
  onStatus,
}: {
  prospectId: string | null;
  nomor: string;
  canEdit: boolean;
  ensureSaved: () => Promise<string | null>;
  onStatus: (s: FupaDiscount | null) => void;
}) {
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const [st, setSt] = useState<FupaDiscount | null>(null);
  const [alasan, setAlasan] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!prospectId) {
      setSt(null);
      onStatus(null);
      return;
    }
    try {
      const r = await api.post<FupaDiscount>('/api/fupas/discount', { prospectId });
      const v = r.noProspect ? null : r;
      setSt(v);
      onStatus(v);
    } catch {
      setSt(null);
      onStatus(null);
    }
  }, [prospectId, onStatus]);

  useEffect(() => {
    void load();
    const s = getSocket();
    const h = () => void load();
    s.on('marginApproval:updated', h);
    return () => {
      s.off('marginApproval:updated', h);
    };
  }, [load]);

  async function ajukan() {
    if (alasan.trim().length < 5) return toast(tr('Tulis alasan diskon (min. 5 karakter).'), 'error');
    setBusy(true);
    try {
      const fupaId = await ensureSaved();
      if (!fupaId) return;
      const r = await api.post<FupaDiscount>('/api/fupas/discount', { prospectId, fupaId, nomor, ajukan: true, alasan: alasan.trim() });
      setSt(r);
      onStatus(r);
      setAlasan('');
      toast(`${tr('Persetujuan diskon diajukan ke')} ${r.levelLabel || st?.levelLabel || ''}`, 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal mengajukan', 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!st || (!st.below && !st.checked)) return null;
  const below = st.lines.filter((l) => l.below);
  const a = st.approval;

  if (!st.below) {
    return (
      <div className="fa-disc ok">
        <b>{tr('Harga PO sesuai')}</b> — {tr('semua item di atas batas harga Sales')} ({st.checked} {tr('item dicek')}).
      </div>
    );
  }
  if (!st.needs) {
    return (
      <div className="fa-disc ok">
        <b>{tr('Harga PO di bawah batas Sales')}{st.lowestMargin != null ? ` (${tr('margin')} ${fmt1(st.lowestMargin)}%)` : ''}</b> —{' '}
        {a?.covers && a.status === 'disetujui'
          ? `${tr('sudah disetujui')} ${a.decidedByName || ''}${a.decidedAt ? ` ${formatDateID(a.decidedAt)}` : ''}${a.source === 'penawaran' ? ` ${tr('(persetujuan penawaran)')}` : ''}.`
          : `${tr('dalam wewenang Anda')} (${st.levelLabel}).`}
      </div>
    );
  }
  return (
    <div className="fa-disc warn" role="status">
      <div>
        <b>{tr('Perlu persetujuan harga')} {st.levelLabel}</b> — {tr('harga PO')} {st.below} {tr('item di bawah batas harga Sales')}{st.lowestMargin != null ? ` (${tr('margin terendah')} ${fmt1(st.lowestMargin)}%)` : ''}{st.rugi ? `, ${tr('ada yang di bawah HPP')}` : ''}. {tr('FUP A belum bisa dikirim ke Purchasing sebelum disetujui.')}
      </div>
      <div className="table-wrap">
      <table className="simple-table fa-disc-tbl">
        <thead>
          <tr>
            <th>{tr('Material')}</th>
            <th className="r">{tr('Harga jual acuan')}</th>
            <th className="r">{tr('Diskon')}</th>
          </tr>
        </thead>
        <tbody>
          {below.map((l) => (
            <tr key={l.idx}>
              <td>{st.uraian[l.idx] || `Item ${l.idx + 1}`}</td>
              <td className="r mono">
                {l.ref != null ? `Rp ${Math.round(l.ref).toLocaleString('id-ID')}` : '–'}
                {l.uom ? ` /${l.uom.toLowerCase()}` : ''} <small className="muted">{l.refSrc === 'stok' ? tr('saran stok') : tr('Purchasing')}</small>
              </td>
              <td className="r mono"><b>{l.discount == null ? '–' : `${fmt1(l.discount)}%`}</b></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {a?.status === 'menunggu' ? (
        <div className="fa-disc-wait">
          {tr('Menunggu persetujuan')} {st.levelLabel} — {tr('diajukan')} {formatDateID(a.createdAt)}. {tr('Anda akan diberi notifikasi saat diputuskan.')}
        </div>
      ) : (
        <>
          {a?.status === 'ditolak' && (
            <div className="fa-disc-rej">
              {tr('Pengajuan sebelumnya ditolak')} {a.decidedByName || ''}{a.decisionNote ? `: ${a.decisionNote}` : ''}. {tr('Revisi harga PO di prospek atau ajukan lagi dengan alasan baru.')}
            </div>
          )}
          {canEdit && (
            <div className="fa-disc-form">
              <label htmlFor="fa-disc-alasan" className="sr-only">{tr('Alasan diskon')}</label>
              <input id="fa-disc-alasan" type="text" value={alasan} maxLength={500} onChange={(e) => setAlasan(e.target.value)} placeholder={tr('Alasan diskon, mis. harga kontrak tahunan / bersaing dengan kompetitor')} />
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void ajukan()}>
                {busy ? tr('Mengajukan…') : `${tr('Ajukan persetujuan')} ${st.levelLabel}`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
