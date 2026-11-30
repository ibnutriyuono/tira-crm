'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Modal } from '../Modal';
import { MaterialSpecEditor } from '../MaterialSpecEditor';
import { IconDownload } from '../icons';
import { kontrakOf, useKontrakLite } from '../kontrak/CustomerKontrak';
import { api } from '@/lib/api-client';
import { CABANG_LIST } from '@/lib/constants';
import { appendSheet } from '@/lib/exports';
import { formatDateID, formatDateTimeID, formatRupiah, num, todayStr } from '@/lib/format';
import {
  FUPB_ACTIONS,
  FUPB_OPEN,
  FUPB_STATUS,
  FUPB_STATUS_KEYS,
  daysTo,
  fupbRekapCabang,
  fupbRekapGrade,
  fupbRekapMaterial,
  fupbTotals,
  itemBerat,
  itemTotal,
  type FupbItem,
  type FupbRow,
  type FupbStatus,
} from '@/lib/fupb';
import { matchMaterial, type Kontrak } from '@/lib/kontrak';
import { FSV_META, fmtQty, locCabang, locLabel, matchStock, unitShort, type StockRow } from '@/lib/stock';
import { useStock, type StockData } from '@/hooks/useStock';
import { emptyRow, materialToRow, rowToMaterial, type SpecRow } from '@/lib/material-spec';
import { useDataStore } from '@/store/useDataStore';
import { useT } from '@/store/useLangStore';
import { useUiStore } from '@/store/useUiStore';
import { ItemChat } from '../ItemChat';
import { ItemChatBadge, useItemChatCounts } from '../ItemChatBadge';
import { PurchIssueModal, focusIssue } from '../purchasing/PurchIssueModal';
import { isOpenIssue } from '@/lib/issues';
import { isPurchasingRoleClient } from '@/lib/doc-lines';

type View = 'list' | 'form' | 'detail';
const kgT = (n: number) => `${Math.round(n).toLocaleString('id-ID')} kg`;
const tone = (s: FupbStatus) => FUPB_STATUS[s]?.tone || 'slate';
const badgeStyle = (s: FupbStatus) => (tone(s) === 'blue' ? { background: '#E7EEFB', color: '#1F4E79' } : undefined);

function rowToFupbItem(r: SpecRow): FupbItem {
  const m = rowToMaterial(r) as unknown as FupbItem;
  return { ...m, estimasi: r.estimasi || '', stokItemNo: String(r.src?.stokItemNo || '') || undefined };
}
function fupbItemToRow(it: FupbItem): SpecRow {
  const r = materialToRow(it as never);
  return { ...r, estimasi: String(it.estimasi || '') };
}

/** Badge estimasi kebutuhan: lewat / ≤ 14 hari / tanggal. */
function EstBadge({ date, open }: { date: string | null; open: boolean }) {
  const tr = useT();
  if (!date) return <span style={{ color: 'var(--text-soft)' }}>—</span>;
  const d = daysTo(date, todayStr());
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      {formatDateID(date)}
      {open && d != null && d < 0 && <span className="badge rust" style={{ marginLeft: 6 }}>{tr('lewat')} {-d} {tr('hr')}</span>}
      {open && d != null && d >= 0 && d <= 14 && <span className="badge amber" style={{ marginLeft: 6 }}>{d} {tr('hr lagi')}</span>}
    </span>
  );
}

/**
 * Kelola FUP B — usulan pembelian dari cabang ke Purchasing / IPC.
 * Daftar (filter status / cabang / cari, Excel) → form (material dari stok atau
 * manual, berat otomatis, harga/kg, total, estimasi kebutuhan, kontrak) →
 * detail (riwayat status, aksi Purchasing / IPC, batal oleh pengaju).
 */
export function FupbModal() {
  const tr = useT();
  const show = useUiStore((s) => s.modal === 'fupb');
  const ctx = useUiStore((s) => s.fupbCtx);
  const closeModal = useUiStore((s) => s.closeModal);
  const toast = useDataStore((s) => s.toast);

  const [seen, setSeen] = useState('');
  const [view, setView] = useState<View>('list');
  const [id, setId] = useState<string | null>(null);
  const [rows, setRows] = useState<FupbRow[]>([]);
  const [canCreate, setCanCreate] = useState(false);
  const [canProcess, setCanProcess] = useState(false);
  const [editing, setEditing] = useState<FupbRow | null>(null);
  const [loading, setLoading] = useState(false);

  const ctxKey = show ? JSON.stringify(ctx || {}) : '';
  if (ctxKey !== seen) {
    setSeen(ctxKey);
    if (show) {
      setView(ctx?.id ? 'detail' : ctx?.view || 'list');
      setId(ctx?.id || null);
      setEditing(null);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get<{ fupb: FupbRow[]; canCreate: boolean; canProcess: boolean }>('/api/fupb');
      setRows(r.fupb);
      setCanCreate(r.canCreate);
      setCanProcess(r.canProcess);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal memuat', 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (show) void load();
  }, [show, load]);

  const close = () => {
    useUiStore.setState({ fupbCtx: null });
    closeModal();
  };
  const current = id ? rows.find((r) => r.id === id) || null : null;
  const title = view === 'form' ? (editing ? `${tr('Ubah')} ${editing.noFupb}` : tr('FUP B baru — usulan pembelian')) : view === 'detail' ? `FUP B ${current?.noFupb || ''}` : tr('Kelola FUP B — usulan pembelian');

  return (
    <Modal
      show={show}
      onClose={close}
      title={title}
      xwide
      footer={
        <>
          {view !== 'list' && (
            <button type="button" className="btn btn-outline" onClick={() => setView('list')}>
              ‹ {tr('Daftar FUP B')}
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={close}>
            {tr('Tutup')}
          </button>
        </>
      }
    >
      {view === 'list' && (
        <FupbList
          rows={rows}
          loading={loading}
          canCreate={canCreate}
          onNew={() => {
            setEditing(null);
            setView('form');
          }}
          onOpen={(fid) => {
            setId(fid);
            setView('detail');
          }}
        />
      )}
      {view === 'form' && (
        <FupbForm
          editing={editing}
          onSaved={(f) => {
            setRows((rs) => [f, ...rs.filter((x) => x.id !== f.id)]);
            setId(f.id);
            setView('detail');
          }}
        />
      )}
      {view === 'detail' &&
        (current ? (
          <FupbDetail
            f={current}
            canProcess={canProcess}
            onChanged={(f) => setRows((rs) => rs.map((x) => (x.id === f.id ? f : x)))}
            onEdit={() => {
              setEditing(current);
              setView('form');
            }}
          />
        ) : (
          <div className="empty-state" style={{ padding: 30 }}>
            <p>{loading ? tr('Memuat…') : tr('FUP B tidak ditemukan atau di luar cakupan Anda.')}</p>
          </div>
        ))}
    </Modal>
  );
}

function FupbList({ rows, loading, canCreate, onNew, onOpen }: { rows: FupbRow[]; loading: boolean; canCreate: boolean; onNew: () => void; onOpen: (id: string) => void }) {
  const chatCounts = useItemChatCounts('fupb', true);
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const [status, setStatus] = useState<'' | 'open' | FupbStatus>('open');
  const [cabang, setCabang] = useState('');
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'daftar' | 'kebutuhan' | 'cabang' | 'grade'>('daftar');
  const [openNeed, setOpenNeed] = useState('');
  const [printing, setPrinting] = useState(false);
  const me = useDataStore((s) => s.currentUser);
  const stock = useStock(true);
  const [openGrade, setOpenGrade] = useState('');
  const cabangs = useMemo(() => Array.from(new Set(rows.map((r) => r.cabang))).sort(), [rows]);
  const today = todayStr();
  /** Filter status + cari, semua cabang: dasar Rekap per cabang. */
  const base = useMemo(() => {
    const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => {
      if (status === 'open' ? !FUPB_OPEN.includes(r.status) : status && r.status !== status) return false;
      if (!toks.length) return true;
      const t = `${r.noFupb} ${r.pengaju} ${r.customer || ''} ${r.kontrakNomor || ''} ${r.items.map((i) => `${i.uraian} ${i.grade || ''}`).join(' ')}`.toLowerCase();
      return toks.every((k) => t.includes(k));
    });
  }, [rows, status, q]);
  const list = useMemo(() => (cabang ? base.filter((r) => r.cabang === cabang) : base), [base, cabang]);
  const rekapCab = useMemo(() => fupbRekapCabang(base, today), [base, today]);
  const rekapGrade = useMemo(() => fupbRekapGrade(list), [list]);
  /** Rekap kebutuhan per material persis + stok gudang ukuran sama → perlu beli. */
  const kebutuhan = useMemo(
    () =>
      fupbRekapMaterial(list)
        .map((g) => {
          const ms = g.grade && Object.keys(g.dim).length ? matchStock({ grade: g.grade, bentuk: g.bentuk, dim: g.dim }, stock.items, '', 30) : [];
          const use = ms.filter((x) => x.exact && x.fits !== false && (!x.row.unit || /kg/i.test(x.row.unit)));
          const stokKg = use.reduce((t, x) => t + x.row.qty, 0);
          const lokal = g.perCabang.map((c) => ({ ...c, stok: use.reduce((t, x) => t + Object.entries(x.row.locations).reduce((a, [l, q]) => a + (locCabang(l) === c.cabang ? q : 0), 0), 0) }));
          return { ...g, stokKg, stok: use.map((x) => x.row), lokal, beli: Math.max(0, g.kg - stokKg) };
        })
        .sort((a, b) => b.beli - a.beli || (a.estimasi || '9').localeCompare(b.estimasi || '9') || b.kg - a.kg),
    [list, stock.items],
  );
  const needTot = kebutuhan.reduce((t, g) => ({ kg: t.kg + g.kg, stok: t.stok + Math.min(g.stokKg, g.kg), beli: t.beli + g.beli, rp: t.rp + g.rp }), { kg: 0, stok: 0, beli: 0, rp: 0 });
  const statusLabel = status === 'open' ? tr('terbuka') : status ? tr(FUPB_STATUS[status].label).toLowerCase() : tr('semua status');
  const count = (s: FupbStatus) => rows.filter((r) => r.status === s && (!cabang || r.cabang === cabang)).length;
  const openRows = rows.filter((r) => FUPB_OPEN.includes(r.status) && (!cabang || r.cabang === cabang));
  const late = openRows.filter((r) => (daysTo(r.estimasi, today) ?? 1) < 0).length;

  async function printRekap(mode: 'print' | 'pdf') {
    if (!list.length) return toast(tr('Tidak ada data untuk dicetak'), 'error');
    setPrinting(true);
    try {
      const { fupbRekapPdf, pdfDownload, pdfPrint } = await import('@/lib/purch-pdf');
      const doc = await fupbRekapPdf({
        filterLabel: `${cabang || 'semua cabang'} · ${status ? `status ${statusLabel}` : 'semua status'}${q ? ` · cari "${q}"` : ''}`,
        printedBy: me?.name || '-',
        rows: list,
        kebutuhan: kebutuhan.map((g) => ({ ...g, manual: !(g.grade && Object.keys(g.dim).length) })),
        cabang: cabang ? rekapCab.filter((c) => c.cabang === cabang) : rekapCab,
        grade: rekapGrade,
        stockAsOf: stock.meta?.asOf || null,
        today,
      });
      if (mode === 'pdf') pdfDownload(doc, `Rekap_FUP_B_${cabang || 'semua'}_${today}.pdf`);
      else pdfPrint(doc);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal membuat PDF', 'error');
    } finally {
      setPrinting(false);
    }
  }

  async function exportExcel() {
    if (!list.length) return toast(tr('Tidak ada data untuk diekspor'), 'error');
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    appendSheet(XLSX, wb, {
      sheetName: 'Rekap Kebutuhan',
      header: ['MATERIAL', 'GRADE', 'BENTUK', 'JUMLAH FUP B', 'CABANG PEMINTA (KG)', 'PCS', 'DIMINTA (KG)', 'STOK UKURAN SAMA (KG)', 'PERLU BELI (KG)', 'NILAI USULAN (RP)', 'KEBUTUHAN PALING AWAL', 'NO FUP B'],
      rows: [
        ...kebutuhan.map((g) => [g.uraian, g.grade, g.bentuk, g.usulan, g.perCabang.map((c) => `${c.cabang} ${Math.round(c.kg)}`).join(', '), g.pcs, Math.round(g.kg), Math.round(g.stokKg), Math.round(g.beli), Math.round(g.rp), g.estimasi || '', g.noFupb.join(', ')]),
        ['TOTAL', '', '', '', '', kebutuhan.reduce((t, g) => t + g.pcs, 0), Math.round(needTot.kg), '', Math.round(needTot.beli), Math.round(needTot.rp), '', ''],
      ],
      colWidths: [38, 14, 11, 10, 30, 7, 12, 14, 12, 16, 14, 40].map((wch) => ({ wch })),
      numFormats: { 6: '#,##0', 7: '#,##0', 8: '#,##0', 9: '#,##0' },
    });
    appendSheet(XLSX, wb, {
      sheetName: 'Rekap Cabang',
      header: ['CABANG', 'JUMLAH FUP B', 'DIAJUKAN', 'DITERIMA', 'DIPROSES', 'SELESAI', 'DITOLAK', 'DIBATALKAN', 'LEWAT ESTIMASI', 'ESTIMASI ≤ 14 HARI', 'BERAT (KG)', 'TOTAL (RP)', 'KEBUTUHAN PALING AWAL'],
      rows: [
        ...rekapCab.map((c) => [c.cabang, c.usulan, c.diajukan, c.diterima, c.diproses, c.selesai, c.ditolak, c.dibatalkan, c.lewat, c.dekat, Math.round(c.kg), Math.round(c.rp), c.estimasi || '']),
        ['TOTAL', ...(['usulan', 'diajukan', 'diterima', 'diproses', 'selesai', 'ditolak', 'dibatalkan', 'lewat', 'dekat'] as const).map((k) => rekapCab.reduce((s2, c) => s2 + c[k], 0)), Math.round(rekapCab.reduce((s2, c) => s2 + c.kg, 0)), Math.round(rekapCab.reduce((s2, c) => s2 + c.rp, 0)), ''],
      ],
      colWidths: [10, 10, 9, 9, 9, 9, 9, 10, 10, 12, 12, 16, 14].map((wch) => ({ wch })),
      numFormats: { 10: '#,##0', 11: '#,##0' },
    });
    appendSheet(XLSX, wb, {
      sheetName: 'Rekap Grade',
      header: ['GRADE', 'BENTUK', 'JUMLAH FUP B', 'CABANG', 'PCS', 'BERAT (KG)', 'TOTAL (RP)', 'KEBUTUHAN PALING AWAL', 'UKURAN TERBANYAK'],
      rows: rekapGrade.map((g) => [g.grade, g.bentuk, g.usulan, g.cabang.join(', '), g.pcs, Math.round(g.kg), Math.round(g.rp), g.estimasi || '', g.ukuran.map((u) => `${u.uraian} (${Math.round(u.kg)} kg)`).join('; ')]),
      colWidths: [16, 11, 10, 24, 8, 12, 16, 14, 70].map((wch) => ({ wch })),
      numFormats: { 5: '#,##0', 6: '#,##0' },
    });
    appendSheet(XLSX, wb, {
      sheetName: 'FUP B',
      header: ['NO FUP B', 'TANGGAL', 'CABANG', 'PENGAJU', 'CUSTOMER', 'KONTRAK', 'JUMLAH ITEM', 'BERAT (KG)', 'TOTAL (RP)', 'ESTIMASI KEBUTUHAN', 'STATUS', 'CATATAN PURCHASING'],
      rows: list.map((r) => [r.noFupb, r.tglFupb, r.cabang, r.pengaju, r.customer || '', r.kontrakNomor || '', r.items.length, r.totalBerat, r.totalHarga, r.estimasi || '', FUPB_STATUS[r.status]?.label || r.status, r.purchNote || '']),
      colWidths: [20, 11, 8, 20, 28, 14, 8, 11, 15, 12, 11, 40].map((wch) => ({ wch })),
      numFormats: { 7: '#,##0', 8: '#,##0' },
    });
    appendSheet(XLSX, wb, {
      sheetName: 'Item',
      header: ['NO FUP B', 'CABANG', 'CUSTOMER', 'MATERIAL', 'GRADE', 'BENTUK', 'QTY', 'BERAT/PCS (KG)', 'BERAT (KG)', 'HARGA/KG', 'TOTAL (RP)', 'ESTIMASI KEBUTUHAN', 'ITEM NO STOK', 'STATUS'],
      rows: list.flatMap((r) => r.items.map((i) => [r.noFupb, r.cabang, r.customer || '', i.uraian, i.grade || '', i.bentuk || '', i.qty, i.beratPc, itemBerat(i), i.hargaKg, itemTotal(i), i.estimasi || '', i.stokItemNo || '', FUPB_STATUS[r.status]?.label || r.status])),
      colWidths: [20, 8, 28, 40, 14, 11, 7, 10, 11, 11, 15, 12, 16, 11].map((wch) => ({ wch })),
      numFormats: { 7: '#,##0.##', 8: '#,##0', 9: '#,##0', 10: '#,##0' },
    });
    XLSX.writeFile(wb, `FUP_B_${today}.xlsx`);
  }

  const chip = (key: '' | 'open' | FupbStatus, label: string, n: number) => (
    <button key={key || 'all'} type="button" className={`btn btn-sm ${status === key ? 'btn-primary' : 'btn-outline'}`} onClick={() => setStatus(key)}>
      {label} <span className="mono">{n}</span>
    </button>
  );

  return (
    <>
      <div className="kpi-grid" style={{ marginBottom: 12 }}>
        <div className="kpi"><div className="label">{tr('Usulan terbuka')}</div><div className="value">{openRows.length}</div><div className="foot">{kgT(openRows.reduce((s, r) => s + r.totalBerat, 0))} · {formatRupiah(Math.round(openRows.reduce((s, r) => s + r.totalHarga, 0)))}</div></div>
        <div className="kpi"><div className="label">{tr('Menunggu Purchasing / IPC')}</div><div className="value">{count('diajukan')}</div><div className="foot">{tr('belum diterima')}</div></div>
        <div className="kpi"><div className="label">{tr('Sedang diproses')}</div><div className="value">{count('diterima') + count('diproses')}</div><div className="foot">{tr('diterima / dipesan ke vendor')}</div></div>
        <div className={`kpi${late ? ' lost' : ''}`}><div className="label">{tr('Lewat estimasi kebutuhan')}</div><div className="value">{late}</div><div className="foot">{tr('usulan terbuka')}</div></div>
      </div>
      <div className="toolbar-row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        {chip('open', tr('Terbuka'), openRows.length)}
        {FUPB_STATUS_KEYS.map((s) => chip(s, tr(FUPB_STATUS[s].label), count(s)))}
        {chip('', tr('Semua'), rows.filter((r) => !cabang || r.cabang === cabang).length)}
      </div>
      <div className="toolbar-row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        {cabangs.length > 1 && (
          <select value={cabang} onChange={(e) => setCabang(e.target.value)} aria-label={tr('Cabang')} style={{ maxWidth: 170 }}>
            <option value="">{tr('Semua cabang')}</option>
            {cabangs.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Cari no FUP B, pengaju, customer, material…')} aria-label={tr('Cari')} style={{ flex: 1, minWidth: 220 }} />
        <button type="button" className="btn btn-outline btn-sm" onClick={() => void exportExcel()}>
          <IconDownload /> {tr('Excel')}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={printing || !list.length} onClick={() => void printRekap('print')} title={tr('Cetak rekap sesuai filter: kebutuhan vs stok, per cabang, per grade, daftar')}>
          🖨 {tr('Cetak')}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={printing || !list.length} onClick={() => void printRekap('pdf')} title={tr('Unduh PDF rekap sesuai filter')}>
          ⤓ PDF
        </button>
        {canCreate && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onNew}>
            + {tr('FUP B baru')}
          </button>
        )}
      </div>
      <div className="toolbar-row" role="tablist" aria-label={tr('Tampilan')} style={{ gap: 6, marginBottom: 10 }}>
        {([['daftar', tr('Daftar')], ['kebutuhan', tr('Rekap kebutuhan')], ['cabang', tr('Rekap per cabang')], ['grade', tr('Rekap per grade')]] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className="btn btn-sm btn-outline" style={tab === k ? { background: '#1B2430', borderColor: '#1B2430', color: '#fff' } : undefined} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'cabang' && (
        <>
          <div className="field-note" style={{ margin: '0 0 8px' }}>{tr('Semua cabang dalam cakupan Anda, status')} {statusLabel}{q ? ` · ${tr('cari')} "${q}"` : ''}. {tr('Klik cabang untuk melihat daftarnya.')}</div>
          {!rekapCab.length ? (
            <div className="empty-state" style={{ padding: 30 }}><p>{tr('Tidak ada FUP B yang cocok dengan filter.')}</p></div>
          ) : (
            <div className="table-wrap">
              <table className="simple-table">
                <thead>
                  <tr>
                    <th>{tr('Cabang')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('FUP B')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Diajukan')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Diterima')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Diproses')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Selesai')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Ditolak / batal')}</th>
                    <th style={{ textAlign: 'right' }} title={tr('merah: estimasi kebutuhan sudah lewat · kuning: ≤ 14 hari lagi')}>{tr('Lewat · ≤ 14 hr')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Berat')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Total')}</th>
                    <th>{tr('Kebutuhan paling awal')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rekapCab.map((c) => (
                    <tr key={c.cabang} className="if-row" onClick={() => { setCabang(c.cabang); setTab('daftar'); }}>
                      <td><b>{c.cabang}</b></td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.usulan}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.diajukan || '-'}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.diterima || '-'}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.diproses || '-'}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.selesai || '-'}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.ditolak + c.dibatalkan || '-'}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.lewat ? <span className="badge rust">{c.lewat}</span> : c.dekat ? null : '-'}{c.dekat ? <span className="badge amber" style={{ marginLeft: 4 }} title={tr('estimasi ≤ 14 hari')}>{c.dekat}</span> : null}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{kgT(c.kg)}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{c.rp ? formatRupiah(Math.round(c.rp)) : '-'}</td>
                      <td>{c.estimasi ? formatDateID(c.estimasi) : '—'}</td>
                    </tr>
                  ))}
                  <tr style={{ background: '#F1F4F8', fontWeight: 700 }}>
                    <td>{tr('Total')}</td>
                    {(['usulan', 'diajukan', 'diterima', 'diproses', 'selesai'] as const).map((k) => (
                      <td key={k} className="mono" style={{ textAlign: 'right' }}>{rekapCab.reduce((s2, c) => s2 + c[k], 0)}</td>
                    ))}
                    <td className="mono" style={{ textAlign: 'right' }}>{rekapCab.reduce((s2, c) => s2 + c.ditolak + c.dibatalkan, 0)}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{rekapCab.reduce((s2, c) => s2 + c.lewat, 0)}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{kgT(rekapCab.reduce((s2, c) => s2 + c.kg, 0))}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{formatRupiah(Math.round(rekapCab.reduce((s2, c) => s2 + c.rp, 0)))}</td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {tab === 'kebutuhan' && (
        <>
          <div className="field-note" style={{ margin: '0 0 8px' }}>
            {tr('Semua permintaan FUP B dijumlah per material persis (grade + bentuk + ukuran)')} · {cabang || tr('semua cabang')} · {tr('status')} {statusLabel}. {tr('Perlu beli = diminta − stok gudang ukuran sama')}{stock.meta?.asOf ? ` (${tr('stok per')} ${formatDateID(stock.meta.asOf)})` : ''}. {tr('Klik baris untuk melihat FUP B dan stoknya.')}
          </div>
          {!kebutuhan.length ? (
            <div className="empty-state" style={{ padding: 30 }}><p>{tr('Tidak ada FUP B yang cocok dengan filter.')}</p></div>
          ) : (
            <>
              <div className="kpi-grid" style={{ marginBottom: 10 }}>
                <div className="kpi"><div className="label">{tr('Total diminta')}</div><div className="value">{kgT(needTot.kg)}</div><div className="foot">{kebutuhan.length} {tr('material')} · {formatRupiah(Math.round(needTot.rp))}</div></div>
                <div className="kpi won"><div className="label">{tr('Bisa dari stok')}</div><div className="value">{kgT(needTot.stok)}</div><div className="foot">{kebutuhan.filter((g) => g.beli <= 0).length} {tr('material stok cukup')}</div></div>
                <div className={`kpi${needTot.beli ? ' rate' : ''}`}><div className="label">{tr('Perlu beli')}</div><div className="value">{kgT(needTot.beli)}</div><div className="foot">{kebutuhan.filter((g) => g.beli > 0).length} {tr('material')}</div></div>
              </div>
              <div className="table-wrap">
                <table className="simple-table">
                  <thead>
                    <tr>
                      <th>{tr('Material')}</th>
                      <th>{tr('Cabang peminta')}</th>
                      <th style={{ textAlign: 'right' }}>{tr('FUP B')}</th>
                      <th style={{ textAlign: 'right' }}>{tr('Pcs')}</th>
                      <th style={{ textAlign: 'right' }}>{tr('Diminta')}</th>
                      <th style={{ textAlign: 'right' }}>{tr('Stok ukuran sama')}</th>
                      <th style={{ textAlign: 'right' }}>{tr('Perlu beli')}</th>
                      <th>{tr('Kebutuhan paling awal')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kebutuhan.map((g) => (
                      <Fragment key={g.key}>
                        <tr className="if-row" onClick={() => setOpenNeed(openNeed === g.key ? '' : g.key)} aria-expanded={openNeed === g.key}>
                          <td><b>{g.uraian}</b><div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{[g.grade, g.bentuk].filter(Boolean).join(' · ')}</div></td>
                          <td>
                            <div className="fb-stk-locs">
                              {g.lokal.map((c) => (
                                <span key={c.cabang} className="fb-stk-loc" title={`${tr('stok di gudang')} ${c.cabang}: ${kgT(c.stok)}`}>{c.cabang} <b className="mono">{fmtQty(Math.round(c.kg))}</b></span>
                              ))}
                            </div>
                          </td>
                          <td className="mono" style={{ textAlign: 'right' }}>{g.usulan}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{fmtQty(g.pcs)}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{kgT(g.kg)}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{g.stokKg ? kgT(g.stokKg) : '-'}</td>
                          <td style={{ textAlign: 'right' }}>{!(g.grade && Object.keys(g.dim).length) ? <span className="badge slate mono" title={tr('Ukuran tidak lengkap, stok tidak bisa dicocokkan — cek manual')}>{kgT(g.beli)} · {tr('cek manual')}</span> : g.beli > 0 ? <span className="badge amber mono">{kgT(g.beli)}</span> : <span className="badge green">{tr('stok cukup')}</span>}</td>
                          <td><EstBadge date={g.estimasi} open={status !== 'selesai' && status !== 'ditolak' && status !== 'dibatalkan'} /></td>
                        </tr>
                        {openNeed === g.key && (
                          <tr className="fb-stk-row">
                            <td colSpan={8}>
                              <div className="fb-stk">
                                <div className="fb-stk-head"><b>{tr('FUP B')}:</b> {g.noFupb.join(' · ')}</div>
                                <div className="fb-stk-head">
                                  <b>{tr('Per cabang')}:</b>{' '}
                                  {g.lokal.map((c) => `${c.cabang} ${tr('minta')} ${kgT(c.kg)} / ${tr('stok di gudangnya')} ${kgT(c.stok)}`).join(' · ')}
                                </div>
                                {g.stok.length ? (
                                  g.stok.map((r) => (
                                    <div key={r.id} className="fb-stk-line">
                                      <div className="fb-stk-desc"><b>{r.description}</b><span className="mono"> {r.itemNo}</span></div>
                                      <div className="fb-stk-qty mono">{fmtQty(r.qty)} {unitShort(r.unit)}</div>
                                      <div className="fb-stk-locs">
                                        {Object.entries(r.locations)
                                          .filter(([, q]) => q > 0)
                                          .sort((a, b) => b[1] - a[1])
                                          .map(([l, q]) => (
                                            <span key={l} className={`fb-stk-loc${g.lokal.some((c) => c.cabang === locCabang(l)) ? ' own' : ''}`}>{locLabel(l)} <b className="mono">{fmtQty(q)}</b></span>
                                          ))}
                                      </div>
                                    </div>
                                  ))
                                ) : (
                                  <div className="fb-stk-note">{g.grade && Object.keys(g.dim).length ? tr('Tidak ada stok ukuran sama.') : tr('Ukuran tidak lengkap, stok tidak bisa dicocokkan.')}</div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                    <tr style={{ background: '#F1F4F8', fontWeight: 700 }}>
                      <td>{tr('Total')}</td>
                      <td />
                      <td />
                      <td className="mono" style={{ textAlign: 'right' }}>{fmtQty(kebutuhan.reduce((t, g) => t + g.pcs, 0))}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{kgT(needTot.kg)}</td>
                      <td />
                      <td className="mono" style={{ textAlign: 'right' }}>{kgT(needTot.beli)}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="field-note">{tr('Stok bisa terhitung di lebih dari satu baris bila satu lembar stok cukup besar untuk beberapa ukuran yang diminta.')}</div>
            </>
          )}
        </>
      )}
      {tab === 'grade' && (
        <>
          <div className="field-note" style={{ margin: '0 0 8px' }}>{tr('Material yang diusulkan, dijumlah per grade + bentuk')} · {cabang || tr('semua cabang')} · {tr('status')} {statusLabel}. {tr('Klik baris untuk melihat ukuran.')}</div>
          {!rekapGrade.length ? (
            <div className="empty-state" style={{ padding: 30 }}><p>{tr('Tidak ada FUP B yang cocok dengan filter.')}</p></div>
          ) : (
            <div className="table-wrap">
              <table className="simple-table">
                <thead>
                  <tr>
                    <th>{tr('Grade')}</th>
                    <th>{tr('Bentuk')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('FUP B')}</th>
                    <th>{tr('Cabang')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Pcs')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Berat')}</th>
                    <th style={{ textAlign: 'right' }}>{tr('Total')}</th>
                    <th>{tr('Kebutuhan paling awal')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rekapGrade.map((g) => (
                    <Fragment key={g.key}>
                      <tr className="if-row" onClick={() => setOpenGrade(openGrade === g.key ? '' : g.key)} aria-expanded={openGrade === g.key}>
                        <td><b>{g.grade}</b></td>
                        <td>{g.bentuk}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{g.usulan}</td>
                        <td>{g.cabang.join(', ')}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{num(g.pcs).toLocaleString('id-ID')}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{kgT(g.kg)}</td>
                        <td className="mono" style={{ textAlign: 'right' }}>{g.rp ? formatRupiah(Math.round(g.rp)) : '-'}</td>
                        <td>{g.estimasi ? formatDateID(g.estimasi) : '—'}</td>
                      </tr>
                      {openGrade === g.key && (
                        <tr>
                          <td colSpan={8} style={{ background: '#F7F9FB', fontSize: 12.5 }}>
                            {g.ukuran.map((u) => (
                              <div key={u.uraian} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '2px 0' }}>
                                <span>{u.uraian}</span>
                                <span className="mono">{kgT(u.kg)}</span>
                              </div>
                            ))}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {tab !== 'daftar' ? null : loading && !rows.length ? (
        <div className="field-note">{tr('Memuat…')}</div>
      ) : !list.length ? (
        <div className="empty-state" style={{ padding: 30 }}><p>{rows.length ? tr('Tidak ada FUP B yang cocok dengan filter.') : tr('Belum ada FUP B.')}</p></div>
      ) : (
        <div className="table-wrap">
          <table className="simple-table">
            <thead>
              <tr>
                <th>{tr('No / tanggal')}</th>
                <th>{tr('Cabang · pengaju')}</th>
                <th>{tr('Customer · kontrak')}</th>
                <th>{tr('Material')}</th>
                <th style={{ textAlign: 'right' }}>{tr('Berat')}</th>
                <th style={{ textAlign: 'right' }}>{tr('Total')}</th>
                <th>{tr('Estimasi kebutuhan')}</th>
                <th>{tr('Status')}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className="if-row" onClick={() => onOpen(r.id)}>
                  <td><b className="mono" style={{ fontSize: 12.5 }}>{r.noFupb}</b><ItemChatBadge count={chatCounts[r.id]} /><div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{formatDateID(r.tglFupb)}</div></td>
                  <td>{r.cabang}<div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{r.pengaju}</div></td>
                  <td>{r.customer || <span style={{ color: 'var(--text-soft)' }}>{tr('(stok umum)')}</span>}{r.kontrakNomor && <div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{tr('Kontrak')} {r.kontrakNomor}</div>}</td>
                  <td style={{ maxWidth: 280 }}>{r.items[0]?.uraian || '-'}{r.items.length > 1 && <span style={{ color: 'var(--text-soft)' }}> +{r.items.length - 1}</span>}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{kgT(r.totalBerat)}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{r.totalHarga ? formatRupiah(Math.round(r.totalHarga)) : '-'}</td>
                  <td><EstBadge date={r.estimasi} open={FUPB_OPEN.includes(r.status)} /></td>
                  <td><span className={`badge ${tone(r.status)}`} style={badgeStyle(r.status)}>{tr(FUPB_STATUS[r.status]?.label || r.status)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function FupbForm({ editing, onSaved }: { editing: FupbRow | null; onSaved: (f: FupbRow) => void }) {
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const me = useDataStore((s) => s.currentUser);
  const customers = useDataStore((s) => s.customers);
  const lockCab = !!me && (['bm', 'salesadmin'].includes(me.role) || (me.role === 'sales' && !!me.cabang));
  const [tgl, setTgl] = useState(editing?.tglFupb || todayStr());
  const [cabang, setCabang] = useState(editing?.cabang || (me?.cabang || '').toUpperCase());
  const [pengaju, setPengaju] = useState(editing?.pengaju || me?.name || '');
  const [customer, setCustomer] = useState(editing?.customer || '');
  const [kontrakId, setKontrakId] = useState(editing?.kontrakId || '');
  const [catatan, setCatatan] = useState(editing?.catatan || '');
  const [rows, setRows] = useState<SpecRow[]>(() => (editing?.items.length ? editing.items.map(fupbItemToRow) : [emptyRow({ bentuk: 'Plate' })]));
  const [saving, setSaving] = useState(false);
  const { list: kontrakList } = useKontrakLite(true);
  const kontrakOpts = useMemo(() => (customer.trim() ? kontrakOf(kontrakList, customer) : kontrakList).filter((k) => ['aktif', 'menunggu'].includes(k.status) || k.id === kontrakId).slice(0, 60), [kontrakList, customer, kontrakId]);
  const custNames = useMemo(() => customers.filter((c) => !cabang || !c.cabang || c.cabang.toUpperCase() === cabang).map((c) => c.name).slice(0, 2000), [customers, cabang]);
  const items = rows.map(rowToFupbItem).filter((i) => i.uraian && i.qty > 0);
  const t = fupbTotals(items);

  async function fillFromKontrak() {
    if (!kontrakId) return;
    try {
      const r = await api.get<{ kontrak: Kontrak }>(`/api/kontrak/${kontrakId}`);
      let n = 0;
      setRows(
        rows.map((row) => {
          const m = matchMaterial(r.kontrak, rowToMaterial(row) as never);
          if (m?.harga && (m.item.satuan || 'kg').toLowerCase() === 'kg') {
            n += 1;
            return { ...row, hargaKg: String(m.harga) };
          }
          return row;
        }),
      );
      toast(n ? `${tr('Harga kontrak diisi untuk')} ${n} ${tr('item')}` : tr('Tidak ada item yang cocok dengan harga per kg di kontrak ini'), n ? 'success' : 'error');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal', 'error');
    }
  }

  async function save() {
    if (!cabang) return toast(tr('Cabang wajib diisi'), 'error');
    if (!pengaju.trim()) return toast(tr('Nama yang mengajukan wajib diisi'), 'error');
    if (!items.length) return toast(tr('Isi minimal satu material dengan qty'), 'error');
    const missingEst = items.filter((i) => !i.estimasi).length;
    if (missingEst && !window.confirm(`${missingEst} ${tr('item belum diisi estimasi kebutuhan. Tetap ajukan?')}`)) return;
    const k = kontrakList.find((x) => x.id === kontrakId);
    const body = { tglFupb: tgl, cabang, pengaju, customer, kontrakId: kontrakId || null, kontrakNomor: k?.nomor || (kontrakId ? editing?.kontrakNomor : null) || null, catatan, items };
    setSaving(true);
    try {
      const r = editing ? await api.put<{ fupb: FupbRow }>(`/api/fupb/${editing.id}`, body) : await api.post<{ fupb: FupbRow }>('/api/fupb', body);
      toast(editing ? tr('FUP B disimpan') : `${r.fupb.noFupb} ${tr('diajukan ke Purchasing / IPC')}`, 'success');
      onSaved(r.fupb);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
        <div className="field">
          <label htmlFor="fb-tgl">{tr('Tanggal')}</label>
          <input id="fb-tgl" type="date" value={tgl} onChange={(e) => setTgl(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="fb-cab">{tr('Cabang')}</label>
          <select id="fb-cab" value={cabang} onChange={(e) => setCabang(e.target.value)} disabled={lockCab || !!editing}>
            <option value="">{tr('— pilih —')}</option>
            {CABANG_LIST.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="fb-peng">{tr('Nama yang mengajukan')}</label>
          <input id="fb-peng" type="text" value={pengaju} onChange={(e) => setPengaju(e.target.value)} maxLength={120} />
        </div>
        <div className="field">
          <label htmlFor="fb-cust">{tr('Customer (opsional)')}</label>
          <input id="fb-cust" type="text" value={customer} onChange={(e) => setCustomer(e.target.value)} list="fb-cust-list" placeholder={tr('kosongkan untuk stok umum')} maxLength={160} />
          <datalist id="fb-cust-list">{custNames.map((n) => <option key={n} value={n} />)}</datalist>
        </div>
        <div className="field">
          <label htmlFor="fb-kon">{tr('Kontrak (jika ada)')}</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <select id="fb-kon" value={kontrakId} onChange={(e) => setKontrakId(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
              <option value="">{tr('— tanpa kontrak —')}</option>
              {kontrakOpts.map((k) => <option key={k.id} value={k.id}>{k.nomor} · {k.grupNama || k.entitas[0] || ''}</option>)}
            </select>
            {kontrakId && <button type="button" className="btn btn-outline btn-sm" onClick={() => void fillFromKontrak()} title={tr('Isi Harga/kg dari harga kontrak untuk item yang cocok')}>{tr('Harga kontrak')}</button>}
          </div>
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>{tr('Material')}</div>
        <div className="field-note" style={{ margin: '0 0 8px' }}>{tr('Ambil spesifikasi dari stok gudang lewat kotak "Ambil dari stok", atau isi grade, bentuk & ukuran manual. Berat dihitung otomatis dari ukuran × qty.')}</div>
        <MaterialSpecEditor variant="fupb" rows={rows} onChange={setRows} cabang={cabang} />
      </div>

      <div className="field" style={{ marginTop: 12 }}>
        <label htmlFor="fb-cat">{tr('Catatan')}</label>
        <textarea id="fb-cat" value={catatan} onChange={(e) => setCatatan(e.target.value)} maxLength={1000} placeholder={tr('mis. pemakaian rutin customer 4 t/bulan, stok cabang tinggal 1 t')} />
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 12, padding: '10px 12px', background: '#F1F4F8', borderRadius: 8 }}>
        <span style={{ fontSize: 13.5 }}>
          {items.length} {tr('item')} · <b className="mono">{kgT(t.berat)}</b> · <b className="mono">{formatRupiah(t.harga)}</b>
          {t.estimasi ? ` · ${tr('kebutuhan paling awal')} ${formatDateID(t.estimasi)}` : ''}
        </span>
        <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
          {saving ? tr('Menyimpan…') : editing ? tr('Simpan perubahan') : tr('Ajukan ke Purchasing / IPC')}
        </button>
      </div>
    </>
  );
}

function FupbDetail({ f, canProcess, onChanged, onEdit }: { f: FupbRow; canProcess: boolean; onChanged: (f: FupbRow) => void; onEdit: () => void }) {
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const me = useDataStore((s) => s.currentUser);
  const [note, setNote] = useState(f.purchNote || '');
  const [busy, setBusy] = useState(false);
  const owner = !!me && (me.role === 'admin' || me.id === f.createdById || (['bm', 'salesadmin'].includes(me.role) && (me.cabang || '').toUpperCase() === f.cabang));
  const canEdit = owner && ['diajukan', 'diterima'].includes(f.status);
  const open = FUPB_OPEN.includes(f.status);
  const stock = useStock(true);
  const [report, setReport] = useState(false);
  const canReportIssue = !!me && (isPurchasingRoleClient(me.role) || me.role === 'admin');
  // Masalah aktif atas FUP B ini (dilaporkan Purchasing; diskusinya di thread FUP B di bawah).
  const activeIssue = useDataStore((s) => s.issues.find((i) => i.prospectId === `doc:fupb:${f.id}` && isOpenIssue(i))) || null;
  const [printing, setPrinting] = useState(false);
  const [signFor, setSignFor] = useState<'print' | 'pdf' | null>(null);
  const [signers, setSigners] = useState<Signer[]>([]);
  function openSign(mode: 'print' | 'pdf') {
    setSigners(loadSigners(f));
    setSignFor(mode);
  }
  async function printDoc(mode: 'print' | 'pdf') {
    const clean = signers.map((x) => ({ label: x.label.trim(), nama: x.nama.trim() })).filter((x) => x.label || x.nama);
    saveSigners(f.cabang, clean);
    setPrinting(true);
    try {
      const { fupbPdf, pdfDownload, pdfPrint } = await import('@/lib/purch-pdf');
      const doc = await fupbPdf({
        f,
        printedBy: me?.name || '-',
        stok: stock.items.length ? f.items.map((i) => stockPrintText(i, f.cabang, stock.items)) : undefined,
        stockAsOf: stock.meta?.asOf || null,
        signers: clean.length ? clean : undefined,
      });
      if (mode === 'pdf') pdfDownload(doc, `${f.noFupb}.pdf`);
      else pdfPrint(doc);
      setSignFor(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal membuat PDF', 'error');
    } finally {
      setPrinting(false);
    }
  }

  async function act(action: string) {
    const a = FUPB_ACTIONS[action];
    let n = note;
    if (a.needNote) {
      const v = window.prompt(`${tr(a.label)} FUP B ${f.noFupb}. ${tr('Alasan:')}`, action === 'batal' ? '' : note);
      if (v === null) return;
      if (!v.trim()) return toast(tr('Alasan wajib diisi'), 'error');
      n = v.trim();
    }
    setBusy(true);
    try {
      const r = await api.patch<{ fupb: FupbRow }>(`/api/fupb/${f.id}`, { action, note: a.side === 'purch' || a.needNote ? n : '' });
      onChanged(r.fupb);
      setNote(r.fupb.purchNote || '');
      toast(`${f.noFupb}: ${tr(FUPB_STATUS[a.to].label)}`, 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal', 'error');
    } finally {
      setBusy(false);
    }
  }
  async function saveNote() {
    setBusy(true);
    try {
      const r = await api.patch<{ fupb: FupbRow }>(`/api/fupb/${f.id}`, { action: 'note', note });
      onChanged(r.fupb);
      toast(tr('Catatan disimpan'), 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ lineHeight: 1.6, fontSize: 13.5 }}>
          <div><b className="mono">{f.noFupb}</b> · {formatDateID(f.tglFupb)} · {tr('Cabang')} <b>{f.cabang}</b></div>
          <div>{tr('Diajukan oleh')} <b>{f.pengaju}</b>{f.createdBy !== f.pengaju ? ` (${tr('diinput')} ${f.createdBy})` : ''}</div>
          <div>{tr('Customer')}: <b>{f.customer || tr('(stok umum)')}</b>{f.kontrakNomor ? ` · ${tr('Kontrak')} ${f.kontrakNomor}` : ''}</div>
          <div>{tr('Estimasi kebutuhan')}: <EstBadge date={f.estimasi} open={open} /></div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginBottom: 8 }}>
            <button type="button" className="btn btn-outline btn-sm" disabled={printing} onClick={() => openSign('print')} title={tr('Cetak formulir FUP B ini')}>🖨 {tr('Cetak')}</button>
            <button type="button" className="btn btn-outline btn-sm" disabled={printing} onClick={() => openSign('pdf')} title={tr('Unduh PDF FUP B ini')}>⤓ PDF</button>
            {canReportIssue && !activeIssue && (
              <button type="button" className="btn btn-outline btn-sm btn-flag" onClick={() => setReport(true)}>⚑ {tr('Laporkan masalah')}</button>
            )}
            {activeIssue && (
              <button type="button" className="btn btn-outline btn-sm btn-flag" onClick={() => { focusIssue(activeIssue.id); if (me && isPurchasingRoleClient(me.role)) useUiStore.getState().closeModal(); else useUiStore.getState().openModal('pipelineIssues'); }} title={tr('Buka di tab ⚑ Masalah')}>⚑ {tr('Masalah aktif')}</button>
            )}
          </div>
          <span className={`badge ${tone(f.status)}`} style={{ ...badgeStyle(f.status), fontSize: 13, padding: '4px 10px' }}>{tr(FUPB_STATUS[f.status]?.label || f.status)}</span>
          <div className="field-note" style={{ margin: '4px 0 0' }}>{tr(FUPB_STATUS[f.status]?.hint || '')}</div>
        </div>
      </div>

      {signFor && (
        <div className="fb-sign">
          <div className="fb-sign-head">
            <b>{tr('Penandatangan di formulir')}</b>
            <span className="field-note" style={{ margin: 0 }}>{tr('Isi jabatan / keterangan dan nama. Kosongkan nama untuk diisi tangan. Isian diingat per cabang di browser ini.')}</span>
          </div>
          {signers.map((x, k) => (
            <div key={k} className="fb-sign-row">
              <span className="fb-sign-no">{k + 1}</span>
              <label className="sr-only" htmlFor={`fb-sl-${k}`}>{tr('Jabatan / keterangan')} {k + 1}</label>
              <input id={`fb-sl-${k}`} type="text" value={x.label} maxLength={60} placeholder={tr('mis. Diketahui oleh BM DKI')} onChange={(e) => setSigners(signers.map((y, i) => (i === k ? { ...y, label: e.target.value } : y)))} />
              <label className="sr-only" htmlFor={`fb-sn-${k}`}>{tr('Nama')} {k + 1}</label>
              <input id={`fb-sn-${k}`} type="text" value={x.nama} maxLength={60} placeholder={tr('nama (opsional)')} onChange={(e) => setSigners(signers.map((y, i) => (i === k ? { ...y, nama: e.target.value } : y)))} />
              <button type="button" className="icon-btn" aria-label={`${tr('Hapus penandatangan')} ${k + 1}`} disabled={signers.length <= 1} onClick={() => setSigners(signers.filter((_, i) => i !== k))}>×</button>
            </div>
          ))}
          <div className="fb-sign-actions">
            <button type="button" className="btn btn-ghost btn-sm" disabled={signers.length >= 4} onClick={() => setSigners([...signers, { label: '', nama: '' }])}>+ {tr('Tambah penandatangan')}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSigners(defaultSigners(f))}>{tr('Kembalikan default')}</button>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setSignFor(null)}>{tr('Batal')}</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={printing} onClick={() => void printDoc(signFor)}>
              {printing ? tr('Menyiapkan…') : signFor === 'pdf' ? `⤓ ${tr('Unduh PDF')}` : `🖨 ${tr('Cetak')}`}
            </button>
          </div>
        </div>
      )}

      <div className="table-wrap">
        <table className="simple-table">
          <thead>
            <tr>
              <th>#</th>
              <th>{tr('Material')}</th>
              <th style={{ textAlign: 'right' }}>{tr('Qty')}</th>
              <th style={{ textAlign: 'right' }}>{tr('Berat')}</th>
              <th style={{ textAlign: 'right' }}>{tr('Harga/kg')}</th>
              <th style={{ textAlign: 'right' }}>{tr('Total')}</th>
              <th>{tr('Estimasi kebutuhan')}</th>
            </tr>
          </thead>
          <tbody>
            {f.items.map((i, k) => [
              <tr key={k}>
                <td className="mono">{k + 1}</td>
                <td>
                  <b>{i.uraian}</b>
                  <div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>
                    {[i.grade, i.bentuk].filter(Boolean).join(' · ')}
                    {i.stokItemNo ? ` · ${tr('stok')} ${i.stokItemNo}` : ` · ${tr('isi manual')}`}
                  </div>
                </td>
                <td className="mono" style={{ textAlign: 'right' }}>{num(i.qty).toLocaleString('id-ID')}</td>
                <td className="mono" style={{ textAlign: 'right' }}>{kgT(itemBerat(i))}<div style={{ fontSize: 11, color: 'var(--text-soft)' }}>{num(i.beratPc).toLocaleString('id-ID')} kg/pc</div></td>
                <td className="mono" style={{ textAlign: 'right' }}>{i.hargaKg ? formatRupiah(i.hargaKg) : '-'}</td>
                <td className="mono" style={{ textAlign: 'right' }}>{itemTotal(i) ? formatRupiah(Math.round(itemTotal(i))) : '-'}</td>
                <td><EstBadge date={i.estimasi || null} open={open} /></td>
              </tr>,
              <tr key={`${k}-stk`} className="fb-stk-row">
                <td />
                <td colSpan={6}>
                  <FupbItemStock item={i} cabang={f.cabang} stock={stock} />
                </td>
              </tr>,
            ])}
            <tr style={{ background: '#F1F4F8', fontWeight: 700 }}>
              <td />
              <td>{tr('Total')}</td>
              <td />
              <td className="mono" style={{ textAlign: 'right' }}>{kgT(f.totalBerat)}</td>
              <td />
              <td className="mono" style={{ textAlign: 'right' }}>{formatRupiah(Math.round(f.totalHarga))}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      {f.catatan && <div style={{ fontSize: 13.5 }}><b>{tr('Catatan pengaju')}:</b> {f.catatan}</div>}

      {canProcess ? (
        <div style={{ border: '1px solid var(--border, #DDE3EA)', borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <b>{tr('Purchasing / IPC')}</b>
          <label htmlFor="fb-note" className="sr-only">{tr('Catatan Purchasing')}</label>
          <textarea id="fb-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={tr('no PO vendor, ETA, sumber (mill / impor), alasan bila ditolak…')} maxLength={1000} />
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {Object.entries(FUPB_ACTIONS)
              .filter(([, a]) => a.side === 'purch' && a.from.includes(f.status))
              .map(([k, a]) => (
                <button key={k} type="button" className={`btn btn-sm ${k === 'tolak' ? 'btn-outline' : 'btn-primary'}`} style={k === 'tolak' ? { color: '#9C3324', borderColor: '#E3A39C' } : undefined} disabled={busy} onClick={() => void act(k)}>
                  {tr(a.label)}
                </button>
              ))}
            <button type="button" className="btn btn-sm btn-outline" disabled={busy || note === (f.purchNote || '')} onClick={() => void saveNote()}>{tr('Simpan catatan')}</button>
          </div>
        </div>
      ) : (
        f.purchNote && <div style={{ fontSize: 13.5, background: '#FFF7EE', borderRadius: 8, padding: '8px 12px' }}><b>{tr('Catatan Purchasing / IPC')}:</b> {f.purchNote}</div>
      )}

      {owner && (canEdit || FUPB_ACTIONS.batal.from.includes(f.status)) && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canEdit && <button type="button" className="btn btn-outline btn-sm" onClick={onEdit}>{tr('Ubah usulan')}</button>}
          {FUPB_ACTIONS.batal.from.includes(f.status) && (
            <button type="button" className="btn btn-outline btn-sm" style={{ color: '#9C3324', borderColor: '#E3A39C' }} disabled={busy} onClick={() => void act('batal')}>{tr('Batalkan usulan')}</button>
          )}
        </div>
      )}

      <div>
        <b style={{ fontSize: 13.5 }}>{tr('Diskusi')}</b>
        <div className="field-note" style={{ margin: '2px 0 8px' }}>{tr('Pengaju, cabang, Purchasing / IPC dan GM Operation membaca thread yang sama; PIC masalah FUP B ini ikut berdiskusi di sini.')}</div>
        <ItemChat entity="fupb" entityId={f.id} />
      </div>

      {report && (
        <PurchIssueModal
          target={{
            fupbId: f.id,
            noDoc: f.noFupb,
            cabang: f.cabang,
            customer: f.customer || '',
            sales: f.pengaju,
            hasProspect: false,
            items: f.items.map((it) => it.uraian).filter(Boolean),
          }}
          onClose={() => setReport(false)}
        />
      )}

      <div>
        <b style={{ fontSize: 13.5 }}>{tr('Riwayat')}</b>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6, fontSize: 12.5 }}>
          {[...f.history].reverse().map((h, k) => (
            <div key={k} style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 8 }}>
              <span style={{ color: 'var(--text-soft)' }}>{formatDateTimeID(h.at)}</span>
              <span><b>{h.status === 'dibuat' ? tr('Diajukan') : h.status === 'diubah' ? tr('Diubah') : tr(FUPB_STATUS[h.status as FupbStatus]?.label || h.status)}</b> · {h.by}{h.note ? ` — ${h.note}` : ''}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Stok gudang yang cocok dengan satu item FUP B: grade + bentuk + ukuran
 * (matchStock), stok yang dipilih pengaju selalu ikut. Menampilkan jumlah per
 * lokasi, lokasi cabang pengaju didahulukan, dan apakah stok ukuran sama
 * cukup untuk berat yang diusulkan. Tanpa HPP.
 */
function FupbItemStock({ item, cabang, stock }: { item: FupbItem; cabang: string; stock: StockData }) {
  const tr = useT();
  const cab = cabang.toUpperCase();
  const { rows, totKg, locKg } = useMemo(() => itemStockSummary(item, cab, stock.items), [item, stock.items, cab]);
  if (!stock.items.length) return <div className="fb-stk-note">{stock.meta ? tr('Data stok kosong.') : tr('Memuat stok…')}</div>;
  const needKg = itemBerat(item);
  const asOf = stock.meta?.asOf ? ` ${tr('per')} ${formatDateID(stock.meta.asOf)}` : '';
  if (!rows.length) {
    return (
      <div className="fb-stk">
        <div className="fb-stk-head"><span className="badge rust">{tr('Stok kosong')}</span> {tr('Tidak ada stok')} {item.grade || ''} {item.bentuk || ''} {tr('ukuran ini atau sedikit lebih besar')}{asOf}.</div>
      </div>
    );
  }
  const short = needKg - totKg;
  return (
    <div className="fb-stk">
      <div className="fb-stk-head">
        <b>{tr('Stok gudang')}{asOf}:</b> {kgT(totKg)} {tr('ukuran sama')}
        {cab ? <> · <b>{kgT(locKg)}</b> {tr('di')} {cab}</> : null}
        {' · '}{tr('diusulkan')} {kgT(needKg)}
        {totKg <= 0 ? (
          <span className="badge rust" style={{ marginLeft: 8 }}>{tr('tidak ada ukuran sama')}</span>
        ) : short > 0 ? (
          <span className="badge amber" style={{ marginLeft: 8 }}>{tr('kurang')} {kgT(short)}</span>
        ) : (
          <span className="badge green" style={{ marginLeft: 8 }}>{tr('stok cukup')}</span>
        )}
      </div>
      {rows.map((m) => {
        const locs = Object.entries(m.row.locations)
          .filter(([, q]) => q > 0)
          .sort((a, b) => Number(locCabang(b[0]) === cab) - Number(locCabang(a[0]) === cab) || b[1] - a[1]);
        const fsv = m.row.fsv ? FSV_META[m.row.fsv] : null;
        return (
          <div key={m.row.id} className="fb-stk-line">
            <div className="fb-stk-desc">
              <b>{m.row.description}</b>
              <span className="mono"> {m.row.itemNo}</span>
              {item.stokItemNo === m.row.itemNo && <span className="badge steel" style={{ marginLeft: 6 }}>{tr('dipilih pengaju')}</span>}
              {!m.exact && <span className="badge amber" style={{ marginLeft: 6 }}>{tr('ukuran lebih besar')}</span>}
              {m.fits === false && <span className="badge amber" style={{ marginLeft: 6 }}>{tr('lembar lebih kecil')}</span>}
              {fsv && <span className={`badge ${fsv.cls}`} style={{ marginLeft: 6 }}>{tr(fsv.short)}</span>}
            </div>
            <div className="fb-stk-qty mono">{fmtQty(m.row.qty)} {unitShort(m.row.unit)}</div>
            <div className="fb-stk-locs">
              {locs.map(([l, q]) => (
                <span key={l} className={`fb-stk-loc${locCabang(l) === cab ? ' own' : ''}`}>{locLabel(l)} <b className="mono">{fmtQty(q)}</b></span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Ringkasan stok gudang ukuran sama untuk satu item FUP B (dipakai layar & cetak). */
function itemStockSummary(item: FupbItem, cabang: string, items: StockRow[]) {
  const cab = cabang.toUpperCase();
  const need = { grade: String(item.grade || ''), bentuk: String(item.bentuk || ''), dim: (item.dim || {}) as Record<string, string> };
  const m = matchStock(need, items, cab, 6);
  const picked = item.stokItemNo ? items.find((s) => s.itemNo === item.stokItemNo) : undefined;
  if (picked && !m.some((x) => x.row.itemNo === picked.itemNo)) m.unshift({ row: picked, exact: true, fits: null, sameVariant: true, local: false });
  const usable = m.filter((x) => x.exact && x.fits !== false && (!x.row.unit || /kg/i.test(x.row.unit)));
  const totKg = usable.reduce((t, x) => t + x.row.qty, 0);
  const locKg = usable.reduce((t, x) => t + Object.entries(x.row.locations).reduce((a, [l, q]) => a + (locCabang(l) === cab ? q : 0), 0), 0);
  return { rows: m, usable, totKg, locKg };
}

/** Teks stok untuk PDF: total ukuran sama, di cabang, cukup/kurang, lokasi teratas. */
function stockPrintText(item: FupbItem, cabang: string, items: StockRow[]): { text: string; ok: boolean | null } {
  const { usable, totKg, locKg } = itemStockSummary(item, cabang, items);
  const need = itemBerat(item);
  if (!usable.length) return { text: 'tidak ada stok ukuran sama', ok: false };
  const loc = new Map<string, number>();
  usable.forEach((x) => Object.entries(x.row.locations).forEach(([l, q]) => { if (q > 0) loc.set(locLabel(l), (loc.get(locLabel(l)) || 0) + q); }));
  const top = [...loc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([l, q]) => `${l} ${fmtQty(Math.round(q))}`).join(', ');
  const short = need - totKg;
  return { text: `${fmtQty(Math.round(totKg))} kg (${cabang} ${fmtQty(Math.round(locKg))}) - ${short > 0 ? `kurang ${fmtQty(Math.round(short))} kg` : 'cukup'}\n${top}`, ok: short <= 0 };
}

interface Signer {
  label: string;
  nama: string;
}
const SIGN_KEY = 'tira.fupb.signers.';
function defaultSigners(f: FupbRow): Signer[] {
  return [
    { label: 'Diajukan oleh', nama: f.pengaju },
    { label: `Diketahui oleh BM ${f.cabang}`, nama: '' },
    { label: 'Diterima oleh Purchasing / IPC', nama: '' },
  ];
}
/** Penandatangan terakhir untuk cabang ini (browser ini); baris pertama selalu memakai nama pengaju FUP B. */
function loadSigners(f: FupbRow): Signer[] {
  try {
    const raw = window.localStorage.getItem(SIGN_KEY + f.cabang);
    const list = raw ? (JSON.parse(raw) as Signer[]) : null;
    if (Array.isArray(list) && list.length) {
      const rows = list.slice(0, 4).map((x) => ({ label: String(x.label || ''), nama: String(x.nama || '') }));
      if (/diajukan/i.test(rows[0].label)) rows[0] = { ...rows[0], nama: f.pengaju };
      return rows;
    }
  } catch {
    /* storage tidak tersedia */
  }
  return defaultSigners(f);
}
function saveSigners(cabang: string, list: Signer[]) {
  try {
    window.localStorage.setItem(SIGN_KEY + cabang, JSON.stringify(list.slice(0, 4)));
  } catch {
    /* storage tidak tersedia */
  }
}
