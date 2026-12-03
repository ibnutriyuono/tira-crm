'use client';

import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../Modal';
import { api } from '@/lib/api-client';
import { CABANG_LIST } from '@/lib/constants';
import { UNITS, UNIT_META, unitsForCabang, type CabangUnits, type UnitUsaha } from '@/lib/units';
import { useDataStore } from '@/store/useDataStore';
import { useUiStore } from '@/store/useUiStore';
import { useT } from '@/store/useLangStore';

/**
 * Pengaturan Unit & Cabang (Admin, VP Steel): unit usaha apa saja yang dijual
 * tiap cabang. Default semua cabang menjual ketiga unit; unit yang tidak
 * dicentang tidak muncul di pilihan prospek cabang itu. Cabang baru (mis.
 * workshop) bisa ditambahkan di sini.
 */
export function UnitCabangModal() {
  const tr = useT();
  const modal = useUiStore((s) => s.modal);
  const closeModal = useUiStore((s) => s.closeModal);
  const show = modal === 'unitCabang';
  const saved = useDataStore((s) => s.cabangUnits);
  const setCabangUnits = useDataStore((s) => s.setCabangUnits);
  const prospects = useDataStore((s) => s.prospects);
  const me = useDataStore((s) => s.currentUser);
  const toast = useDataStore((s) => s.toast);
  const canEdit = me?.role === 'admin' || (me?.role === 'vp' && !me.unitUsaha);
  const [draft, setDraft] = useState<CabangUnits>({});
  const [extra, setExtra] = useState<string[]>([]);
  const [baru, setBaru] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!show) return;
    setDraft(saved);
    setExtra([]);
    setBaru('');
  }, [show, saved]);

  const cabangs = useMemo(() => {
    const set = new Set<string>();
    [...CABANG_LIST, ...prospects.map((p) => p.cabang || ''), ...Object.keys(draft), ...extra].forEach((c) => {
      const k = c.trim().toUpperCase();
      if (k) set.add(k);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [prospects, draft, extra]);

  function toggle(cabang: string, u: UnitUsaha) {
    setDraft((d) => {
      const cur = unitsForCabang(d, cabang);
      const next = cur.includes(u) ? cur.filter((x) => x !== u) : [...cur, u];
      if (!next.length) {
        toast(tr('Minimal satu unit per cabang'), 'error');
        return d;
      }
      return { ...d, [cabang]: UNITS.filter((x) => next.includes(x)) };
    });
  }

  function addCabang() {
    const k = baru.trim().toUpperCase();
    if (!k) return;
    if (!cabangs.includes(k)) setExtra((e) => [...e, k]);
    setBaru('');
  }

  async function save() {
    setBusy(true);
    try {
      const r = await api.put<{ cabangUnits: CabangUnits }>('/api/settings/cabang-units', { cabangUnits: draft });
      setCabangUnits(r.cabangUnits);
      toast(tr('Unit per cabang disimpan'), 'success');
      closeModal();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      show={show}
      onClose={closeModal}
      title={tr('Unit Usaha & Cabang')}
      wide
      footer={
        <>
          <button type="button" className="btn btn-outline" onClick={closeModal}>{tr('Tutup')}</button>
          {canEdit && <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{tr('Simpan')}</button>}
        </>
      }
    >
      <p className="field-note" style={{ marginTop: 0 }}>
        {tr('Cabang memasarkan semua unit usaha. Hapus centang bila cabang tidak menjual unit tersebut — unit itu tidak muncul di pilihan prospek cabang itu. Prospek lama tidak berubah.')}
      </p>
      <div className="uc-legend">
        {UNITS.map((u) => (
          <span key={u}>
            <span className="pf-unit-tag" style={{ ['--u' as string]: UNIT_META[u].color }}>{u}</span> {UNIT_META[u].name} · {UNIT_META[u].produk}
          </span>
        ))}
      </div>
      <div className="table-wrap">
        <table className="simple-table uc-table">
          <thead>
            <tr>
              <th>{tr('Cabang')}</th>
              {UNITS.map((u) => (
                <th key={u} className="c">{u}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cabangs.map((c) => {
              const list = unitsForCabang(draft, c);
              return (
                <tr key={c}>
                  <td><b>{c}</b>{extra.includes(c) && <span className="badge steel" style={{ marginLeft: 6 }}>{tr('baru')}</span>}</td>
                  {UNITS.map((u) => (
                    <td key={u} className="c">
                      <input type="checkbox" aria-label={`${c} ${tr('menjual')} ${u}`} checked={list.includes(u)} disabled={!canEdit} onChange={() => toggle(c, u)} />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <div className="uc-add">
          <label htmlFor="uc-baru">{tr('Tambah cabang')}</label>
          <input id="uc-baru" type="text" value={baru} placeholder={tr('cth. WORKSHOP CIKARANG')} onChange={(e) => setBaru(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addCabang())} />
          <button type="button" className="btn btn-outline" onClick={addCabang}>{tr('Tambah')}</button>
        </div>
      )}
      <div className="import-summary" style={{ marginTop: 12 }}>
        <b>{tr('Penanggung jawab unit')}</b>: TS — VP Steel &amp; GM · TAS — Direktur TAS &amp; GM TAS · AA — Direktur AA &amp; GM AA.{' '}
        {tr('Atur akunnya di Kelola User (role Direktur unit / GM unit + unit usaha).')}
      </div>
    </Modal>
  );
}
