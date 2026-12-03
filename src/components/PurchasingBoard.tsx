'use client';
import { PoIndentTab } from './purchasing/PoIndentTab';
import { isPurchasingRoleClient } from '@/lib/doc-lines';
import { canEditPoIndent, canSeeHpp, canSeePoIndent, canSeeVendors, isOpsLead } from '@/lib/roles';
import { LeadDesk } from './leaddesk/LeadDesk';
import { actualMargin, hasHpp, hppIdr, sellPrice, type RfqHppFields } from '@/lib/rfq-price';
import { avlOf, suggestVendors } from '@/lib/vendor-profile';
import { VendorRequestPanel } from './purchasing/VendorRequestPanel';
import { RfqQcdTab } from './purchasing/RfqQcdTab';
import { PurchIssueModal } from './purchasing/PurchIssueModal';
import { VendorDirectory } from './purchasing/VendorDirectory';

type HppItem = RfqItem & RfqHppFields;

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { IssueBoard } from './issues/IssueBoard';
import { isOpenIssue } from '@/lib/issues';
import { IconEdit, IconTrash, IconWa } from './icons';
import { AttachmentList } from './AttachmentList';
import { MaxToggle, useModalMax } from './Modal';
import { ItemChat } from './ItemChat';
import { WORKFLOW_META, WORKFLOW_STAGES, workflowStage, type WorkflowStage } from '@/lib/purchasing-workflow';
import type { VendorRequest } from '@/lib/vendor-request';
import { formatDateID, formatDateTimeID, formatRupiah, normalizeLine, num, todayStr } from '@/lib/format';
import { api } from '@/lib/api-client';
import { getSocket } from '@/lib/socket-client';
import { useDataStore } from '@/store/useDataStore';
import { useUiStore } from '@/store/useUiStore';
import type { Fupa, PurchDocType, Rfq, RfqItem } from '@/lib/types';
import { canNow, useCan } from '@/hooks/useCan';

import { useT } from '@/store/useLangStore';
type Tab = 'beranda' | 'dashboard' | 'masuk' | 'vendor' | 'masalah' | 'indent' | 'qcd';

/** One row in the combined RFQ + FUP A worklist. */
interface PurchDoc {
  id: string;
  jenis: PurchDocType;
  noDoc: string;
  tglDoc: string;
  cabang: string;
  customer: string;
  requestedBy: string;
  itemCount: number;
  /** First material plus a "+N lainnya" tail — mirrors purchMaterialSummary(). */
  materialSummary: string;
  purchStatus: number;
  /** Sales-side document status; 'Selesai' short-circuits the workflow stage. */
  status: Rfq['status'];
  purchNotes: string | null;
  sentToPurchasingAt: string | null;
  openedByPurchasingAt: string | null;
  openedByName: string | null;
  jawabanByName: string | null;
  noQuote: boolean;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  /** FUP A only — how the shared stager knows a FUP A has been answered. */
  jawabanFupaDikirim?: boolean;
  sourceNoRfq?: string;
  items: RfqItem[];
  /** Masuk ke Purchasing (terkirim, atau dibuat bila tidak tercatat) dan saat jawaban dikirim ke Sales. */
  sentAt: string;
  answeredAt: string | null;
}

function toDoc(r: Rfq | Fupa, jenis: PurchDocType): PurchDoc {
  const isRfq = jenis === 'RFQ';
  return {
    id: r.id,
    jenis,
    noDoc: (isRfq ? (r as Rfq).noRfq : (r as Fupa).noFupa) || '',
    tglDoc: (isRfq ? (r as Rfq).tglRfq : (r as Fupa).tglFupa) || '',
    cabang: r.cabang || '',
    customer: r.customer || '',
    requestedBy: r.requestedBy || '',
    itemCount: r.items?.length ?? 0,
    cancelledAt: r.cancelledAt ?? null,
    cancelledBy: r.cancelledBy ?? null,
    cancelReason: r.cancelReason ?? null,
    materialSummary: (() => {
      const items = r.items ?? [];
      if (items.length === 0) return '-';
      const extra = items.length > 1 ? ` (+${items.length - 1} lainnya)` : '';
      return `${items[0].material || '-'}${extra}`;
    })(),
    purchStatus: r.purchStatus ?? 0,
    status: r.status,
    purchNotes: r.purchNotes,
    sentToPurchasingAt: r.sentToPurchasingAt,
    openedByPurchasingAt: r.openedByPurchasingAt,
    openedByName: r.openedByName ?? null,
    jawabanByName: r.jawabanByName ?? null,
    noQuote: r.noQuote,
    jawabanFupaDikirim: isRfq ? undefined : (r as Fupa).jawabanFupaDikirim,
    sourceNoRfq: isRfq ? undefined : (r as Fupa).sourceNoRfq || '-',
    items: r.items ?? [],
    sentAt: r.sentToPurchasingAt || r.createdAt,
    answeredAt: (isRfq ? (r as Rfq).jawabanRfqAt : (r as Fupa).jawabanFupaAt) || null,
  };
}

// Line values are freeform text Sales types in (e.g. '01'..'05'), not a fixed
// enum, so lines get a *stable* color by hashing the value into a fixed
// palette rather than assigning colors in encounter order — the latter would
// shift every time the underlying data changes.
const LINE_PALETTE = ['steel', 'amber', 'green', 'rust', 'violet', 'teal', 'pink', 'slate'];

function lineColor(line: string): string {
  if (!line) return 'slate';
  let hash = 0;
  for (let i = 0; i < line.length; i++) hash = (hash * 31 + line.charCodeAt(i)) >>> 0;
  return LINE_PALETTE[hash % LINE_PALETTE.length];
}

function recordLines(d: PurchDoc): string[] {
  return Array.from(new Set(d.items.map((m) => (m.line || '').trim()).filter(Boolean)));
}

/** Each line code a document carries, splitting "02, 05" and padding "5" -> "05"; '' when none. */
function docLineCodes(d: PurchDoc): string[] {
  const codes = new Set<string>();
  d.items.forEach((m) => normalizeLine(m.line).split(/\s*,\s*/).forEach((c) => c && codes.add(c)));
  return Array.from(codes);
}

const NO_LINE = '(Tanpa Line)';

interface LineKpi {
  line: string;
  rfq: number;
  fupa: number;
  items: number;
  stages: Record<number, number>;
  /** Sum / count of hours from masuk Purchasing to jawaban terkirim, for the average. */
  respHours: number;
  respN: number;
}

/**
 * Dashboard "KPI per Line": documents and materials per line, by workflow
 * stage. A document with materials on two lines counts under both.
 */
function buildLineKpis(docs: PurchDoc[]): LineKpi[] {
  const map = new Map<string, LineKpi>();
  const get = (line: string) => {
    let k = map.get(line);
    if (!k) map.set(line, (k = { line, rfq: 0, fupa: 0, items: 0, stages: {}, respHours: 0, respN: 0 }));
    return k;
  };
  docs.forEach((d) => {
    const stage = workflowStage(d);
    const codes = docLineCodes(d);
    const hours = d.answeredAt && d.sentAt ? (Date.parse(d.answeredAt) - Date.parse(d.sentAt)) / 3_600_000 : NaN;
    (codes.length ? codes : [NO_LINE]).forEach((c) => {
      const k = get(c);
      if (Number.isFinite(hours) && hours >= 0) {
        k.respHours += hours;
        k.respN++;
      }
      if (d.jenis === 'RFQ') k.rfq++;
      else k.fupa++;
      k.stages[stage] = (k.stages[stage] || 0) + 1;
    });
    d.items.forEach((m) => {
      const its = normalizeLine(m.line).split(/\s*,\s*/).filter(Boolean);
      (its.length ? its : [NO_LINE]).forEach((c) => get(c).items++);
    });
  });
  return Array.from(map.values()).sort((a, b) => (a.line === NO_LINE ? 1 : b.line === NO_LINE ? -1 : a.line.localeCompare(b.line)));
}

/** "5 jam" under a day, else "2,4 hari". */
function formatDuration(hours: number): string {
  if (hours < 1) return '< 1 jam';
  if (hours < 24) return `${Math.round(hours)} jam`;
  return `${(hours / 24).toLocaleString('id-ID', { maximumFractionDigits: 1 })} hari`;
}

function recordLineKey(d: PurchDoc): string {
  const lines = recordLines(d);
  return lines.length > 0 ? lines.join(', ') : '(Tanpa Line)';
}

const CURRENCY_OPTIONS = ['IDR', 'USD', 'EUR', 'SGD', 'CNY', 'JPY'];
const UOM_OPTIONS = ['KG', 'PCS', 'MT', 'LOT', 'M', 'BATANG', 'LEMBAR'];

/** Nama PIC Purchasing di bawah badge status: yang membuka (Diterima) & yang menjawab (Dijawab). */
function StatusPic({ d }: { d: PurchDoc }) {
  const tr = useT();
  const st = workflowStage(d);
  if (st === 1 || st === 6) return null;
  const opened = d.openedByName && d.openedByPurchasingAt;
  const answered = st === 3 || st === 4 ? d.jawabanByName : null;
  if (!opened && !answered) return null;
  return (
    <div className="purch-pic">
      {opened && <div title={formatDateTimeID(d.openedByPurchasingAt!)}>{tr("Dibuka oleh")} <b>{d.openedByName}</b></div>}
      {answered && <div title={d.answeredAt ? formatDateTimeID(d.answeredAt) : ''}>{tr("Dijawab oleh")} <b>{answered}</b></div>}
    </div>
  );
}

/** One row of the worklist, shared by the flat and grouped renderings. */
function PurchasingRow({ d, chatCount, onDetail, onCancel }: { d: PurchDoc; chatCount: number; onDetail: (d: PurchDoc) => void; onCancel: ((d: PurchDoc) => void) | null }) {
  const tr = useT();
  const meta = WORKFLOW_META[workflowStage(d)];
  const lines = recordLines(d);
  return (
    <tr>
      <td><span className={`badge ${d.jenis === 'RFQ' ? 'steel' : 'amber'}`}>{d.jenis === 'RFQ' ? 'RFQ' : 'FUP A'}</span></td>
      <td className="mono" style={{ fontWeight: 600 }}>{d.noDoc || '-'}</td>
      <td>{formatDateID(d.tglDoc)}</td>
      <td>
        {lines.length === 0
          ? '-'
          : lines.map((ln) => (
              <span key={ln} style={{ display: 'inline-flex', alignItems: 'center', marginRight: 8 }}>
                <span className={`line-dot ${lineColor(ln)}`} />
                {ln}
              </span>
            ))}
      </td>
      <td>{d.cabang || '-'}</td>
      <td>{d.customer || '-'}</td>
      <td>{d.materialSummary}</td>
      <td className="center">{chatCount ? <span className="item-chat-bubble">{chatCount > 9 ? '9+' : chatCount}</span> : '-'}</td>
      <td>{d.requestedBy || '-'}</td>
      <td className="center">{d.itemCount}</td>
      <td><span className={`badge ${meta.color}`}>{meta.label}</span><StatusPic d={d} /></td>
      <td>
        <div className="row-actions">
          <button type="button" className="btn btn-outline btn-sm" onClick={() => onDetail(d)}>{tr("Detail")}</button>
          {onCancel && (
            d.cancelledAt ? (
              <button type="button" className="btn btn-outline btn-sm" title={`Dibatalkan oleh ${d.cancelledBy || '-'} — ${d.cancelReason || ''}`} onClick={() => onCancel(d)}>
                {tr("Aktifkan")}
              </button>
            ) : (
              <button type="button" className="icon-btn danger" title={tr("Batalkan dokumen (wajib isi alasan)")} onClick={() => onCancel(d)}>
                <IconTrash />
              </button>
            )
          )}
        </div>
      </td>
    </tr>
  );
}

/**
 * The purchasing worklist. Rendered full-page for the purchasing role and
 * inside a modal (readOnly) for everyone else — one tree rather than the
 * prototype's two parallel implementations of the same data.
 */
export function PurchasingBoard({
  readOnly: readOnlyProp = false,
  standalone = false,
}: {
  readOnly?: boolean;
  /** True on the dedicated /purchasing page; false inside the monitor modal.
      The single-file app words the empty dashboard differently in each. */
  standalone?: boolean;
}) {
  const tr = useT();
  // Kelola Role: tanpa hak Tambah/Ubah Purchasing, halaman Purchasing menjadi hanya-baca.
  const purchE = useCan('purch', 'e');
  const purchD = useCan('purch', 'd');
  const readOnly = readOnlyProp || !purchE;
  const rfqs = useDataStore((s) => s.rfqs);
  const fupas = useDataStore((s) => s.fupas);
  const vendors = useDataStore((s) => s.vendors);
  const upsertRfq = useDataStore((s) => s.upsertRfq);
  const upsertFupa = useDataStore((s) => s.upsertFupa);
  const toast = useDataStore((s) => s.toast);

  const openModal = useUiStore((s) => s.openModal);
  const isPic05 = useDataStore((s) => s.currentUser?.role === 'purchasing05');
  // GM Operation / VP: ruang kerja dibuka di Beranda pimpinan.
  const opsLead = standalone && isOpsLead(useDataStore.getState().currentUser?.role);
  const [tab, setTab] = useState<Tab>(opsLead ? 'beranda' : 'dashboard');
  // Tab ⚑ Masalah (halaman Purchasing): masalah pipeline yang menjadikan user ini PJ.
  const issues = useDataStore((s) => s.issues);
  const myId = useDataStore((s) => s.currentUser?.id || '');
  const issueCount = issues.filter((i) => isOpenIssue(i) && i.pjIds.includes(myId)).length;
  const issueFocus = useUiStore((s) => s.issueFocus);
  if (standalone && issueFocus && tab !== 'masalah') setTab('masalah');
  // Dari notifikasi target kedatangan.
  const purchTabFocus = useUiStore((s) => s.purchTabFocus);
  useEffect(() => {
    if (purchTabFocus !== 'indent') return;
    useUiStore.setState({ purchTabFocus: null });
    setTab('indent');
  }, [purchTabFocus]);
  const seePoIndent = canSeePoIndent(useDataStore.getState().currentUser?.role);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [jenisFilter, setJenisFilter] = useState('');
  const [lineFilter, setLineFilter] = useState('');
  const [masukView, setMasukView] = useState<'table' | 'card'>('table');
  const [groupBy, setGroupBy] = useState<'' | 'line' | 'status'>('');
  const [sortBy, setSortBy] = useState<'waktu' | 'line'>('waktu');
  const [chatCounts, setChatCounts] = useState<Record<string, number>>({});
  const [detail, setDetail] = useState<PurchDoc | null>(null);

  const docs = useMemo(
    () =>
      // Hanya dokumen yang sudah "Kirim ke Purchasing" — Draft (termasuk yang baru
      // dikirim lewat WhatsApp / Email) belum masuk antrean Purchasing.
      [
        ...rfqs.filter((r) => r.status !== 'Draft').map((r) => toDoc(r, 'RFQ')),
        ...fupas.filter((f) => f.status !== 'Draft').map((f) => toDoc(f, 'FUPA')),
      ].sort((a, b) => (b.tglDoc || '').localeCompare(a.tglDoc || '')),
    [rfqs, fupas],
  );

  /**
   * Opening a document is what advances it to stage 2 "Diterima". Fire-and-forget
   * and Purchasing/Admin only — the route ignores repeats, and a non-Purchasing
   * viewer must not make the document look picked up.
   */
  const openDetail = useCallback(
    (d: PurchDoc) => {
      setDetail(d);
      if (readOnly || d.openedByPurchasingAt) return;
      const url = d.jenis === 'RFQ' ? `/api/rfqs/${d.id}` : `/api/fupas/${d.id}`;
      api
        .patch<{ rfq?: Rfq; fupa?: Fupa }>(url, { action: 'mark-opened' })
        .then((res) => {
          if (res.rfq) upsertRfq(res.rfq);
          if (res.fupa) upsertFupa(res.fupa);
        })
        .catch(() => {});
    },
    [readOnly, upsertRfq, upsertFupa],
  );

  // A notification toast can ask for one document's detail. Runs off `docs` so
  // it still resolves when the request lands before bootstrap has filled the
  // stores; cleared once consumed so re-opening the board doesn't reopen it.
  const currentUser = useDataStore((s) => s.currentUser);
  // Membatalkan menghentikan dokumen untuk semua orang, jadi dibatasi ke
  // peran yang juga berhak mengisi jawabannya.
  const canCancel = canNow('rfq', 'e') && !!currentUser && ['purchasing', 'purchasing05', 'admin', 'gm', 'gmops', 'vp'].includes(currentUser.role);
  const askCancel = useCallback((d: PurchDoc) => {
    useUiStore.setState({ cancelDocCtx: { jenis: d.jenis, id: d.id, noDoc: d.noDoc, customer: d.customer, cancelled: !!d.cancelledAt } });
    useUiStore.getState().openModal('cancelDoc');
  }, []);

  const purchDetailCtx = useUiStore((s) => s.purchDetailCtx);
  useEffect(() => {
    if (!purchDetailCtx) return;
    const target = docs.find((d) => d.jenis === purchDetailCtx.jenis && d.id === purchDetailCtx.id);
    if (!target) return;
    setTab('masuk');
    openDetail(target);
    useUiStore.setState({ purchDetailCtx: null });
  }, [purchDetailCtx, docs, openDetail]);

  const filtered = useMemo(() => {
    let l = docs;
    if (jenisFilter) l = l.filter((d) => d.jenis === jenisFilter);
    if (lineFilter) l = l.filter((d) => {
      const codes = docLineCodes(d);
      return lineFilter === NO_LINE ? codes.length === 0 : codes.includes(lineFilter);
    });
    if (statusFilter !== '') l = l.filter((d) => String(workflowStage(d)) === statusFilter);
    if (search) {
      const q = search.toLowerCase();
      l = l.filter((d) => d.noDoc.toLowerCase().includes(q) || d.customer.toLowerCase().includes(q) || d.cabang.toLowerCase().includes(q));
    }
    return l;
  }, [docs, jenisFilter, lineFilter, statusFilter, search]);

  const lineKpis = useMemo(() => buildLineKpis(docs), [docs]);

  const me = useDataStore((s) => s.currentUser);
  async function printList(mode: 'print' | 'pdf') {
    try {
      const { worklistPdf, pdfDownload, pdfPrint } = await import('@/lib/purch-pdf');
      const label = [
        jenisFilter && (jenisFilter === 'RFQ' ? 'RFQ' : 'FUP A'),
        lineFilter && (lineFilter === NO_LINE ? lineFilter : `Line ${lineFilter}`),
        statusFilter && WORKFLOW_META[Number(statusFilter) as WorkflowStage]?.label.replace(/^\d+\.\s*/, ''),
        search.trim() && `cari "${search.trim()}"`,
      ].filter(Boolean).join(' · ');
      const doc = await worklistPdf({
        rows: filtered.map((d) => ({
          jenis: d.jenis,
          noDoc: d.noDoc,
          tglDoc: d.tglDoc,
          cabang: d.cabang,
          customer: d.customer,
          requestedBy: d.requestedBy,
          items: d.items,
          stage: workflowStage(d),
          sentAt: d.sentAt,
          openedAt: d.openedByPurchasingAt,
          openedByName: d.openedByName,
          answeredAt: d.answeredAt,
          jawabanByName: d.jawabanByName,
        })),
        filterLabel: label,
        printedBy: me?.name || '-',
      });
      if (mode === 'pdf') pdfDownload(doc, `Permintaan_Masuk_${todayStr()}.pdf`);
      else pdfPrint(doc);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal membuat PDF', 'error');
    }
  }


  // groupBy 'line'/'status' takes over ordering entirely (rows are shown
  // section by section, newest first within each section); otherwise the flat
  // list follows sortBy — 'waktu' is the docs default (newest tglDoc first),
  // 'line' re-sorts that same list by line instead.
  const sortedFlat = useMemo(() => {
    if (sortBy === 'line') {
      return [...filtered].sort(
        (a, b) => recordLineKey(a).localeCompare(recordLineKey(b)) || (b.tglDoc || '').localeCompare(a.tglDoc || ''),
      );
    }
    return filtered;
  }, [filtered, sortBy]);

  const groupedSections = useMemo(() => {
    if (!groupBy) return null;
    const map = new Map<string, PurchDoc[]>();
    filtered.forEach((d) => {
      const key = groupBy === 'line' ? recordLineKey(d) : WORKFLOW_META[workflowStage(d)].label;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(d);
    });
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filtered, groupBy]);

  // Dashboard KPI tallies, on the same 5 automatic stages the worklist shows.
  const stageCounts = useMemo(() => {
    const by: Record<number, number> = {};
    docs.forEach((d) => { const st = workflowStage(d); by[st] = (by[st] || 0) + 1; });
    return by;
  }, [docs]);

  // Unread discussion per document, for the "Diskusi" column. Two requests for
  // the whole worklist rather than one per row; refreshed when a message lands.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      (['rfq', 'fupa'] as const).forEach((entity) => {
        api
          .get<{ counts: Record<string, number> }>(`/api/item-chat?entity=${entity}&counts=1`)
          .then((d) => {
            if (cancelled) return;
            const jenis = entity === 'rfq' ? 'RFQ' : 'FUPA';
            setChatCounts((prev) => {
              const next = { ...prev };
              Object.entries(d.counts || {}).forEach(([id, n]) => { next[`${jenis}:${id}`] = n; });
              return next;
            });
          })
          .catch(() => {});
      });
    };
    load();

    const sock = getSocket();
    const onMessage = () => load();
    sock.on('itemchat:message', onMessage);
    return () => {
      cancelled = true;
      sock.off('itemchat:message', onMessage);
    };
  }, []);

  const VENDOR_HEADER = ['NAMA VENDOR', 'PIC', 'NO WHATSAPP', 'EMAIL', 'KATEGORI', 'ALAMAT', 'CATATAN'];
  const VENDOR_COLS = [{ wch: 30 }, { wch: 18 }, { wch: 16 }, { wch: 26 }, { wch: 20 }, { wch: 36 }, { wch: 26 }];

  async function exportVendors() {
    if (vendors.length === 0) return toast('Tidak ada data vendor untuk diexport', 'error');
    const XLSX = await import('xlsx');
    const aoa: unknown[][] = [VENDOR_HEADER];
    vendors.forEach((v) => aoa.push([v.nama || '', v.pic || '', v.wa || '', v.email || '', v.kategori || '', v.alamat || '', v.catatan || '']));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = VENDOR_COLS;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Vendor');
    XLSX.writeFile(wb, `CRM_Vendor_Export_${todayStr()}.xlsx`);
  }

  async function vendorTemplate() {
    const XLSX = await import('xlsx');
    const example = ['PT. Baja Sejahtera', 'Bapak Budi', '08123456789', 'sales@bajasejahtera.com', 'Plate, Round Bar', 'Jl. Industri No.1, Bekasi', 'Lead time 2 minggu'];
    const ws = XLSX.utils.aoa_to_sheet([VENDOR_HEADER, example]);
    ws['!cols'] = VENDOR_COLS;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Template Vendor');
    XLSX.writeFile(wb, 'CRM_Vendor_Template.xlsx');
    toast('Template vendor berhasil diunduh', 'success');
  }

  return (
    <div>
      <div className={`purch-tabs${standalone ? ' pagebar' : ''}`}>
        {opsLead && <button type="button" className={tab === 'beranda' ? 'active' : ''} onClick={() => setTab('beranda')}>{tr("Beranda")}</button>}
        <button type="button" className={tab === 'dashboard' ? 'active' : ''} onClick={() => setTab('dashboard')}>{tr("Dashboard")}</button>
        <button type="button" className={tab === 'masuk' ? 'active' : ''} onClick={() => setTab('masuk')}>{tr("Permintaan Masuk")}</button>
        {standalone && seePoIndent && (
          <button type="button" className={tab === 'indent' ? 'active' : ''} onClick={() => setTab('indent')}>{tr("PO Indent")}</button>
        )}
        {standalone && seePoIndent && (
          <button type="button" className={tab === 'qcd' ? 'active' : ''} onClick={() => setTab('qcd')}>{tr("Hasil QCD")}</button>
        )}
        {standalone && !isPic05 && canNow('masalah', 'v') && (
          <button type="button" className={tab === 'masalah' ? 'active' : ''} onClick={() => setTab('masalah')}>
            {tr("⚑ Masalah")}{issueCount > 0 && <span className="item-chat-bubble">{issueCount > 9 ? '9+' : issueCount}</span>}
          </button>
        )}
        <button type="button" className={tab === 'vendor' ? 'active' : ''} onClick={() => setTab('vendor')}>{tr("Database Vendor")}</button>
      </div>

      {isPic05 && (
        <div className="pic05-banner">
          <span className="pic05-tag">{tr("ESTIMATOR")}</span>
          <span>
            {tr("Anda melihat")} <b>{tr("semua RFQ dan FUP A unit Tira Andalan Steel, serta dokumen yang berisi material Line 05")}</b> {tr("(fabrikasi):")} {rfqs.length} {tr("RFQ ·")} {fupas.length} {tr("FUP A. Prospek, customer dan target penjualan tidak ditampilkan.")}
          </span>
        </div>
      )}

      {tab === 'dashboard' && (
        <>
          <div className="kpi-grid">
            <div className="kpi steel"><div className="label">{tr("Total RFQ")}</div><div className="value">{rfqs.length}</div></div>
            <div className="kpi amber"><div className="label">{tr("Total FUP A")}</div><div className="value">{fupas.length}</div></div>
            {WORKFLOW_STAGES.map((st) => (
              <div key={st} className={`kpi ${WORKFLOW_META[st].color}`}>
                <div className="label">{WORKFLOW_META[st].label.replace(/^\d+\.\s*/, '')}</div>
                <div className="value">{stageCounts[st] || 0}</div>
              </div>
            ))}
            <div className="kpi steel"><div className="label">{tr("Total Vendor")}</div><div className="value">{vendors.length}</div></div>
          </div>

          {lineKpis.length > 0 && (
            <div className="panel" style={{ marginBottom: 18 }}>
              <div className="panel-head">
                <h2>{tr("KPI per Line")}</h2>
                <span className="field-note" style={{ margin: 0 }}>{tr("Klik baris untuk membuka Permintaan Masuk line tersebut. Dokumen berisi beberapa line dihitung di tiap line.")}</span>
              </div>
              <div className="table-wrap" style={{ borderTop: 'none' }}>
                <table className="simple-table line-kpi-table">
                  <thead>
                    <tr>
                      <th>{tr("Line")}</th><th className="center">RFQ</th><th className="center">{tr("FUP A")}</th><th className="center">{tr("Material")}</th>
                      {WORKFLOW_STAGES.map((st) => (
                        <th key={st} className="center">{WORKFLOW_META[st].label.replace(/^\d+\.\s*/, '')}</th>
                      ))}
                      <th title={tr("Rata-rata waktu dari dokumen masuk Purchasing sampai jawaban dikirim ke Sales")}>{tr("Rata-rata dijawab")}</th>
                      <th style={{ width: 170 }}>{tr("Terjawab / Selesai")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lineKpis.map((k) => {
                      const total = k.rfq + k.fupa;
                      const aktif = total - (k.stages[6] || 0);
                      const beres = (k.stages[3] || 0) + (k.stages[4] || 0) + (k.stages[5] || 0);
                      const pct = aktif > 0 ? Math.round((beres / aktif) * 100) : 0;
                      return (
                        <tr
                          key={k.line}
                          className="clickable"
                          title={`Buka Permintaan Masuk ${k.line === NO_LINE ? 'tanpa line' : `Line ${k.line}`}`}
                          onClick={() => {
                            setLineFilter(k.line);
                            setTab('masuk');
                          }}
                        >
                          <td style={{ fontWeight: 700 }}>
                            <span className={`line-dot ${lineColor(k.line === NO_LINE ? '' : k.line)}`} />
                            {k.line === NO_LINE ? k.line : `Line ${k.line}`}
                          </td>
                          <td className="center mono">{k.rfq}</td>
                          <td className="center mono">{k.fupa}</td>
                          <td className="center mono">{k.items}</td>
                          {WORKFLOW_STAGES.map((st) => (
                            <td key={st} className="center mono" style={{ color: k.stages[st] ? undefined : 'var(--slate-300)' }}>{k.stages[st] || 0}</td>
                          ))}
                          <td className="mono" title={k.respN ? `Rata-rata dari ${k.respN} dokumen yang sudah dijawab` : tr("Belum ada dokumen yang dijawab")}>
                            {k.respN ? (
                              <>
                                {formatDuration(k.respHours / k.respN)}
                                <span style={{ color: 'var(--slate-500)', fontSize: 11 }}> · {k.respN} {tr("dok")}</span>
                              </>
                            ) : (
                              <span style={{ color: 'var(--slate-300)' }}>-</span>
                            )}
                          </td>
                          <td>
                            <div className="line-kpi-bar" title={`${beres} dari ${aktif} dokumen aktif sudah dijawab / selesai / no quote`}>
                              <span style={{ width: `${pct}%` }} />
                            </div>
                            <span className="mono" style={{ fontSize: 12 }}>{pct}% · {beres}/{aktif}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="panel">
            <div className="panel-head"><h2>{tr("Permintaan Terbaru")}</h2></div>
            <div className="panel-body">
          {docs.length === 0 ? (
            <div className="empty-state" style={{ padding: '28px 10px' }}>
              <h3>{tr("Belum ada data")}</h3>
              <p>{standalone ? tr("RFQ dan FUP A dari Sales akan otomatis muncul di sini.") : tr("Belum ada RFQ/FUP A pada cakupan Anda.")}</p>
            </div>
          ) : (
            <div className="table-wrap" style={{ borderTop: 'none' }}>
              <table className="simple-table">
                <thead>
                  <tr><th>{tr("Jenis")}</th><th>{tr("No.")}</th><th>{tr("Tanggal")}</th><th>{tr("Cabang")}</th><th>{tr("Customer")}</th><th>{tr("Material")}</th><th>{tr("Status")}</th></tr>
                </thead>
                <tbody>
                  {docs.slice(0, 8).map((d) => {
                    const meta = WORKFLOW_META[workflowStage(d)];
                    return (
                      <tr key={`recent-${d.jenis}-${d.id}`}>
                        <td><span className={`badge ${d.jenis === 'RFQ' ? 'steel' : 'amber'}`}>{d.jenis === 'RFQ' ? 'RFQ' : 'FUP A'}</span></td>
                        <td className="mono">{d.noDoc || '-'}</td>
                        <td>{formatDateID(d.tglDoc)}</td>
                        <td>{d.cabang || '-'}</td>
                        <td>{d.customer || '-'}</td>
                        <td>{d.materialSummary}</td>
                        <td><span className={`badge ${meta.color}`}>{meta.label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
            </div>
          </div>
          {readOnly && (
            <div className="import-summary">{tr("Tampilan ini hanya-baca; perubahan dilakukan oleh tim Purchasing.")}</div>
          )}
        </>
      )}

      {tab === 'masuk' && (
        <>
          <div className="toolbar-row">
            <select className="btn-sm" value={jenisFilter} onChange={(e) => setJenisFilter(e.target.value)}>
              <option value="">{tr("Semua Jenis")}</option>
              <option value="RFQ">RFQ</option>
              <option value="FUPA">{tr("FUP A")}</option>
            </select>
            <select className="btn-sm" value={lineFilter} onChange={(e) => setLineFilter(e.target.value)} title={tr("Saring per Line")}>
              <option value="">{tr("Semua Line")}</option>
              {lineKpis.map((k) => (
                <option key={k.line} value={k.line}>{k.line === NO_LINE ? k.line : `Line ${k.line}`}</option>
              ))}
            </select>
            <select className="btn-sm" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">{tr("Semua Status")}</option>
              {Object.entries(WORKFLOW_META).map(([k, meta]) => (
                <option key={k} value={k}>{meta.label}</option>
              ))}
            </select>
            <input type="search" className="search-grow" placeholder={tr("Cari No dokumen / customer / cabang...")} value={search} onChange={(e) => setSearch(e.target.value)} />
            <button type="button" className="btn btn-outline btn-sm" disabled={!filtered.length} onClick={() => void printList('print')} title={tr("Cetak daftar sesuai filter")}>🖨 {tr("Cetak")}</button>
            <button type="button" className="btn btn-outline btn-sm" disabled={!filtered.length} onClick={() => void printList('pdf')} title={tr("Unduh PDF daftar sesuai filter")}>⤓ PDF</button>
            <div className="view-toggle">
              <button type="button" className={masukView === 'table' ? 'active' : ''} onClick={() => setMasukView('table')}>{tr("Tabel")}</button>
              <button type="button" className={masukView === 'card' ? 'active' : ''} onClick={() => setMasukView('card')}>{tr("Kartu")}</button>
            </div>
          </div>
          {masukView === 'table' && (
            <div className="toolbar-row">
              <label style={{ fontSize: 12, color: 'var(--text-soft)', fontWeight: 600 }}>{tr("Kelompokkan:")}</label>
              <select className="btn-sm" value={groupBy} onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}>
                <option value="">{tr("Tidak dikelompokkan")}</option>
                <option value="line">{tr("Berdasar Line")}</option>
                <option value="status">{tr("Berdasar Status")}</option>
              </select>
              <label style={{ fontSize: 12, color: 'var(--text-soft)', fontWeight: 600, marginLeft: 10 }}>{tr("Urutkan:")}</label>
              <select className="btn-sm" value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} disabled={!!groupBy}>
                <option value="waktu">{tr("Waktu Terbaru")}</option>
                <option value="line">{tr("Line")}</option>
              </select>
            </div>
          )}
          <div className="import-summary">{tr("Menampilkan")} <b>{filtered.length}</b> {tr("dari")} <b>{docs.length}</b> {tr("permintaan")}</div>

          {filtered.length > 0 && masukView === 'card' ? (
            <div className="purch-card-grid">
              {filtered.map((d) => {
                const meta = WORKFLOW_META[workflowStage(d)];
                const head = d.items.slice(0, 2).map((m) => `${m.line || '-'} · ${m.material || '-'}`);
                return (
                  <div key={`card-${d.jenis}-${d.id}`} className="purch-card" onClick={() => openDetail(d)}>
                    <div className="purch-card-head">
                      <span className={`badge ${d.jenis === 'RFQ' ? 'steel' : 'amber'}`}>{d.jenis === 'RFQ' ? 'RFQ' : 'FUP A'}</span>
                      <span className={`badge ${meta.color}`}>{meta.label}</span>
                    </div>
                    <StatusPic d={d} />
                    <div className="purch-card-no mono">{d.noDoc || '-'}</div>
                    <div className="purch-card-meta">
                      <span>{formatDateID(d.tglDoc)} · {d.cabang || '-'}</span>
                      <span>{d.customer || '-'}</span>
                    </div>
                    <div className="purch-card-mat">
                      {head.map((h, i) => <div key={i}>{h}</div>)}
                      {d.items.length > 2 && <div className="text-muted">+{d.items.length - 2} {tr("material lainnya")}</div>}
                    </div>
                    <div className="purch-card-foot">
                      <span className="text-muted">{chatCounts[`${d.jenis}:${d.id}`] ? `${chatCounts[`${d.jenis}:${d.id}`]} pesan baru` : tr("Tidak ada pesan baru")}</span>
                      <button type="button" className="btn btn-outline btn-sm" onClick={(e) => { e.stopPropagation(); openDetail(d); }}>{tr("Detail")}</button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-state" style={{ padding: '34px 10px' }}>
              <h3>{tr("Belum ada data")}</h3>
              <p>{tr("Tidak ada RFQ/FUP A yang cocok dengan filter saat ini.")}</p>
            </div>
          ) : (
            <div className="table-wrap" style={{ borderTop: 'none' }}>
              <table className="simple-table">
                <thead>
                  <tr>
                    <th>{tr("Jenis")}</th><th>{tr("No.")}</th><th>{tr("Tanggal")}</th><th>{tr("Line")}</th><th>{tr("Cabang")}</th><th>{tr("Customer")}</th><th>{tr("Material")}</th><th>{tr("Diskusi")}</th><th>{tr("Diminta Oleh")}</th><th>{tr("Item")}</th><th>{tr("Status")}</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {groupedSections
                    ? groupedSections.map(([sectionLabel, rows]) => (
                        <Fragment key={sectionLabel}>
                          <tr className="group-header-row">
                            <td colSpan={12}>
                              {groupBy === 'line' && sectionLabel !== '(Tanpa Line)' && (
                                <span className={`line-dot ${lineColor(sectionLabel.split(', ')[0])}`} />
                              )}
                              {sectionLabel}{' '}
                              <span style={{ fontWeight: 400, textTransform: 'none', color: 'var(--text-soft)' }}>({rows.length})</span>
                            </td>
                          </tr>
                          {rows.map((d) => (
                            <PurchasingRow key={`${d.jenis}-${d.id}`} d={d} chatCount={chatCounts[`${d.jenis}:${d.id}`] || 0} onDetail={openDetail} onCancel={canCancel ? askCancel : null} />
                          ))}
                        </Fragment>
                      ))
                    : sortedFlat.map((d) => <PurchasingRow key={`${d.jenis}-${d.id}`} d={d} chatCount={chatCounts[`${d.jenis}:${d.id}`] || 0} onDetail={openDetail} onCancel={canCancel ? askCancel : null} />)}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {tab === 'beranda' && opsLead && (
        <LeadDesk
          onOpenRfq={(id) => {
            const d = docs.find((x) => x.jenis === 'RFQ' && x.id === id);
            if (d) openDetail(d);
          }}
          onGoTab={(t) => setTab(t)}
        />
      )}
      {tab === 'masalah' && standalone && <IssueBoard variant="purchasing" />}
      {tab === 'qcd' && standalone && seePoIndent && <RfqQcdTab />}
      {tab === 'indent' && standalone && seePoIndent && <PoIndentTab readOnly={readOnly || !canEditPoIndent(useDataStore.getState().currentUser?.role)} />}

      {tab === 'vendor' && (
        <VendorDirectory
          readOnly={readOnly}
          canDelete={purchD}
          onImport={() => {
            useUiStore.setState({ importTarget: 'vendor' });
            openModal('import');
          }}
          onExport={canNow('purch', 'x') ? exportVendors : undefined}
          onTemplate={canNow('purch', 'x') ? vendorTemplate : undefined}
        />
      )}

      {detail && <PurchDetail doc={detail} readOnly={readOnly} onClose={() => setDetail(null)} />}
    </div>
  );
}

/** Purchasing's working view of one RFQ / FUP A: status, notes and answer. */
function PurchDetail({
  doc,
  readOnly,
  onClose,
}: {
  doc: PurchDoc;
  readOnly: boolean;
  onClose: () => void;
}) {
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const [report, setReport] = useState(false);
  const me = useDataStore((s) => s.currentUser);
  const canReportIssue = !!me && (isPurchasingRoleClient(me.role) || me.role === 'admin');
  const src = useDataStore((s) => (doc.jenis === 'RFQ' ? s.rfqs.find((r) => r.id === doc.id) : s.fupas.find((f) => f.id === doc.id)));
  const [printing, setPrinting] = useState(false);
  const [maxDoc, toggleMaxDoc] = useModalMax('Purchasing — detail dokumen');
  async function printDoc(mode: 'print' | 'pdf') {
    if (!src) return;
    setPrinting(true);
    try {
      const isRfq = doc.jenis === 'RFQ';
      const f = src as Fupa;
      // FUP A dicetak dengan tata letak yang sama: kolom FUP A dipetakan ke bentuk RFQ.
      // FUP A: harga jual, HPP & vendor diambil dari RFQ rujukannya (atau RFQ prospek yang sama).
      const allRfqs = useDataStore.getState().rfqs.filter((r) => !r.cancelledAt);
      let refs: Rfq[] = [];
      if (!isRfq) {
        refs = f.sourceRfqId ? allRfqs.filter((r) => r.id === f.sourceRfqId) : [];
        if (!refs.length && f.sourceNoRfq) refs = allRfqs.filter((r) => r.noRfq === f.sourceNoRfq);
        if (!refs.length && f.prospectId) refs = allRfqs.filter((r) => r.prospectId === f.prospectId);
      }
      const { attachRfqRef } = await import('@/lib/purchase-attachment');
      const base = (isRfq ? src : { ...f, noRfq: f.noFupa, tglRfq: f.tglFupa, jawabanRfqAt: f.jawabanFupaAt, jawabanRfqDikirim: f.jawabanFupaDikirim }) as Rfq & { hppHidden?: boolean };
      const rfq = (isRfq ? base : { ...base, items: attachRfqRef(base.items || [], refs), hppHidden: base.hppHidden || refs.some((r) => (r as Rfq & { hppHidden?: boolean }).hppHidden) }) as Rfq & { hppHidden?: boolean };
      const refRfqs = refs.map((r) => {
        const its = (r.items || []) as RfqItem[];
        return { no: r.noRfq || '-', tgl: r.tglRfq || null, status: r.status, answeredBy: r.jawabanByName || '', answeredAt: r.jawabanRfqAt || null, priced: its.filter((x) => num(x.hargaPurchasing) > 0 || x.noQuote).length, total: its.length };
      });
      const showVendor = canSeeVendors(me?.role);
      const vendorRequests = showVendor ? (await api.get<{ requests: VendorRequest[] }>(`/api/vendor-requests?${isRfq ? 'rfqId' : 'fupaId'}=${src.id}`).catch(() => ({ requests: [] }))).requests : [];
      const { rfqPdf, pdfDownload, pdfPrint } = await import('@/lib/purch-pdf');
      const pdf = await rfqPdf({ rfq, vendorRequests, printedBy: me?.name || '-', showHpp: canSeeHpp(me?.role) && !rfq.hppHidden, showVendor, jenis: doc.jenis, refRfqs });
      if (mode === 'pdf') pdfDownload(pdf, `${isRfq ? 'RFQ' : 'FUP_A'}_${rfq.noRfq || src.id}.pdf`);
      else pdfPrint(pdf);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal membuat PDF', 'error');
    } finally {
      setPrinting(false);
    }
  }

  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, background: 'rgba(17,22,28,.45)', display: 'grid', placeItems: 'center', zIndex: 60, padding: maxDoc ? 8 : 16 }}>
      <div className={`modal-card${maxDoc ? ' max' : ''}`} style={{ background: 'var(--surface)', borderRadius: maxDoc ? 6 : 8, width: maxDoc ? '100%' : 'min(1180px, 100%)', height: maxDoc ? '100%' : undefined, maxHeight: maxDoc ? 'none' : '90vh', overflow: 'auto', padding: 18, boxSizing: 'border-box' }}>
        <div className="panel-head" style={{ paddingLeft: 0, paddingRight: 0 }}>
          <h2 style={{ margin: 0 }}>
            {doc.jenis === 'RFQ' ? 'RFQ' : 'FUP A'} {doc.noDoc || tr("(tanpa nomor)")}
          </h2>
          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
            {src && (
              <>
                <button type="button" className="btn btn-outline btn-sm" disabled={printing} onClick={() => void printDoc('print')} title={tr("Cetak dokumen ini")}>🖨 {tr("Cetak")}</button>
                <button type="button" className="btn btn-outline btn-sm" disabled={printing} onClick={() => void printDoc('pdf')} title={tr("Unduh PDF dokumen ini")}>⤓ PDF</button>
              </>
            )}
            {canReportIssue && (
              <button type="button" className="btn btn-outline btn-sm btn-flag" onClick={() => setReport(true)}>⚑ {tr("Laporkan masalah")}</button>
            )}
            <MaxToggle on={maxDoc} onToggle={toggleMaxDoc} />
            <button type="button" className="close-x" onClick={onClose} aria-label={tr("Tutup")}>×</button>
          </span>
        </div>
        {report && (
          <PurchIssueModal
            target={{
              rfqId: doc.jenis === 'RFQ' ? doc.id : undefined,
              fupaId: doc.jenis === 'FUPA' ? doc.id : undefined,
              noDoc: doc.noDoc || (doc.jenis === 'RFQ' ? 'RFQ' : 'FUP A'),
              cabang: doc.cabang,
              customer: doc.customer,
              sales: doc.requestedBy,
              hasProspect: !!src?.prospectId,
              items: doc.items.map((it) => [it.grade, it.material].filter(Boolean).join(' ') + ([it.thick, it.width, it.length].some(Boolean) ? ` ${[it.dia && `Ø${it.dia}`, it.thick, it.width, it.length].filter(Boolean).join('×')}` : '')),
            }}
            onClose={() => setReport(false)}
          />
        )}
        <div className="form-grid" style={{ marginBottom: 16 }}>
          <div><label>{tr("No.")} {doc.jenis === 'RFQ' ? 'RFQ' : 'FUP A'}</label><div className="mono">{doc.noDoc || '-'}</div></div>
          <div><label>{tr("Tanggal")}</label><div>{formatDateID(doc.tglDoc)}</div></div>
          <div><label>{tr("Cabang")}</label><div>{doc.cabang || '-'}</div></div>
          <div><label>{tr("Customer")}</label><div>{doc.customer || '-'}</div></div>
          <div><label>{tr("Diminta oleh (Sales)")}</label><div>{doc.requestedBy || '-'}</div></div>
          <div>
            <label>{tr("Dikirim ke Purchasing")}</label>
            <div>
              {doc.sentToPurchasingAt
                ? <span className="badge green">{formatDateID(doc.sentToPurchasingAt)}</span>
                : <span className="badge slate">{tr("Belum dikirim")}</span>}
            </div>
          </div>
          {doc.jenis === 'FUPA' && (
            <div><label>{tr("No. RFQ Rujukan")}</label><div className="mono">{doc.sourceNoRfq || '-'}</div></div>
          )}
          {/* The old manual purchStatus dropdown lived here. It was removed once the
              automatic stage badge landed: two status systems side by side, both
              with a "Baru" and a "Selesai" meaning different things, read as a bug.
              purchStatus is still written server-side as internal bookkeeping. */}
          <div style={{ gridColumn: '1 / -1' }}>
            <label>{tr("Status Purchasing")}</label>
            <div>
              <span className={`badge ${WORKFLOW_META[workflowStage(doc)].color}`}>{WORKFLOW_META[workflowStage(doc)].label}</span>
            </div>
            {doc.openedByPurchasingAt && (
              <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
                {tr("Dibuka Purchasing")} {formatDateTimeID(doc.openedByPurchasingAt)}{doc.openedByName ? ` · ${doc.openedByName}` : ''}
              </div>
            )}
            {doc.jawabanByName && (workflowStage(doc) === 3 || workflowStage(doc) === 4) && (
              <div className="text-muted" style={{ fontSize: 11, marginTop: 2 }}>
                {tr("Dijawab Purchasing")}{doc.answeredAt ? ` ${formatDateTimeID(doc.answeredAt)}` : ''} · {doc.jawabanByName}
              </div>
            )}
          </div>
        </div>

        <PurchNotes doc={doc} readOnly={readOnly} />

        {canSeeVendors(useDataStore.getState().currentUser?.role) && (
          <VendorRequestPanel jenis={doc.jenis} docId={doc.id} noDoc={doc.noDoc || (doc.jenis === 'RFQ' ? 'RFQ' : 'FUP A')} cabang={doc.cabang} items={doc.items} readOnly={readOnly} />
        )}

        {doc.jenis === 'FUPA' && (
          <>
        <div style={{ fontWeight: 600, fontSize: 12.5, margin: '16px 0 8px' }}>{tr("Detail Material Diminta")}</div>
        <div style={{ overflowX: 'auto' }}>
          <table className="simple-table">
            <thead>
              <tr>
                <th>{tr("Line")}</th><th>{tr("Grade")}</th><th>{tr("Material")}</th><th>{tr("Dimensi")}</th><th>PCS</th>
                <th>{tr("Berat (KGS)")}</th><th>{tr("Lokal/Import")}</th><th>{tr("Est. Kebutuhan")}</th>
              </tr>
            </thead>
            <tbody>
              {doc.items.length === 0 ? (
                <tr><td colSpan={8} className="text-muted">{tr("Tidak ada rincian material.")}</td></tr>
              ) : (
                doc.items.map((mi, idx) => {
                  const dims = [mi.dia && `D${mi.dia}`, mi.thick && `T${mi.thick}`, mi.width && `W${mi.width}`, mi.length && `L${mi.length}`]
                    .filter(Boolean)
                    .join(' x ');
                  return (
                    <tr key={idx}>
                      <td>{mi.line || '-'}</td>
                      <td>{mi.grade || '-'}</td>
                      <td>{mi.material || '-'}</td>
                      <td>{dims || '-'}</td>
                      <td className="center">{mi.pcs || 0}</td>
                      <td className="center">{mi.berat || 0}</td>
                      <td>{mi.lokal || '-'}</td>
                      <td>{mi.estimasi ? formatDateID(String(mi.estimasi)) : '-'}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
          </>
        )}

        {doc.jenis === 'RFQ' && <RfqAnswerPanel rfqId={doc.id} readOnly={readOnly} />}

        <div style={{ fontWeight: 600, fontSize: 12.5, margin: '18px 0 8px' }}>{tr("Lampiran dari Sales")}</div>
        {/* readOnly: Purchasing membaca lampiran yang dikirim Sales, tidak
            mengunggah dari sini — unggahan tetap lewat form RFQ/FUP A. */}
        <AttachmentList
          rfqId={doc.jenis === 'RFQ' ? doc.id : undefined}
          fupaId={doc.jenis === 'FUPA' ? doc.id : undefined}
          withProspect
          readOnly
        />

        <div style={{ fontWeight: 600, fontSize: 12.5, margin: '18px 0 8px' }}>{tr("Diskusi")}</div>
        {/* Sisi Purchasing dari thread yang sama dengan yang dilihat Sales di
            form RFQ/FUP A. Tanpa ini Purchasing hanya melihat badge jumlah
            pesan di daftar tanpa bisa membaca atau membalasnya. */}
        <ItemChat entity={doc.jenis === 'RFQ' ? 'rfq' : 'fupa'} entityId={doc.id} />


        {/* The "Penawaran Vendor" block used to sit here — per-vendor quotation
            cards, harga/lead-time inputs, set-winner and delete. Removed on
            request. The `quotations` table and its API are deliberately kept so
            existing history survives and the block can be restored by putting
            the UI back. */}

      </div>
    </div>
  );
}


/**
 * Purchasing's answer back to Sales: harga + keterangan per material line,
 * then
 * "Kirim Jawaban". Ported from the single-file app's RFQ answer table.
 */
/**
 * Unsaved text in the Catatan internal / Jawaban ke Sales boxes, per document.
 * "Simpan Jawaban" and "Kirim Jawaban ke Sales" send it along, so Purchasing
 * does not have to press "Simpan Catatan" first.
 */
const purchNoteDrafts = new Map<string, { notes: string; jawaban: string }>();

function RfqAnswerPanel({ rfqId, readOnly }: { rfqId: string; readOnly: boolean }) {
  const tr = useT();
  const rfqs = useDataStore((s) => s.rfqs);
  const vendors = useDataStore((s) => s.vendors);
  const upsertRfq = useDataStore((s) => s.upsertRfq);
  const currentUser = useDataStore((s) => s.currentUser);
  const toast = useDataStore((s) => s.toast);

  const rfq = rfqs.find((r) => r.id === rfqId);
  const [items, setItems] = useState<HppItem[]>((rfq?.items as HppItem[]) ?? []);
  const [busy, setBusy] = useState(false);
  const [kurs, setKurs] = useState<{ usd: number | null; eur: number | null; source?: string } | null>(null);
  const [bulkMargin, setBulkMargin] = useState('');
  const seeHpp = canSeeHpp(currentUser?.role);

  useEffect(() => {
    setItems((rfq?.items as HppItem[]) ?? []);
  }, [rfq?.id, rfq?.items]);
  useEffect(() => {
    if (!seeHpp) return;
    api.get<{ kurs: { usd: number | null; eur: number | null; source?: string } | null }>('/api/kurs').then((r) => setKurs(r.kurs)).catch(() => {});
  }, [seeHpp]);

  if (!rfq) return null;
  // Mirrors auth.ts#canEditRfqAnswer, which the PATCH route enforces. Deliberately
  // NOT gated on `readOnly`: gm reaches this panel through the monitor modal, which
  // is read-only for vendors/quotations/status, yet gm may still fill in the answer.
  const canAnswer = canNow('rfq', 'e') && !!currentUser && ['purchasing', 'purchasing05', 'admin', 'gm', 'gmops', 'vp'].includes(currentUser.role);
  void readOnly;

  const patokanPct = useDataStore.getState().opsRules.stockMarginPct;
  const defKurs = (cur: string) => (cur === 'USD' ? kurs?.usd || undefined : cur === 'EUR' ? kurs?.eur || undefined : undefined);
  function setItem(idx: number, patch: Partial<HppItem>) {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const n = { ...it, ...patch };
        // Ganti mata uang HPP → kurs acuan otomatis (bisa diketik ulang).
        if (patch.hppCur !== undefined) n.kurs = patch.hppCur === 'IDR' ? 1 : defKurs(patch.hppCur) ?? n.kurs;
        if (patch.vendorId !== undefined) n.vendorNama = vendors.find((v) => v.id === patch.vendorId)?.nama || undefined;
        if (hasHpp(n)) {
          // Margin belum diisi: isian awal = margin harga patokan (default 35% → HPP ÷ 0,65).
          if (n.margin == null || Number.isNaN(Number(n.margin))) n.margin = patokanPct;
          n.hargaPurchasing = sellPrice(n) || n.hargaPurchasing;
          n.currency = 'IDR';
        }
        return n;
      }),
    );
  }
  function applyMarginAll() {
    const m = Number(bulkMargin);
    if (!Number.isFinite(m)) return;
    setItems((prev) => prev.map((it) => (hasHpp(it) && !it.noQuote ? { ...it, margin: m, hargaPurchasing: sellPrice({ ...it, margin: m }), currency: 'IDR' } : it)));
  }

  async function save(action: 'answer' | 'send-jawaban') {
    const missingKurs = items.find((it) => hasHpp(it) && (it.hppCur || 'IDR') !== 'IDR' && !(Number(it.kurs) > 0));
    if (missingKurs) return toast(`Isi kurs untuk "${missingKurs.material || 'item'}" (${missingKurs.hppCur})`, 'error');
    setBusy(true);
    try {
      const draft = purchNoteDrafts.get(rfqId);
      const res = await api.patch<{ rfq: Rfq }>(`/api/rfqs/${rfqId}`, { action, items, ...(draft ? { purchNotes: draft.notes, purchJawaban: draft.jawaban } : {}) });
      purchNoteDrafts.delete(rfqId);
      upsertRfq(res.rfq);
      toast(action === 'send-jawaban' ? tr('Jawaban RFQ dan catatan dikirim ke Sales (harga jual)') : tr('Jawaban dan catatan Purchasing disimpan'), 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan jawaban', 'error');
    } finally {
      setBusy(false);
    }
  }

  const priced = items.filter((it) => hasHpp(it) && !it.noQuote);
  const sumHpp = priced.reduce((s, it) => s + hppIdr(it), 0);
  const sumSell = priced.reduce((s, it) => s + num(it.hargaPurchasing), 0);
  const edit = canAnswer;

  return (
    <div style={{ marginTop: 16 }}>
      <h4 style={{ marginBottom: 6 }}>{tr("Jawaban Purchasing")}</h4>
      <div className="import-summary" style={{ marginTop: 0 }}>
        {tr("Jawaban RFQ ke Sales:")}{' '}
        {rfq.jawabanRfqDikirim ? (
          <span className="badge green">{tr("Terkirim")} {formatDateID((rfq.jawabanRfqAt || '').slice(0, 10))}</span>
        ) : (
          <span className="badge slate">{tr("Belum Dikirim")}</span>
        )}
        {seeHpp && <span className="muted"> · {tr("Sales, Admin Sales & BM hanya menerima harga jual Rupiah. HPP, kurs, margin & vendor hanya terlihat RM, GM, Admin & Purchasing.")}</span>}
      </div>
      {seeHpp && edit && items.length > 0 && (
        <div className="hpp-bar">
          <span>
            {tr("Kurs acuan:")} <b className="mono">USD {kurs?.usd ? Math.round(kurs.usd).toLocaleString('id-ID') : '–'}</b> · <b className="mono">EUR {kurs?.eur ? Math.round(kurs.eur).toLocaleString('id-ID') : '–'}</b>
            {kurs?.source ? <span className="muted"> ({kurs.source})</span> : <span className="muted"> {tr("(isi manual bila kosong)")}</span>}
          </span>
          <span className="hpp-bulk">
            {tr("Margin semua item")}
            <input type="number" step="any" value={bulkMargin} onChange={(e) => setBulkMargin(e.target.value)} placeholder="%" style={{ width: 70 }} />
            <button type="button" className="btn btn-outline btn-sm" onClick={applyMarginAll} disabled={bulkMargin === ''}>{tr("Samakan")}</button>
          </span>
        </div>
      )}
      <div style={{ overflowX: 'auto' }}>
      <table className="simple-table hpp-table" style={{ marginTop: 8 }}>
        <thead>
          <tr>
            <th>{tr("Material")}</th>
            {seeHpp && <><th>{tr("Vendor")}</th><th>{tr("HPP / satuan")}</th><th>{tr("Mata uang")}</th><th>{tr("Kurs")}</th><th>{tr("Margin %")}</th></>}
            <th>{seeHpp ? tr("Harga jual (Rp)") : tr("Harga")}</th>{!seeHpp && <th>{tr("Currency")}</th>}<th>UOM</th><th>{tr("Delivery Time")}</th><th>{tr("Origin")}</th><th>{tr("Note")}</th><th>{tr("No Quote")}</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr><td colSpan={13} className="text-muted">{tr("Tidak ada rincian material.")}</td></tr>
          ) : (
            items.map((it, idx) => {
              const dims = [it.dia && `D${it.dia}`, it.thick && `T${it.thick}`, it.width && `W${it.width}`, it.length && `L${it.length}`]
                .filter(Boolean)
                .join(' x ');
              const hp = hasHpp(it);
              const nq = !!it.noQuote;
              const m = actualMargin(it);
              return (
              <tr key={idx} className={nq ? 'hpp-nq' : ''}>
                <td className="hpp-mat">
                  <b>{[it.grade, it.material].filter(Boolean).join(' · ') || '-'}</b>
                  <div className="muted">{[it.line && `Line ${it.line}`, dims, `${it.pcs || 0} pcs`, it.berat ? `${it.berat} kg` : '', it.lokal, it.estimasi ? `butuh ${formatDateID(String(it.estimasi))}` : ''].filter(Boolean).join(' · ')}</div>
                </td>
                {seeHpp && (
                  <>
                    <td>
                      {edit ? (
                        <select value={it.vendorId || ''} disabled={nq} onChange={(e) => setItem(idx, { vendorId: e.target.value || undefined })} style={{ width: 150 }}>
                          <option value="">{tr("— vendor —")}</option>
                          {(() => {
                            const sug = suggestVendors([it], vendors).slice(0, 4);
                            const ids = new Set(sug.map((x) => x.vendor.id));
                            return (
                              <>
                                {sug.length > 0 && (
                                  <optgroup label={tr("Disarankan")}>
                                    {sug.map((x) => <option key={x.vendor.id} value={x.vendor.id}>{x.vendor.nama} — {x.why[0]}</option>)}
                                  </optgroup>
                                )}
                                <optgroup label={tr("Semua vendor")}>
                                  {vendors.filter((v) => !ids.has(v.id) && (avlOf(v) !== 'diblokir' || v.id === it.vendorId)).map((v) => <option key={v.id} value={v.id}>{v.nama}</option>)}
                                </optgroup>
                              </>
                            );
                          })()}
                        </select>
                      ) : (
                        it.vendorNama || '-'
                      )}
                    </td>
                    <td>
                      {edit ? (
                        <input type="number" min="0" step="any" className="mono" value={it.hpp ?? ''} placeholder="0" disabled={nq} onChange={(e) => setItem(idx, { hpp: e.target.value === '' ? undefined : num(e.target.value) })} style={{ width: 105 }} />
                      ) : (
                        <span className="mono">{hp ? Number(it.hpp).toLocaleString('id-ID') : '-'}</span>
                      )}
                    </td>
                    <td>
                      {edit ? (
                        <select value={it.hppCur || 'IDR'} disabled={nq} style={{ width: 74 }} onChange={(e) => setItem(idx, { hppCur: e.target.value })}>
                          {CURRENCY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      ) : (
                        it.hppCur || '-'
                      )}
                    </td>
                    <td>
                      {(it.hppCur || 'IDR') === 'IDR' ? (
                        <span className="muted">1</span>
                      ) : edit ? (
                        <input type="number" min="0" step="any" className="mono" value={it.kurs ?? ''} placeholder={tr("Rp")} disabled={nq} onChange={(e) => setItem(idx, { kurs: e.target.value === '' ? undefined : num(e.target.value) })} style={{ width: 90 }} />
                      ) : (
                        <span className="mono">{it.kurs ? Number(it.kurs).toLocaleString('id-ID') : '-'}</span>
                      )}
                    </td>
                    <td>
                      {edit ? (
                        <input type="number" step="any" className="mono" value={it.margin ?? ''} placeholder="%" disabled={nq || !hp} onChange={(e) => setItem(idx, { margin: e.target.value === '' ? undefined : num(e.target.value) })} style={{ width: 64 }} />
                      ) : (
                        <span className="mono">{m == null ? '-' : `${m.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`}</span>
                      )}
                    </td>
                  </>
                )}
                <td>
                  {edit && !hp ? (
                    <span style={{ display: 'inline-flex', gap: 4 }}>
                      <input type="number" min="0" className="mono" value={it.hargaPurchasing ?? ''} placeholder="0" disabled={nq} onChange={(e) => setItem(idx, { hargaPurchasing: num(e.target.value) })} style={{ width: 110 }} />
                      {seeHpp && (
                        <select value={it.currency ?? 'IDR'} disabled={nq} style={{ width: 70 }} onChange={(e) => setItem(idx, { currency: e.target.value })}>
                          {CURRENCY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      )}
                    </span>
                  ) : (
                    <span className={`mono ${hp ? 'hpp-sell' : ''}`} title={hp ? tr("HPP × kurs ÷ (1 − margin%)") : undefined}>
                      {(hp ? sellPrice(it) || it.hargaPurchasing : it.hargaPurchasing) ? `${hp || (it.currency || 'IDR') === 'IDR' ? 'Rp ' : `${it.currency} `}${Math.round((hp ? sellPrice(it) || it.hargaPurchasing : it.hargaPurchasing) || 0).toLocaleString('id-ID')}` : '-'}
                    </span>
                  )}
                </td>
                {!seeHpp && <td>{it.currency || '-'}</td>}
                <td>
                  {edit ? (
                    <select value={it.uom ?? 'KG'} disabled={nq} style={{ width: 84 }} onChange={(e) => setItem(idx, { uom: e.target.value })}>
                      {UOM_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                  ) : (
                    it.uom || '-'
                  )}
                </td>
                <td>
                  {edit ? (
                    <input type="text" value={it.deliveryTime ?? ''} placeholder={tr("cth. 10 hari")} disabled={nq} style={{ width: 100 }} onChange={(e) => setItem(idx, { deliveryTime: e.target.value })} />
                  ) : (
                    it.deliveryTime || '-'
                  )}
                </td>
                <td>
                  {edit ? (
                    <input type="text" value={it.coo ?? ''} placeholder={tr("cth. China")} disabled={nq} style={{ width: 90 }} onChange={(e) => setItem(idx, { coo: e.target.value })} />
                  ) : (
                    it.coo || '-'
                  )}
                </td>
                <td>
                  {edit ? (
                    <input type="text" value={it.note ?? ''} placeholder={tr("cth. stok ready")} style={{ width: 150 }} onChange={(e) => setItem(idx, { note: e.target.value })} />
                  ) : (
                    it.note || '-'
                  )}
                </td>
                <td className="center">
                  {edit ? (
                    <input type="checkbox" checked={nq} onChange={(e) => setItem(idx, { noQuote: e.target.checked })} />
                  ) : nq ? (
                    <span className="badge rust">{tr("No Quote")}</span>
                  ) : (
                    '-'
                  )}
                </td>
              </tr>
              );
            })
          )}
        </tbody>
        {seeHpp && priced.length > 0 && (
          <tfoot>
            <tr>
              <td colSpan={13} className="hpp-foot">
                {tr("Item ber-HPP:")} <b>{priced.length}</b> · {tr("HPP (Rp/satuan, dijumlah)")} <b className="mono">{Math.round(sumHpp).toLocaleString('id-ID')}</b> · {tr("Harga jual")} <b className="mono">{Math.round(sumSell).toLocaleString('id-ID')}</b> · {tr("Margin rata-rata")}{' '}
                <b className="mono">{sumHpp > 0 ? `${(((sumSell - sumHpp) / sumHpp) * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%` : '-'}</b>
              </td>
            </tr>
          </tfoot>
        )}
      </table>
      </div>
      {canAnswer && items.length > 0 && (
        <div className="toolbar-row" style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-outline" disabled={busy} onClick={() => save('answer')}>
            {tr("Simpan Jawaban")}
          </button>
          <button type="button" className="btn btn-primary purch-send-btn" disabled={busy} onClick={() => save('send-jawaban')}>
            {busy ? tr('Mengirim…') : tr("Kirim Jawaban ke Sales")}
          </button>
          {seeHpp && <span className="muted">{tr("Yang dikirim ke Sales: harga jual Rupiah saja.")}</span>}
        </div>
      )}
    </div>
  );
}


/**
 * The two free-text purchasing fields. `purchNotes` stays internal to
 * Purchasing; `purchJawaban` is the written reply the requesting Sales user
 * sees on their own document.
 */
function PurchNotes({ doc, readOnly }: { doc: PurchDoc; readOnly: boolean }) {
  const tr = useT();
  const rfqs = useDataStore((s) => s.rfqs);
  const fupas = useDataStore((s) => s.fupas);
  const upsertRfq = useDataStore((s) => s.upsertRfq);
  const upsertFupa = useDataStore((s) => s.upsertFupa);
  const toast = useDataStore((s) => s.toast);

  const record = doc.jenis === 'RFQ' ? rfqs.find((r) => r.id === doc.id) : fupas.find((f) => f.id === doc.id);
  const [notes, setNotes] = useState(record?.purchNotes ?? '');
  const [jawaban, setJawaban] = useState(record?.purchJawaban ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setNotes(record?.purchNotes ?? '');
    setJawaban(record?.purchJawaban ?? '');
    purchNoteDrafts.delete(doc.id);
  }, [doc.id, record?.id, record?.purchNotes, record?.purchJawaban]);
  const edit = (n: string, j: string) => {
    setNotes(n);
    setJawaban(j);
    purchNoteDrafts.set(doc.id, { notes: n, jawaban: j });
  };
  // RFQ with material rows: the answer panel's buttons save these texts too.
  const savedWithAnswer = doc.jenis === 'RFQ' && ((record as Rfq | undefined)?.items?.length ?? 0) > 0;

  async function save() {
    setBusy(true);
    try {
      if (doc.jenis === 'RFQ') {
        const res = await api.patch<{ rfq: Rfq }>(`/api/rfqs/${doc.id}`, { action: 'answer', purchNotes: notes, purchJawaban: jawaban });
        upsertRfq(res.rfq);
      } else {
        const res = await api.patch<{ fupa: Fupa }>(`/api/fupas/${doc.id}`, { purchNotes: notes, purchJawaban: jawaban });
        upsertFupa(res.fupa);
      }
      purchNoteDrafts.delete(doc.id);
      toast('Catatan Purchasing disimpan', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan catatan', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="form-grid">
      <div style={{ gridColumn: '1 / -1' }}>
        <label>{tr("Catatan Internal Purchasing")}</label>
        <textarea
          value={notes}
          readOnly={readOnly}
          placeholder={tr("Catatan proses pembelian...")}
          onChange={(e) => edit(e.target.value, jawaban)}
        />
      </div>
      <div style={{ gridColumn: '1 / -1' }}>
        <label>{tr("Jawaban Purchasing ke Sales")}</label>
        <textarea
          value={jawaban}
          readOnly={readOnly}
          placeholder={tr("cth. Sudah PO ke vendor X, estimasi barang datang 10 hari...")}
          onChange={(e) => edit(notes, e.target.value)}
        />
        {/* RFQ tracks its answer through the Harga/Keterangan panel below; FUP A has no
            such columns, so the written reply is what marks it answered. */}
        {doc.jenis === 'FUPA' && (
          <div style={{ marginTop: 6 }}>
            {tr("Jawaban ke Sales:")}{' '}
            {(record as Fupa | undefined)?.jawabanFupaDikirim
              ? <span className="badge green">{tr("Terkirim")} {formatDateID((record as Fupa).jawabanFupaAt)}</span>
              : <span className="badge slate">{tr("Belum Dijawab")}</span>}
          </div>
        )}
        <div className="text-muted" style={{ fontSize: 11, marginTop: 4 }}>
          {tr("Kolom ini terlihat oleh Sales yang mengajukan permintaan, berbeda dari catatan internal di atas.")}
        </div>
      </div>
      {!readOnly && !savedWithAnswer && (
        <div style={{ gridColumn: '1 / -1' }}>
          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={save}>
            {tr("Simpan Catatan")}
          </button>
        </div>
      )}
      {!readOnly && savedWithAnswer && (
        <div className="text-muted" style={{ gridColumn: '1 / -1', fontSize: 11.5 }}>
          {tr("Kedua catatan ini ikut tersimpan saat menekan Simpan Jawaban atau Kirim Jawaban ke Sales di bawah.")}
        </div>
      )}
    </div>
  );
}
