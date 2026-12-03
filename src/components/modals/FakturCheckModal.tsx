'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../Modal';
import { api } from '@/lib/api-client';
import { formatDateID, formatDateTimeID } from '@/lib/format';
import { compareFaktur, periodeShort, rpShortJt, type FakturCell, type SalesDashboardData } from '@/lib/sales-dashboard';
import { useDataStore } from '@/store/useDataStore';
import { useT } from '@/store/useLangStore';
import { useUiStore } from '@/store/useUiStore';

const rp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;

/**
 * Faktur vs Sales Dashboard: DO terfaktur di CRM dibanding file Sales
 * Dashboard Sage (sheet "Budget Vs Actual") per cabang per bulan. Admin
 * mengunggah file (menimpa yang lama); Admin Sales / BM / RM / GM / VP
 * melihat selisih cabangnya. Perbandingan dihitung langsung dari data CRM,
 * jadi begitu DO / tanggal faktur dibetulkan, tanda selisih hilang.
 */
export function FakturCheckModal() {
  const tr = useT();
  const show = useUiStore((s) => s.modal === 'fakturCheck');
  const closeModal = useUiStore((s) => s.closeModal);
  const openModal = useUiStore((s) => s.openModal);
  const toast = useDataStore((s) => s.toast);
  const me = useDataStore((s) => s.currentUser);
  const prospects = useDataStore((s) => s.prospects);
  const [data, setData] = useState<SalesDashboardData | null>(null);
  const [tolerance, setTolerance] = useState(1000000);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const isAdmin = me?.role === 'admin';

  const load = useCallback(() => {
    setErr('');
    api
      .get<{ data: SalesDashboardData; tolerance: number }>('/api/sales-dashboard')
      .then((r) => {
        setData(r.data);
        setTolerance(r.tolerance);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : 'Gagal memuat'));
  }, []);
  useEffect(() => {
    if (show) load();
  }, [show, load]);

  const cmp = useMemo(() => (data ? compareFaktur(data, prospects, tolerance) : null), [data, prospects, tolerance]);
  const branches = useMemo(() => {
    if (!data || !cmp) return [];
    const bad = new Set(cmp.mismatches.map((c) => c.cabang));
    return data.branches.filter((b) => !onlyDiff || bad.has(b.cabang));
  }, [data, cmp, onlyDiff]);
  const cellOf = useMemo(() => {
    const m = new Map<string, FakturCell>();
    cmp?.cells.forEach((c) => m.set(`${c.cabang}|${c.periode}`, c));
    return m;
  }, [cmp]);

  async function upload(f: File) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', f);
      const res = await fetch('/api/sales-dashboard', { method: 'POST', body: fd, credentials: 'same-origin' });
      const r = (await res.json().catch(() => ({}))) as { error?: string; data: SalesDashboardData; tolerance: number; mismatches: number; cells: number };
      if (!res.ok) throw new Error(r.error || 'Gagal mengunggah');
      setData(r.data);
      setTolerance(r.tolerance);
      toast(
        r.mismatches
          ? `${tr('Sales Dashboard diperbarui')} — ${r.mismatches} ${tr('cabang × bulan berselisih, notifikasi terkirim')}`
          : `${tr('Sales Dashboard diperbarui')} — ${tr('semua cabang sama dengan DO terfaktur CRM')}`,
        r.mismatches ? 'info' : 'success',
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal mengunggah', 'error');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  const has = !!data?.branches.length;
  return (
    <Modal show={show} onClose={closeModal} title={tr('Faktur vs Sales Dashboard')} xwide footer={<button type="button" className="btn btn-outline" onClick={closeModal}>{tr('Tutup')}</button>}>
      <p className="field-note" style={{ marginTop: 0 }}>
        {tr('DO terfaktur di CRM (unit Tira Steel, dibukukan di bulan Tanggal Faktur) dibandingkan dengan penjualan per cabang per bulan di file Sales Dashboard Sage, sheet "Budget Vs Actual". Selisih lebih dari')} <b>{rp(tolerance)}</b> {tr('ditandai merah.')}
      </p>
      {isAdmin && (
        <div className="fk-upload">
          <input ref={fileRef} type="file" accept=".xls,.xlsx" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? tr('Mengunggah…') : has ? tr('Unggah file baru (menimpa)') : tr('Unggah Sales Dashboard')}
          </button>
          <span className="muted">{tr('File .xls / .xlsx dari Sage. HPP & margin di file tidak disimpan.')}</span>
        </div>
      )}
      {err && <div className="import-summary" style={{ color: 'var(--rust-500)' }}>{err}</div>}
      {data && !has && !err && <div className="import-summary">{tr('Belum ada file Sales Dashboard.')} {isAdmin ? '' : tr('Admin mengunggahnya dari menu ini.')}</div>}
      {data && has && cmp && (
        <>
          <div className="fk-meta">
            <span>
              {tr('Data per')} <b>{data.asOf ? formatDateID(data.asOf) : '-'}</b>
            </span>
            <span>
              {data.fileName} · {tr('diunggah')} {data.uploadedAt ? formatDateTimeID(data.uploadedAt) : '-'} {tr('oleh')} {data.uploadedBy || '-'}
            </span>
            <span className={cmp.mismatches.length ? 'badge rust' : 'badge green'}>
              {cmp.mismatches.length ? `${cmp.mismatches.length} ${tr('selisih')}` : tr('Semua sama')}
            </span>
            <label className="fk-toggle">
              <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> {tr('Hanya cabang berselisih')}
            </label>
          </div>
          {data.unknown.length > 0 && isAdmin && (
            <div className="field-note">
              {tr('Cabang di file yang tidak dikenali (tidak dibandingkan)')}: {data.unknown.join(', ')}
            </div>
          )}
          {branches.length === 0 ? (
            <div className="import-summary">✓ {tr('DO terfaktur CRM sama dengan Sales Dashboard untuk semua cabang dan bulan.')}</div>
          ) : (
            <div className="table-wrap">
              <table className="simple-table fk-table">
                <thead>
                  <tr>
                    <th>{tr('Cabang')}</th>
                    {cmp.periodes.map((p) => (
                      <th key={p} className="r">{periodeShort(p)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => (
                    <tr key={b.cabang}>
                      <td>
                        <b>{b.cabang}</b> <span className="muted">{b.name}</span>
                      </td>
                      {cmp.periodes.map((p) => {
                        const c = cellOf.get(`${b.cabang}|${p}`);
                        if (!c) return <td key={p} />;
                        return (
                          <td key={p} className={`r fk-cell${c.mismatch ? ' bad' : ''}`} title={`CRM ${rp(c.crm)} (${c.count} DO) · Sage ${rp(c.sage)} · ${tr('selisih')} ${rp(c.diff)}`}>
                            {c.mismatch ? (
                              <>
                                <b>{rpShortJt(c.diff)}</b>
                                <span>CRM {rpShortJt(c.crm)}</span>
                                <span>Sage {rpShortJt(c.sage)}</span>
                              </>
                            ) : (
                              <span className="fk-ok" aria-label={tr('sama')}>✓</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="field-note">
            {tr('Angka merah = DO terfaktur CRM − Sales Dashboard. Plus: CRM lebih besar (cek DO yang belum difaktur di Sage atau tanggal faktur salah bulan); minus: ada faktur Sage yang belum ditandai terfaktur di CRM.')}{' '}
            <button type="button" className="link-btn" onClick={() => openModal('deliveryRecap')}>
              {tr('Buka Rekap Pengiriman (DO)')}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
