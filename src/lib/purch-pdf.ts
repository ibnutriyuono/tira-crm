/**
 * PDF modul Purchasing (dibuat di browser dengan jsPDF, A4 portrait):
 *  - rfqPdf: satu dokumen RFQ — identitas, alur & waktu respons (siapa yang
 *    membuka / menjawab), ringkasan, rincian material + jawaban Purchasing,
 *    catatan, dan permintaan harga ke vendor (hanya role yang boleh melihat
 *    vendor). HPP / margin hanya bila `showHpp` (data untuk role lain memang
 *    sudah dibuang server).
 *  - worklistPdf: laporan Permintaan Masuk sesuai filter — KPI per status,
 *    rekap per Line dan daftar dokumen.
 *  - fupbPdf: formulir satu FUP B (usulan pembelian cabang) + stok gudang +
 *    kolom tanda tangan.
 *  - fupbRekapPdf: laporan rekap FUP B sesuai filter — kebutuhan vs stok,
 *    per cabang, per grade dan daftar usulan.
 * Semua dokumen A4 portrait, gaya hemat tinta (kepala putih, tulisan hitam).
 * Cetak = PDF yang sama dibuka di iframe lalu print, jadi hasil cetak dan
 * unduhan selalu identik.
 */
import type { jsPDF as JsPDF } from 'jspdf';
import { actualMargin, hasHpp, hppIdr } from './rfq-price';
import { WORKFLOW_META, rfqAsWorkflowDoc, workflowStage, type WorkflowStage } from './purchasing-workflow';
import { VR_CHANNEL_LABEL, VR_STATUS_META, type VendorRequest } from './vendor-request';
import type { Rfq, RfqItem } from './types';
import type { PrDoc } from './purchase-attachment';
import { FUPB_STATUS, itemBerat, itemTotal, type FupbRekapCabang, type FupbRekapGrade, type FupbRow } from './fupb';

type RGB = [number, number, number];
const AMBER: RGB = [196, 127, 44];
const STEEL: RGB = [69, 100, 132];
const MUTED: RGB = [91, 101, 115];
const LINE: RGB = [223, 229, 235];
const INK: RGB = [17, 17, 17];
const BORDER: RGB = [190, 190, 190];
const TEXT: RGB = [26, 34, 43];
const GREEN: RGB = [29, 110, 66];
const RUST: RGB = [160, 64, 40];
const STAGE_RGB: Record<string, RGB> = { slate: [100, 116, 139], steel: STEEL, amber: AMBER, green: GREEN, rust: RUST };

const M = 12;

const BLN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const pad = (n: number) => String(n).padStart(2, '0');
function fDate(v: string | null | undefined): string {
  if (!v) return '-';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${Number(s.slice(8))} ${BLN[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  const j = new Date(d.getTime() + 7 * 3600000); // WIB
  return `${j.getUTCDate()} ${BLN[j.getUTCMonth()]} ${j.getUTCFullYear()}`;
}
function fDateTime(v: string | null | undefined): string {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return fDate(v);
  const j = new Date(d.getTime() + 7 * 3600000);
  return `${j.getUTCDate()} ${BLN[j.getUTCMonth()]} ${j.getUTCFullYear()} ${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;
}
const num = (v: unknown) => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const idr = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
const qty = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 });
/** Selisih hari (desimal) antara dua waktu ISO. */
export function daysBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const x = new Date(a).getTime();
  const y = new Date(b).getTime();
  if (!Number.isFinite(x) || !Number.isFinite(y) || y < x) return null;
  return (y - x) / 86400000;
}
const fDays = (d: number | null) => (d == null ? '-' : d < 1 ? `${Math.max(1, Math.round(d * 24))} jam` : `${d.toLocaleString('id-ID', { maximumFractionDigits: 1 })} hari`);

export function itemSize(it: Partial<RfqItem>): string {
  const parts = [it.dia && `Ø${it.dia}`, it.thick && `${it.thick}`, it.width && `${it.width}`, it.length && `${it.length}`].filter(Boolean);
  return parts.length ? parts.join(' x ') : '-';
}
const cleanText = (s: unknown) =>
  String(s ?? '')
    .replace(/[–—]/g, '-')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/ /g, ' ')
    .replace(/[^\x09\x0A\x0D\x20-\x7E -ÿ]/g, '');

// ---------------------------------------------------------------------------
// Layout kecil di atas jsPDF.

class Pdf {
  doc: JsPDF;
  y = 0;
  /** Unit di kepala halaman (default Purchasing). */
  unit = 'PURCHASING';
  /** Ukuran halaman (mm) — landscape 297×210 atau portrait 210×297. */
  pw: number;
  ph: number;
  constructor(doc: JsPDF, private title: string, private subtitle: string, private right: string) {
    this.doc = doc;
    this.pw = doc.internal.pageSize.getWidth();
    this.ph = doc.internal.pageSize.getHeight();
  }
  color(c: RGB) {
    this.doc.setTextColor(c[0], c[1], c[2]);
  }
  fill(c: RGB) {
    this.doc.setFillColor(c[0], c[1], c[2]);
  }
  draw(c: RGB) {
    this.doc.setDrawColor(c[0], c[1], c[2]);
  }
  font(size: number, style: 'normal' | 'bold' | 'italic' = 'normal', c: RGB = TEXT) {
    this.doc.setFont('helvetica', style).setFontSize(size);
    this.color(c);
  }
  text(t: string | string[], x: number, y: number, opts?: { align?: 'left' | 'right' | 'center' }) {
    this.doc.text(Array.isArray(t) ? t.map(cleanText) : cleanText(t), x, y, opts);
  }
  split(t: string, w: number): string[] {
    return this.doc.splitTextToSize(cleanText(t) || '-', w) as string[];
  }
  /** Kepala halaman hemat tinta: latar putih, tulisan hitam, satu garis hitam di bawah. */
  header() {
    this.font(13, 'bold', INK);
    this.text('PT. TIRA AUSTENITE, Tbk', M, 10.5);
    this.font(7.5, 'bold', MUTED);
    this.text(`STEEL DIVISION  ·  ${this.unit}`, M, 16);
    this.font(14, 'bold', INK);
    this.text(this.title, this.pw - M, 10.5, { align: 'right' });
    this.font(8.5, 'normal', MUTED);
    this.text(this.subtitle, this.pw - M, 16, { align: 'right' });
    this.draw(INK);
    this.doc.setLineWidth(0.6);
    this.doc.line(M, 19.5, this.pw - M, 19.5);
    this.y = 27;
  }
  newPage() {
    this.doc.addPage();
    this.header();
  }
  ensure(h: number) {
    if (this.y + h > this.ph - 14) this.newPage();
  }
  section(t: string, note?: string) {
    this.y += 3.5;
    this.ensure(14);
    this.fill(INK);
    this.doc.rect(M, this.y - 3.6, 0.9, 4.6, 'F');
    this.font(10.5, 'bold', INK);
    this.text(t, M + 3.5, this.y);
    if (note) {
      const tw = this.doc.getTextWidth(cleanText(t));
      this.font(7.5, 'normal', MUTED);
      this.text(note, M + 6 + tw, this.y);
    }
    this.y += 4.5;
  }
  /** Label status: bingkai garis (tanpa blok warna) supaya hemat tinta. */
  chip(t: string, x: number, y: number, _c: RGB, align: 'left' | 'right' = 'left'): number {
    this.font(8, 'bold', INK);
    const w = this.doc.getTextWidth(cleanText(t)) + 6;
    const x0 = align === 'right' ? x - w : x;
    this.draw(INK);
    this.doc.setLineWidth(0.4);
    this.doc.roundedRect(x0, y - 4, w, 5.6, 2.6, 2.6, 'S');
    this.text(t, x0 + 3, y);
    return w;
  }
  /** Kotak label/nilai, `cols` kolom per baris. */
  infoGrid(cells: [string, string][], colsWanted: number) {
    // Portrait: paling banyak 3 kotak per baris supaya isi tidak berdesakan.
    const cols = this.pw < this.ph ? Math.min(colsWanted, 3) : colsWanted;
    const cw = (this.pw - 2 * M) / cols;
    const rows: [string, string][][] = [];
    for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols));
    rows.forEach((row) => {
      const lines = row.map(([, v]) => this.split(v, cw - 6).slice(0, 3));
      const h = 6.5 + Math.max(...lines.map((l) => l.length)) * 4.1;
      this.ensure(h + 1);
      this.draw(BORDER);
      this.doc.setLineWidth(0.2);
      this.doc.rect(M, this.y, this.pw - 2 * M, h, 'S');
      row.forEach(([label], i) => {
        const x = M + i * cw + 3;
        if (i) this.doc.line(M + i * cw, this.y + 1.5, M + i * cw, this.y + h - 1.5);
        this.font(6.6, 'bold', MUTED);
        this.text(label.toUpperCase(), x, this.y + 4);
        this.font(9, 'bold', TEXT);
        this.text(lines[i], x, this.y + 8.4);
      });
      this.y += h + 1.5;
    });
    this.y += 2;
  }
  /** Ubin angka ringkas. */
  tiles(all: { label: string; value: string; foot?: string; c?: RGB }[]) {
    // Portrait: paling banyak 4 ubin per baris; sisanya turun ke baris berikutnya.
    const per = this.pw < this.ph ? 4 : all.length;
    for (let k = 0; k < all.length; k += per) {
      const list = all.slice(k, k + per);
      const gap = 3;
      const tw = (this.pw - 2 * M - gap * (per - 1)) / per;
      const h = 17;
      this.ensure(h + 2);
      list.forEach((t, i) => {
        const x = M + i * (tw + gap);
        this.draw(BORDER);
        this.doc.setLineWidth(0.25);
        this.doc.roundedRect(x, this.y, tw, h, 1.5, 1.5, 'S');
        this.fill(INK);
        this.doc.rect(x, this.y + 1.5, 0.7, h - 3, 'F');
        this.font(6.5, 'bold', MUTED);
        this.text(this.split(t.label.toUpperCase(), tw - 6)[0], x + 4, this.y + 4.6);
        // Angka besar diperkecil bila tidak muat di lebar ubin.
        let fs = 13;
        this.font(fs, 'bold', INK);
        while (fs > 8 && this.doc.getTextWidth(cleanText(t.value)) > tw - 6) this.font((fs -= 0.5), 'bold', INK);
        this.text(t.value, x + 4, this.y + 11.2);
        if (t.foot) {
          this.font(6.8, 'normal', MUTED);
          this.text(this.split(t.foot, tw - 6)[0], x + 4, this.y + 15);
        }
      });
      this.y += h + (k + per < all.length ? 3 : 5);
    }
  }
  /** Tabel dengan pembungkus teks (tanpa zebra, hemat tinta), dan kepala tabel berulang tiap halaman. */
  table(cols: { h: string; w: number; align?: 'left' | 'right' | 'center' }[], rows: { cells: string[]; color?: (RGB | null)[]; bold?: boolean[]; fill?: RGB }[], fs = 7.6) {
    const total = cols.reduce((s, c) => s + c.w, 0);
    const avail = this.pw - 2 * M;
    const ws = cols.map((c) => (c.w * avail) / total);
    // Portrait + tabel lebar: huruf sedikit diperkecil, teks panjang tetap dibungkus.
    if (this.pw < this.ph && cols.length >= 8) fs = Math.max(6.4, fs - 0.8);
    // Lebar minimum per kolom: kata terpanjang di judul dan isi pendek (angka,
    // tanggal, kode) tidak boleh terpotong per huruf. Kekurangannya diambil
    // dari kolom yang paling lebar (biasanya material / keterangan).
    {
      const tw = (t: string, size: number, bold: boolean) => {
        this.font(size, bold ? 'bold' : 'normal');
        return this.doc.getTextWidth(cleanText(t));
      };
      const mins = cols.map((c, i) => {
        const head = Math.max(...cleanText(c.h).split(/\s+/).map((w) => tw(w, fs - 0.6, true)));
        const short = rows.map((r) => r.cells[i] || '').filter((v) => v.length <= 14 && !v.includes('\n'));
        const body = short.length ? Math.max(...short.map((v) => tw(v, fs, !!rows.find((r) => r.cells[i] === v)?.bold?.[i]))) : 0;
        return Math.min(Math.max(head, body) + 3.2, avail * 0.3);
      });
      let need = 0;
      ws.forEach((w, i) => {
        if (w < mins[i]) {
          need += mins[i] - w;
          ws[i] = mins[i];
        }
      });
      if (need > 0) {
        const donors = ws.map((w, i) => ({ i, spare: Math.max(0, w - mins[i]) })).filter((d) => d.spare > 0);
        const spare = donors.reduce((t, d) => t + d.spare, 0);
        const take = Math.min(need, spare);
        donors.forEach((d) => (ws[d.i] -= (take * d.spare) / spare));
        const sum = ws.reduce((a, b) => a + b, 0);
        if (sum > avail) ws.forEach((_, i) => (ws[i] *= avail / sum));
      }
    }
    const lh = fs * 0.43;
    const head = () => {
      this.font(fs - 0.6, 'bold', INK);
      const hl = cols.map((c, i) => this.split(c.h, ws[i] - 3));
      const hh = Math.max(...hl.map((l) => l.length)) * lh + 3;
      // Kepala tabel hemat tinta: tanpa blok warna, garis hitam atas & bawah.
      this.draw(INK);
      this.doc.setLineWidth(0.4);
      this.doc.line(M, this.y, this.pw - M, this.y);
      this.doc.line(M, this.y + hh, this.pw - M, this.y + hh);
      this.font(fs - 0.6, 'bold', INK);
      let x = M;
      cols.forEach((c, i) => {
        const tx = c.align === 'right' ? x + ws[i] - 1.5 : c.align === 'center' ? x + ws[i] / 2 : x + 1.5;
        this.text(hl[i], tx, this.y + 2.6 + lh * 0.7, { align: c.align || 'left' });
        x += ws[i];
      });
      this.y += hh;
    };
    this.ensure(24);
    head();
    rows.forEach((r) => {
      this.font(fs);
      const cl = r.cells.map((c, i) => this.split(c, ws[i] - 3));
      const h = Math.max(...cl.map((l) => l.length)) * lh + 2.6;
      if (this.y + h > this.ph - 14) {
        this.newPage();
        head();
      }
      if (r.fill) {
        // Baris penanda (mis. TOTAL): garis hitam di atasnya, bukan blok warna.
        this.draw(INK);
        this.doc.setLineWidth(0.4);
        this.doc.line(M, this.y, this.pw - M, this.y);
      }
      let x = M;
      cols.forEach((c, i) => {
        this.font(fs, r.bold?.[i] ? 'bold' : 'normal', r.color?.[i] || TEXT);
        const tx = c.align === 'right' ? x + ws[i] - 1.5 : c.align === 'center' ? x + ws[i] / 2 : x + 1.5;
        this.text(cl[i], tx, this.y + 1.3 + lh * 0.8, { align: c.align || 'left' });
        x += ws[i];
      });
      this.y += h;
      this.draw(LINE);
      this.doc.setLineWidth(0.15);
      this.doc.line(M, this.y, this.pw - M, this.y);
    });
    this.y += 5;
  }
  /** Kotak teks bebas (catatan). */
  note(label: string, body: string, c: RGB = STEEL) {
    const lines = this.split(body, this.pw - 2 * M - 8);
    const h = 7 + lines.length * 3.9;
    this.ensure(Math.min(h, 60) + 2);
    this.draw(BORDER);
    this.doc.setLineWidth(0.25);
    this.doc.rect(M, this.y, this.pw - 2 * M, h, 'S');
    this.fill(INK);
    this.doc.rect(M, this.y, 0.9, h, 'F');
    this.font(6.8, 'bold', c === STEEL ? MUTED : c);
    this.text(label.toUpperCase(), M + 4, this.y + 4.2);
    this.font(8.4, 'normal', TEXT);
    this.text(lines, M + 4, this.y + 8.4);
    this.y += h + 3;
  }
  /** Kaki semua halaman. */
  footer(printedBy: string, extra: string) {
    const n = this.doc.getNumberOfPages();
    const now = fDateTime(new Date().toISOString());
    for (let i = 1; i <= n; i++) {
      this.doc.setPage(i);
      this.draw(LINE);
      this.doc.setLineWidth(0.3);
      this.doc.line(M, this.ph - 9, this.pw - M, this.ph - 9);
      this.font(6.8, 'normal', MUTED);
      this.text(`Dicetak oleh ${printedBy} · ${now} WIB · ${extra}`, M, this.ph - 5.2);
      this.text(`Halaman ${i} / ${n}`, this.pw - M, this.ph - 5.2, { align: 'right' });
    }
  }
}

async function newDoc(orientation: 'landscape' | 'portrait' = 'portrait'): Promise<JsPDF> {
  const { jsPDF } = await import('jspdf');
  return new jsPDF({ orientation, unit: 'mm', format: 'a4', compress: true });
}

// ---------------------------------------------------------------------------
// RFQ satu dokumen.

export interface RfqPdfInput {
  rfq: Rfq;
  vendorRequests?: VendorRequest[];
  printedBy: string;
  showHpp: boolean;
  showVendor: boolean;
  /** FUP A memakai bentuk data yang sama (noRfq/tglRfq/jawabanRfqAt diisi dari kolom FUP A). */
  jenis?: 'RFQ' | 'FUPA';
  /** FUP A: RFQ rujukan (nomor, tanggal, status, penjawab) — harga & HPP item diambil dari sini. */
  refRfqs?: { no: string; tgl: string | null; status: string; answeredBy: string; answeredAt: string | null; priced: number; total: number }[];
}

export async function rfqPdf({ rfq, vendorRequests = [], printedBy, showHpp, showVendor, jenis = 'RFQ', refRfqs = [] }: RfqPdfInput): Promise<JsPDF> {
  const doc = await newDoc();
  const J = jenis === 'FUPA' ? 'FUP A' : 'RFQ';
  const no = rfq.noRfq || '(tanpa nomor)';
  doc.setProperties({ title: `${J} ${no}`, subject: `${J} — Purchasing`, creator: 'CRM TIRA' });
  const p = new Pdf(doc, /^(rfq|fup)/i.test(no) ? no : `${J} ${no}`, `${rfq.cabang || '-'} · ${rfq.customer || '-'}`, '');
  p.header();

  const stage = workflowStage(jenis === 'FUPA' ? { ...rfqAsWorkflowDoc(rfq), jenis: 'FUPA', jawabanFupaDikirim: rfq.jawabanRfqDikirim } : rfqAsWorkflowDoc(rfq)) as WorkflowStage;
  const meta = WORKFLOW_META[stage];
  const items = (rfq.items || []) as (RfqItem & Record<string, unknown>)[];
  const isFupa = jenis === 'FUPA';

  // Judul + status
  p.font(15, 'bold', INK);
  p.text(jenis === 'FUPA' ? 'FUP A' : 'Permintaan Harga (RFQ)', M, p.y + 2);
  p.chip(meta.label.replace(/^\d+\.\s*/, '').toUpperCase(), p.pw - M, p.y + 2, STAGE_RGB[meta.color] || STEEL, 'right');
  p.y += 8;

  if (rfq.cancelledAt) p.note(`Dibatalkan ${fDateTime(rfq.cancelledAt)}${rfq.cancelledBy ? ` oleh ${rfq.cancelledBy}` : ''}`, rfq.cancelReason || '-', RUST);

  const lokal = Array.from(new Set(items.map((it) => (it.lokal || '').trim()).filter(Boolean)));
  p.infoGrid(
    [
      [`No. ${J}`, no],
      [`Tanggal ${J}`, fDate(rfq.tglRfq)],
      ['Cabang / Regional', `${rfq.cabang || '-'}${rfq.reg ? ` · Regional ${rfq.reg}` : ''}`],
      ['Diminta oleh (Sales)', rfq.requestedBy || '-'],
      ['Customer', rfq.customer || '-'],
      ['Status dokumen', `${rfq.status}${rfq.jawabanRfqDikirim ? ' · jawaban terkirim ke Sales' : ''}`],
      ['Sumber barang', lokal.length ? lokal.join(', ') : '-'],
      isFupa
        ? ['No. RFQ rujukan', refRfqs.length ? refRfqs.map((r) => r.no).join(', ') : (rfq as Rfq & { sourceNoRfq?: string | null }).sourceNoRfq || '- (tanpa RFQ)']
        : ['Terhubung ke prospek', rfq.prospectId ? 'Ya (pipeline)' : 'Belum'],
    ],
    4,
  );

  // Alur & waktu respons
  p.section('Alur dokumen & waktu respons', 'siapa dan kapan dokumen ini ditangani');
  const steps = [
    // Data impor bisa tercatat dibuat sesudah dikirim — pakai tanggal RFQ bila begitu.
    { label: 'Dibuat', at: rfq.sentToPurchasingAt && rfq.createdAt > rfq.sentToPurchasingAt ? rfq.tglRfq || rfq.sentToPurchasingAt : rfq.createdAt, who: rfq.requestedBy || '' },
    { label: 'Dikirim ke Purchasing', at: rfq.sentToPurchasingAt, who: '' },
    { label: 'Diterima (dibuka)', at: rfq.openedByPurchasingAt, who: rfq.openedByName || '' },
    { label: 'Dijawab', at: rfq.jawabanRfqAt, who: rfq.jawabanByName || '' },
    { label: 'Selesai', at: rfq.status === 'Selesai' ? rfq.updatedAt : null, who: '' },
  ];
  p.ensure(30);
  const x0 = M + 18;
  const x1 = p.pw - M - 18;
  const step = (x1 - x0) / (steps.length - 1);
  const cy = p.y + 5;
  p.draw(LINE);
  doc.setLineWidth(0.8);
  doc.line(x0, cy, x1, cy);
  steps.forEach((s, i) => {
    const x = x0 + i * step;
    const done = !!s.at;
    if (done && i > 0 && steps[i - 1].at) {
      p.draw(INK);
      doc.setLineWidth(0.8);
      doc.line(x - step, cy, x, cy);
    }
    p.fill(done ? INK : [255, 255, 255]);
    p.draw(done ? INK : [170, 180, 192]);
    doc.setLineWidth(0.5);
    doc.circle(x, cy, 2.4, 'FD');
    p.font(8, 'bold', done ? TEXT : MUTED);
    p.text(s.label, x, cy + 7, { align: 'center' });
    p.font(7.2, 'normal', MUTED);
    p.text(s.at ? fDateTime(s.at) : '—', x, cy + 10.8, { align: 'center' });
    if (s.who) {
      p.font(7.4, 'bold', STEEL);
      p.text(s.who, x, cy + 14.4, { align: 'center' });
    }
    if (i > 0 && s.at && steps[i - 1].at) {
      const d = daysBetween(steps[i - 1].at, s.at);
      if (d != null) {
        p.font(6.8, 'italic', MUTED);
        p.text(`+${fDays(d)}`, x - step / 2, cy - 2.5, { align: 'center' });
      }
    }
  });
  p.y = cy + 20;

  // Ringkasan
  const priced = items.filter((it) => num(it.hargaPurchasing) > 0 && !it.noQuote);
  const nq = items.filter((it) => it.noQuote).length;
  const totPcs = items.reduce((s, it) => s + num(it.pcs), 0);
  const totKg = items.reduce((s, it) => s + num(it.berat), 0);
  const value = priced.reduce((s, it) => {
    if ((it.currency || 'IDR') !== 'IDR') return s;
    const u = String(it.uom || 'KG').toUpperCase();
    const q = u === 'KG' || u === 'MT' ? num(it.berat) * (u === 'MT' ? 0.001 : 1) : num(it.pcs);
    return s + num(it.hargaPurchasing) * q;
  }, 0);
  const respon = daysBetween(rfq.sentToPurchasingAt || rfq.createdAt, rfq.jawabanRfqAt);
  p.tiles([
    { label: 'Item material', value: String(items.length), foot: `${qty(totPcs)} pcs · ${qty(totKg)} kg` },
    { label: 'Sudah ada harga', value: `${priced.length} / ${items.length}`, foot: items.length ? `${Math.round((priced.length / items.length) * 100)}% item terjawab` : '', c: GREEN },
    { label: 'No Quote', value: String(nq), foot: nq ? 'tidak bisa diberi harga' : 'semua bisa diberi harga', c: nq ? RUST : MUTED },
    { label: 'Estimasi nilai jawaban', value: value ? idr(value) : '-', foot: 'harga jawaban x qty (IDR)', c: AMBER },
    { label: 'Waktu jawab', value: respon == null ? '-' : fDays(respon), foot: 'sejak dikirim ke Purchasing', c: STEEL },
  ]);

  // Rincian material
  p.section(isFupa ? 'Rincian material, harga & HPP dari RFQ rujukan' : 'Rincian material & jawaban Purchasing', showHpp ? 'termasuk HPP, margin & vendor (internal Purchasing)' : '');
  const cols: { h: string; w: number; align?: 'left' | 'right' | 'center' }[] = [
    { h: 'No', w: isFupa ? 8 : 7, align: 'center' },
    { h: 'Line', w: 9, align: 'center' },
    { h: 'Material', w: isFupa ? 40 : 44 },
    { h: 'Ukuran (mm)', w: 25 },
    { h: 'Pcs', w: 9, align: 'right' },
    { h: 'Berat (kg)', w: 15, align: 'right' },
    { h: 'Lokal / Import', w: 16 },
    { h: 'Dibutuhkan', w: 20 },
    { h: isFupa ? 'Harga jual (RFQ)' : 'Harga jawaban', w: 25, align: 'right' },
    ...(isFupa ? [{ h: 'No. RFQ', w: 22 }] : []),
    { h: 'COO', w: 18 },
    { h: 'Delivery', w: 18 },
    { h: 'Keterangan', w: isFupa ? 20 : 28 },
  ];
  if (showHpp) cols.push({ h: 'HPP (IDR)', w: 18, align: 'right' }, { h: 'Margin', w: 14, align: 'right' }, { h: 'Vendor', w: 24 });
  p.table(
    cols,
    items.map((it, i) => {
      const nqi = !!it.noQuote;
      const cur = it.currency && it.currency !== 'IDR' ? `${it.currency} ` : 'Rp ';
      const price = nqi ? 'NO QUOTE' : num(it.hargaPurchasing) > 0 ? `${cur}${Math.round(num(it.hargaPurchasing)).toLocaleString('id-ID')}${it.uom ? ` /${String(it.uom).toLowerCase()}` : ''}` : 'belum';
      const cells = [
        String(i + 1),
        it.line || '-',
        [it.grade && !String(it.material || '').toUpperCase().includes(String(it.grade).toUpperCase()) ? it.grade : '', it.material].filter(Boolean).join(' · ') || '-',
        itemSize(it),
        num(it.pcs) ? qty(num(it.pcs)) : '-',
        num(it.berat) ? qty(num(it.berat)) : '-',
        it.lokal || '-',
        it.estimasi ? fDate(it.estimasi) : '-',
        price,
        ...(isFupa ? [String(it._rfqNo || '-')] : []),
        it.coo || '-',
        it.deliveryTime || '-',
        it.note || '-',
      ];
      const color: (RGB | null)[] = cells.map(() => null);
      color[8] = nqi ? RUST : num(it.hargaPurchasing) > 0 ? GREEN : MUTED;
      if (showHpp) {
        const m = actualMargin(it);
        cells.push(hasHpp(it) ? Math.round(hppIdr(it)).toLocaleString('id-ID') : '-', m == null ? '-' : `${m.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`, String(it.vendorNama || '-'));
        color.push(null, m != null && m < 10 ? RUST : null, null);
      }
      const bold = cells.map((_, k) => k === 8);
      return { cells, color, bold, fill: nqi ? [252, 238, 234] : undefined };
    }),
  );
  if (isFupa) {
    const hppKg = items.reduce((t, it) => t + (hasHpp(it) && String(it.uom || 'KG').toUpperCase() === 'KG' ? hppIdr(it) * num(it.berat) : 0), 0);
    if (showHpp && hppKg) {
      p.font(7.4, 'bold', TEXT);
      p.ensure(5);
      p.text(`Estimasi HPP total (item ber-HPP per kg): ${idr(hppKg)}`, M, p.y + 1);
      p.y += 5;
    }
    if (refRfqs.length) {
      p.section('RFQ rujukan', `${refRfqs.length} dokumen`);
      p.table(
        [
          { h: 'No. RFQ', w: 34 },
          { h: 'Tanggal', w: 22 },
          { h: 'Status', w: 24 },
          { h: 'Item terjawab', w: 22, align: 'center' },
          { h: 'Dijawab oleh', w: 40 },
          { h: 'Dijawab pada', w: 30 },
        ],
        refRfqs.map((r) => ({ cells: [r.no, fDate(r.tgl), r.status, `${r.priced} / ${r.total}`, r.answeredBy || '-', fDateTime(r.answeredAt)], bold: [true], color: [null, null, null, r.priced < r.total ? AMBER : GREEN] })),
      );
    } else {
      p.note('RFQ rujukan', 'FUP A ini tidak terhubung ke RFQ, sehingga harga jual dan HPP tidak bisa diambil.', AMBER);
    }
  }

  // Catatan
  if (rfq.catatan) p.note('Catatan dari Sales', rfq.catatan, STEEL);
  if (rfq.purchJawaban) p.note(`Jawaban Purchasing${rfq.jawabanByName ? ` · ${rfq.jawabanByName}` : ''}`, rfq.purchJawaban, GREEN);
  if (showHpp && rfq.purchNotes) p.note('Catatan internal Purchasing (tidak terlihat Sales)', rfq.purchNotes, AMBER);

  // Vendor
  if (showVendor && vendorRequests.length) {
    p.section('Permintaan harga ke vendor', `${vendorRequests.length} vendor · ${vendorRequests.filter((r) => r.status === 'dibalas').length} sudah membalas`);
    p.table(
      [
        { h: 'Vendor', w: 50 },
        { h: 'Saluran', w: 20 },
        { h: 'Diminta', w: 22 },
        { h: 'Tenggat', w: 22 },
        { h: 'Status', w: 22 },
        { h: 'Harga balasan per item', w: 95 },
        { h: 'Pengingat', w: 16, align: 'center' },
        { h: 'Bahasa', w: 14, align: 'center' },
      ],
      vendorRequests.map((r) => {
        const prices = (r.items || [])
          .filter((x) => x.harga || x.noQuote)
          .map((x) => `#${x.idx + 1} ${x.noQuote ? 'tidak ada' : `${x.currency || r.currency || 'IDR'} ${num(x.harga).toLocaleString('id-ID', { maximumFractionDigits: (x.currency || r.currency || 'IDR') === 'IDR' ? 0 : 2 })}`}${x.leadTime ? ` (${x.leadTime})` : ''}`)
          .join('; ');
        const late = r.status === 'menunggu' && r.tenggat && r.tenggat < new Date().toISOString().slice(0, 10);
        return {
          cells: [r.vendorNama, VR_CHANNEL_LABEL[r.channel || ''] || r.channel || '-', fDate(r.tglDiminta), `${fDate(r.tenggat)}${late ? ' (lewat)' : ''}`, VR_STATUS_META[r.status]?.label || r.status, prices || '-', r.reminders ? `${r.reminders}x` : '-', r.lang === 'en' ? 'EN' : 'ID'],
          color: [null, null, null, late ? RUST : null, r.status === 'dibalas' ? GREEN : r.status === 'noquote' ? MUTED : AMBER, null, null, null],
          bold: [true],
        };
      }),
    );
  }

  p.footer(printedBy, showHpp || showVendor ? 'Dokumen internal Purchasing — memuat data rahasia, jangan dikirim ke customer / vendor' : 'Dokumen internal — jangan dikirim ke customer / vendor');
  return doc;
}

// ---------------------------------------------------------------------------
// Laporan Permintaan Masuk.

export interface WorklistRow {
  jenis?: 'RFQ' | 'FUPA';
  noDoc: string;
  tglDoc: string;
  cabang: string;
  customer: string;
  requestedBy: string;
  items: Partial<RfqItem>[];
  stage: WorkflowStage;
  sentAt: string;
  openedAt: string | null;
  openedByName: string | null;
  answeredAt: string | null;
  jawabanByName: string | null;
}

export async function worklistPdf({ rows, filterLabel, printedBy }: { rows: WorklistRow[]; filterLabel: string; printedBy: string }): Promise<JsPDF> {
  const doc = await newDoc();
  doc.setProperties({ title: 'Laporan Permintaan Masuk', subject: 'Purchasing — RFQ & FUP A', creator: 'CRM TIRA' });
  const p = new Pdf(doc, 'Laporan Permintaan Masuk', filterLabel || 'Semua RFQ & FUP A', '');
  p.header();
  p.font(15, 'bold', INK);
  p.text('Permintaan Masuk Purchasing (RFQ & FUP A)', M, p.y + 2);
  p.font(8.5, 'normal', MUTED);
  p.text(`${rows.length} dokumen · ${filterLabel || 'tanpa filter'}`, p.pw - M, p.y + 2, { align: 'right' });
  p.y += 9;

  const count = (st: WorkflowStage) => rows.filter((r) => r.stage === st).length;
  const resp = rows.map((r) => daysBetween(r.sentAt, r.answeredAt)).filter((d): d is number => d != null);
  const avg = resp.length ? resp.reduce((s, d) => s + d, 0) / resp.length : null;
  const waiting = rows.filter((r) => r.stage === 1 || r.stage === 2);
  const oldest = waiting.map((r) => daysBetween(r.sentAt, new Date().toISOString()) || 0).sort((a, b) => b - a)[0];
  p.tiles([
    { label: 'Total dokumen', value: String(rows.length), foot: `${rows.filter((r) => r.jenis !== 'FUPA').length} RFQ · ${rows.filter((r) => r.jenis === 'FUPA').length} FUP A · ${rows.reduce((s, r) => s + r.items.length, 0)} item` },
    { label: 'Baru', value: String(count(1)), foot: 'belum dibuka Purchasing', c: STAGE_RGB.slate },
    { label: 'Diterima', value: String(count(2)), foot: 'dibuka, belum dijawab', c: STEEL },
    { label: 'Dijawab', value: String(count(3)), foot: 'harga sudah diisi', c: AMBER },
    { label: 'Selesai', value: String(count(4)), foot: `No Quote ${count(5)} · Batal ${count(6)}`, c: GREEN },
    { label: 'Rata-rata waktu jawab', value: avg == null ? '-' : fDays(avg), foot: waiting.length ? `${waiting.length} menunggu · terlama ${fDays(oldest ?? null)}` : 'tidak ada yang menunggu', c: STEEL },
  ]);

  // Rekap per Line
  const lines = new Map<string, WorklistRow[]>();
  rows.forEach((r) => {
    const ls = Array.from(new Set(r.items.map((it) => String(it.line || '').trim() || '(tanpa Line)')));
    (ls.length ? ls : ['(tanpa Line)']).forEach((l) => lines.set(l, [...(lines.get(l) || []), r]));
  });
  if (lines.size > 1 || rows.length > 0) {
    p.section('Rekap per Line', 'dokumen berisi beberapa Line dihitung di tiap Line');
    p.table(
      [
        { h: 'Line', w: 22 },
        { h: 'Dokumen', w: 14, align: 'right' },
        { h: 'Baru', w: 14, align: 'right' },
        { h: 'Diterima', w: 14, align: 'right' },
        { h: 'Dijawab', w: 14, align: 'right' },
        { h: 'Selesai', w: 14, align: 'right' },
        { h: 'No Quote', w: 14, align: 'right' },
        { h: 'Dibatalkan', w: 14, align: 'right' },
        { h: 'Rata-rata waktu jawab', w: 24, align: 'right' },
        { h: 'Terjawab / selesai', w: 24, align: 'right' },
      ],
      [...lines.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([l, list]) => {
          const c = (st: WorkflowStage) => list.filter((r) => r.stage === st).length;
          const rs = list.map((r) => daysBetween(r.sentAt, r.answeredAt)).filter((d): d is number => d != null);
          const done = c(3) + c(4);
          return {
            cells: [/^\d+$/.test(l) ? `Line ${l}` : l, String(list.length), String(c(1)), String(c(2)), String(c(3)), String(c(4)), String(c(5)), String(c(6)), rs.length ? fDays(rs.reduce((s, d) => s + d, 0) / rs.length) : '-', `${Math.round((done / Math.max(1, list.length - c(6))) * 100)}%`],
            bold: [true],
          };
        }),
    );
  }

  // Daftar dokumen
  p.section('Daftar dokumen', 'urut terbaru · PIC Purchasing yang membuka & menjawab');
  p.table(
    [
      { h: 'Jenis', w: 11 },
      { h: 'No. dokumen', w: 24 },
      { h: 'Tanggal', w: 18 },
      { h: 'Cabang', w: 13 },
      { h: 'Customer', w: 40 },
      { h: 'Material', w: 45 },
      { h: 'Item', w: 9, align: 'center' },
      { h: 'Diminta oleh', w: 24 },
      { h: 'Status', w: 18 },
      { h: 'Dibuka oleh', w: 26 },
      { h: 'Dijawab oleh', w: 26 },
      { h: 'Waktu jawab', w: 16, align: 'right' },
    ],
    rows.map((r) => {
      const m = WORKFLOW_META[r.stage];
      const first = r.items[0];
      const mat = first ? `${[first.line && `L${first.line}`, first.material || first.grade].filter(Boolean).join(' ')}${r.items.length > 1 ? ` (+${r.items.length - 1})` : ''}` : '-';
      const d = daysBetween(r.sentAt, r.answeredAt);
      const waitD = r.stage <= 2 ? daysBetween(r.sentAt, new Date().toISOString()) : null;
      return {
        cells: [
          r.jenis === 'FUPA' ? 'FUP A' : 'RFQ',
          r.noDoc || '-',
          fDate(r.tglDoc),
          r.cabang || '-',
          r.customer || '-',
          mat,
          String(r.items.length),
          r.requestedBy || '-',
          m.label.replace(/^\d+\.\s*/, ''),
          r.openedByName ? `${r.openedByName}\n${fDateTime(r.openedAt)}` : r.openedAt ? fDateTime(r.openedAt) : '-',
          r.jawabanByName ? `${r.jawabanByName}\n${fDateTime(r.answeredAt)}` : r.answeredAt ? fDateTime(r.answeredAt) : '-',
          d != null ? fDays(d) : waitD != null ? `menunggu ${fDays(waitD)}` : '-',
        ],
        color: [r.jenis === 'FUPA' ? AMBER : STEEL, null, null, null, null, null, null, null, STAGE_RGB[m.color] || STEEL, null, null, waitD != null && waitD > 2 ? RUST : null],
        bold: [true, true, false, false, false, false, false, false, true],
      };
    }),
    7.2,
  );
  p.footer(printedBy, 'Dokumen internal Purchasing');
  return doc;
}

// ---------------------------------------------------------------------------
// Lampiran FUP A (dari satu prospek).

export async function purchaseRequestPdf(d: PrDoc, printedBy: string): Promise<JsPDF> {
  const doc = await newDoc();
  doc.setProperties({ title: `Lampiran FUP A - ${d.customer}`, subject: 'Lampiran FUP A', creator: 'CRM TIRA' });
  const p = new Pdf(doc, 'Lampiran FUP A', `${d.cabang} · ${d.customer}`, '');
  p.header();
  p.font(15, 'bold', INK);
  p.text('Lampiran FUP A', M, p.y + 2);
  p.chip(d.status.toUpperCase(), p.pw - M, p.y + 2, d.noPo ? GREEN : STEEL, 'right');
  p.y += 8;

  p.infoGrid(
    [
      ['Customer', d.customer],
      ['Cabang / Regional', `${d.cabang}${d.reg ? ` · Regional ${d.reg}` : ''}`],
      ['Sales Engineer', d.sales || '-'],
      ['Status pipeline', d.status],
      ['No. PO customer', d.noPo || 'belum ada PO'],
      ['Tanggal PO', fDate(d.tglPO)],
      ['Target kirim ke customer', fDate(d.tglDelivery)],
      ['Tanggal penawaran', fDate(d.tglPenawaran)],
    ],
    4,
  );

  const kg = d.lines.reduce((s, l) => s + l.kg, 0);
  const nilai = d.lines.reduce((s, l) => s + l.nilai, 0);
  const hppTot = d.lines.reduce((s, l) => s + (l.rfq?.hppKg != null ? l.rfq.hppKg * l.kg : 0), 0);
  const nilaiWithHpp = d.lines.reduce((s, l) => s + (l.rfq?.hppKg != null ? l.nilai : 0), 0);
  const fromStock = d.lines.filter((l) => l.gudangKg > 0).length;
  const tiles: { label: string; value: string; foot?: string; c?: RGB }[] = [
    { label: 'Item barang', value: String(d.lines.length), foot: `${qty(d.lines.reduce((s, l) => s + (l.pcsPo ?? l.pcsOffer), 0))} pcs/unit` },
    { label: 'Total berat', value: `${qty(kg)} kg`, foot: d.noPo ? 'sesuai qty PO' : 'sesuai qty penawaran', c: STEEL },
    { label: 'Nilai jual ke customer', value: nilai ? idr(nilai) : '-', foot: 'harga/kg x berat', c: GREEN },
    { label: 'Ada di stok gudang', value: `${fromStock} / ${d.lines.length}`, foot: d.stockAsOf ? `item cocok · stok per ${fDate(d.stockAsOf)}` : 'data stok belum diunggah', c: fromStock ? AMBER : MUTED },
  ];
  if (d.showHpp) tiles.push({ label: 'Estimasi HPP (dari RFQ)', value: hppTot ? idr(hppTot) : '-', foot: hppTot && nilaiWithHpp ? `margin ±${(((nilaiWithHpp - hppTot) / nilaiWithHpp) * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}% dari harga jual` : 'belum ada HPP di jawaban RFQ', c: AMBER });
  p.tiles(tiles);

  p.section('Barang yang diajukan', d.noPo ? 'qty mengikuti PO customer' : 'qty mengikuti penawaran — belum ada PO');
  const cols: { h: string; w: number; align?: 'left' | 'right' | 'center' }[] = [
    { h: 'No', w: 7, align: 'center' },
    { h: 'Line', w: 9, align: 'center' },
    { h: 'Material / grade', w: 40 },
    { h: 'Ukuran (mm)', w: 24 },
    { h: 'Qty', w: 13, align: 'right' },
    { h: 'Berat (kg)', w: 15, align: 'right' },
    { h: 'Harga jual /kg', w: 18, align: 'right' },
    { h: 'Nilai jual', w: 22, align: 'right' },
    { h: 'Kondisi stok (Sales)', w: 22 },
    { h: 'Stok gudang (Sage)', w: 36 },
    { h: 'Jawaban RFQ', w: 26 },
    { h: 'COO / Delivery', w: 22 },
  ];
  if (d.showHpp) cols.push({ h: 'HPP /kg', w: 15, align: 'right' }, { h: 'Margin', w: 14, align: 'right' }, { h: 'Vendor', w: 22 });
  p.table(
    cols,
    d.lines.map((l) => {
      const q = l.pcsPo != null ? `${qty(l.pcsPo)} ${l.satuan}${l.pcsPo !== l.pcsOffer ? `\n(tawar ${qty(l.pcsOffer)})` : ''}` : `${qty(l.pcsOffer)} ${l.satuan}`;
      const cells = [
        String(l.no),
        l.line,
        l.uraian,
        l.ukuran,
        q,
        l.kg ? qty(l.kg) : '-',
        l.hargaKg ? Math.round(l.hargaKg).toLocaleString('id-ID') : '-',
        l.nilai ? Math.round(l.nilai).toLocaleString('id-ID') : '-',
        `${l.stok}${l.eta ? `\nTiba: ${l.eta}` : ''}`,
        l.gudang,
        l.rfq ? `${l.rfq.harga}\n${l.rfq.no}` : '-',
        l.rfq ? [l.rfq.coo, l.rfq.delivery].filter(Boolean).join(' · ') || '-' : '-',
      ];
      const color: (RGB | null)[] = cells.map(() => null);
      color[9] = l.gudangKg > 0 ? GREEN : MUTED;
      color[10] = l.rfq ? (l.rfq.noQuote ? RUST : l.rfq.harga.startsWith('belum') ? MUTED : GREEN) : MUTED;
      if (d.showHpp) {
        cells.push(l.rfq?.hppKg != null ? Math.round(l.rfq.hppKg).toLocaleString('id-ID') : '-', l.rfq?.margin != null ? `${l.rfq.margin.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%` : '-', l.rfq?.vendor || '-');
        color.push(null, l.rfq?.margin != null && l.rfq.margin < 10 ? RUST : null, null);
      }
      return { cells, color, bold: [false, false, true, false, true, false, false, true] };
    }),
    7.3,
  );
  p.font(7, 'italic', MUTED);
  p.ensure(5);
  {
    const fn = p.split('Stok gudang: item dengan grade & tebal/diameter sama (semua varian -D/-G) dari data stok yang diunggah Admin — cek subsystem sebelum memutuskan beli. Jawaban RFQ dicocokkan dari RFQ yang terhubung ke prospek ini.', p.pw - 2 * M);
    p.text(fn, M, p.y - 2);
    p.y += (fn.length - 1) * 2.8;
  }
  p.y += 2;

  if (d.rfqs.length) {
    p.section('RFQ terkait prospek ini', `${d.rfqs.length} dokumen`);
    p.table(
      [
        { h: 'No. RFQ', w: 30 },
        { h: 'Tanggal', w: 22 },
        { h: 'Status', w: 22 },
        { h: 'Item terjawab', w: 22, align: 'center' },
        { h: 'Dibuka oleh', w: 40 },
        { h: 'Dijawab oleh', w: 40 },
        { h: 'Dijawab pada', w: 30 },
      ],
      d.rfqs.map((r) => ({
        cells: [r.no, fDate(r.tgl), r.status, `${r.priced} / ${r.total}`, r.openedBy || '-', r.answeredBy || '-', fDateTime(r.answeredAt)],
        bold: [true],
        color: [null, null, null, r.priced < r.total ? AMBER : GREEN],
      })),
    );
  }

  const notes = [d.keterangan && `Keterangan prospek: ${d.keterangan}`, d.kondisiStock && `Kondisi stok (ringkas): ${d.kondisiStock}`, d.lead && `Sumber lead: ${d.lead}`, d.phone && `Kontak customer: ${d.phone}`].filter(Boolean) as string[];
  if (notes.length) p.note('Catatan', notes.join('\n'), STEEL);

  // Kolom persetujuan
  p.section('Persetujuan');
  const boxes = ['Diajukan oleh (Purchasing)', 'Diperiksa oleh (GM Operation)', 'Disetujui oleh (VP / Direksi)'];
  const bw = (p.pw - 2 * M - 8) / boxes.length;
  const bh = 30;
  p.ensure(bh + 4);
  boxes.forEach((t, i) => {
    const x = M + i * (bw + 4);
    p.draw(LINE);
    doc.setLineWidth(0.3);
    doc.rect(x, p.y, bw, bh);
    p.font(7.5, 'bold', MUTED);
    p.text(t.toUpperCase(), x + 3, p.y + 4.5);
    p.draw([170, 180, 192]);
    doc.line(x + 3, p.y + bh - 9, x + bw - 3, p.y + bh - 9);
    p.font(7.3, 'normal', MUTED);
    p.text('Nama:', x + 3, p.y + bh - 5);
    p.text('Tanggal:', x + bw / 2, p.y + bh - 5);
  });
  p.y += bh + 3;

  p.footer(printedBy, d.showHpp ? 'Dokumen internal — memuat HPP & vendor, jangan dikirim ke customer / vendor' : 'Dokumen internal — jangan dikirim ke customer / vendor');
  return doc;
}

// ---------------------------------------------------------------------------
// FUP B — usulan pembelian cabang.

type PRow = { cells: string[]; color?: (RGB | null)[]; bold?: boolean[]; fill?: RGB };
const FUPB_TONE: Record<string, RGB> = { blue: STEEL, amber: AMBER, green: GREEN, rust: RUST, slate: MUTED };
const kgS = (n: number) => `${Math.round(n).toLocaleString('id-ID')} kg`;

export interface FupbPdfInput {
  f: FupbRow;
  printedBy: string;
  /** Ringkasan stok gudang per item (urutan sama dengan f.items), kosong = tidak dicetak. */
  stok?: { text: string; ok: boolean | null }[];
  stockAsOf?: string | null;
  /** Kolom tanda tangan (1-4), diisi manual saat mencetak; kosong = default. */
  signers?: { label: string; nama: string }[];
}

export async function fupbPdf({ f, printedBy, stok, stockAsOf, signers }: FupbPdfInput): Promise<JsPDF> {
  const doc = await newDoc();
  doc.setProperties({ title: `FUP B ${f.noFupb}`, subject: 'FUP B - usulan pembelian', creator: 'CRM TIRA' });
  const p = new Pdf(doc, f.noFupb, `${f.cabang} · ${f.customer || 'stok umum'}`, '');
  p.header();
  const st = FUPB_STATUS[f.status];
  p.font(15, 'bold', INK);
  p.text('FUP B - Usulan Pembelian', M, p.y + 2);
  p.chip((st?.label || f.status).toUpperCase(), p.pw - M, p.y + 2, FUPB_TONE[st?.tone || 'slate'] || STEEL, 'right');
  p.y += 8;

  p.infoGrid(
    [
      ['No. FUP B', f.noFupb],
      ['Tanggal', fDate(f.tglFupb)],
      ['Cabang', `${f.cabang}${f.reg ? ` · Regional ${f.reg}` : ''}`],
      ['Diajukan oleh', `${f.pengaju}${f.createdBy && f.createdBy !== f.pengaju ? ` (diinput ${f.createdBy})` : ''}`],
      ['Customer', f.customer || '(stok umum cabang)'],
      ['Kontrak', f.kontrakNomor || '-'],
      ['Kebutuhan paling awal', fDate(f.estimasi)],
      ['Status', `${st?.label || f.status}${st?.hint ? ` - ${st.hint}` : ''}`],
    ],
    4,
  );

  const pcs = f.items.reduce((t, i) => t + num(i.qty), 0);
  const okN = stok ? stok.filter((x) => x.ok).length : 0;
  p.tiles([
    { label: 'Item material', value: String(f.items.length), foot: `${qty(pcs)} pcs` },
    { label: 'Total berat', value: kgS(f.totalBerat), foot: 'dihitung dari ukuran x pcs', c: STEEL },
    { label: 'Nilai usulan', value: f.totalHarga ? idr(f.totalHarga) : '-', foot: 'harga/kg x berat (harga jual)', c: AMBER },
    ...(stok ? [{ label: 'Stok gudang cukup', value: `${okN} / ${f.items.length}`, foot: stockAsOf ? `stok per ${fDate(stockAsOf)}` : 'data stok', c: okN === f.items.length ? GREEN : RUST }] : []),
  ]);

  p.section('Material yang diusulkan');
  const cols: { h: string; w: number; align?: 'left' | 'right' | 'center' }[] = [
    { h: 'No', w: 7, align: 'center' },
    { h: 'Material', w: 56 },
    { h: 'Pcs', w: 10, align: 'right' },
    { h: 'Berat/pc (kg)', w: 15, align: 'right' },
    { h: 'Berat (kg)', w: 16, align: 'right' },
    { h: 'Harga/kg', w: 17, align: 'right' },
    { h: 'Total (Rp)', w: 22, align: 'right' },
    { h: 'Estimasi kebutuhan', w: 19 },
    { h: 'Sumber spesifikasi', w: 22 },
  ];
  if (stok) cols.push({ h: 'Stok gudang (ukuran sama)', w: 56 });
  p.table(
    cols,
    f.items.map((i, k): PRow => {
      const cells = [
        String(k + 1),
        `${i.uraian}${[i.grade, i.bentuk].filter(Boolean).length ? `\n${[i.grade, i.bentuk].filter(Boolean).join(' · ')}` : ''}`,
        qty(num(i.qty)),
        qty(num(i.beratPc)),
        qty(Math.round(itemBerat(i))),
        num(i.hargaKg) ? Math.round(num(i.hargaKg)).toLocaleString('id-ID') : '-',
        itemTotal(i) ? Math.round(itemTotal(i)).toLocaleString('id-ID') : '-',
        fDate(i.estimasi || null),
        i.stokItemNo ? `stok ${i.stokItemNo}` : 'isi manual',
      ];
      const color: (RGB | null)[] = cells.map(() => null);
      if (stok) {
        cells.push(stok[k]?.text || '-');
        color.push(stok[k]?.ok ? GREEN : stok[k]?.ok === false ? RUST : MUTED);
      }
      return { cells, color, bold: [false, true, false, false, true, false, true] };
    }).concat([{ cells: [' ', 'TOTAL', qty(pcs), ' ', qty(Math.round(f.totalBerat)), ' ', f.totalHarga ? Math.round(f.totalHarga).toLocaleString('id-ID') : '-', ' ', ' ', ...(stok ? [' '] : [])], color: [], bold: cols.map(() => true), fill: [232, 236, 241] as RGB }]),
    7.4,
  );

  if (f.catatan) p.note('Catatan pengaju', f.catatan, STEEL);
  if (f.purchNote) p.note('Catatan Purchasing / IPC', f.purchNote, GREEN);
  p.ensure(37);
  p.section('Persetujuan');
  const boxes = (signers?.length ? signers : [
    { label: 'Diajukan oleh', nama: f.pengaju },
    { label: `Diketahui oleh BM ${f.cabang}`, nama: '' },
    { label: 'Diterima oleh Purchasing / IPC', nama: '' },
  ]).slice(0, 4);
  const bw = (p.pw - 2 * M - 4 * (boxes.length - 1)) / boxes.length;
  const bh = 25;
  p.ensure(bh + 4);
  boxes.forEach((t, i) => {
    const x = M + i * (bw + 4);
    p.draw(LINE);
    doc.setLineWidth(0.3);
    doc.rect(x, p.y, bw, bh);
    p.font(7.5, 'bold', MUTED);
    p.text(p.split((t.label || '-').toUpperCase(), bw - 6)[0], x + 3, p.y + 4.5);
    p.draw([170, 180, 192]);
    doc.line(x + 3, p.y + bh - 12, x + bw - 3, p.y + bh - 12);
    p.font(7.3, 'normal', MUTED);
    p.text('Nama:', x + 3, p.y + bh - 7.6);
    if (t.nama) {
      p.font(7.8, 'bold', TEXT);
      p.text(p.split(t.nama, bw - 18)[0], x + 12, p.y + bh - 7.6);
    }
    p.font(7.3, 'normal', MUTED);
    p.text('Tanggal:', x + 3, p.y + bh - 3.2);
  });
  p.y += bh + 3;

  if (f.history.length) {
    p.section('Riwayat');
    p.table(
      [
        { h: 'Waktu', w: 40 },
        { h: 'Status', w: 30 },
        { h: 'Oleh', w: 50 },
        { h: 'Catatan', w: 150 },
      ],
      f.history.map((h) => ({
        cells: [fDateTime(h.at), h.status === 'dibuat' ? 'Diajukan' : h.status === 'diubah' ? 'Diubah' : FUPB_STATUS[h.status as keyof typeof FUPB_STATUS]?.label || h.status, h.by, h.note || '-'],
        bold: [false, true],
      })),
      7.3,
    );
  }

  p.footer(printedBy, 'Dokumen internal - harga adalah harga jual, tanpa HPP');
  return doc;
}

export interface FupbNeedRow {
  uraian: string;
  grade: string;
  bentuk: string;
  usulan: number;
  perCabang: { cabang: string; kg: number }[];
  pcs: number;
  kg: number;
  stokKg: number;
  beli: number;
  /** Ukuran tidak lengkap: stok tidak bisa dicocokkan. */
  manual: boolean;
  estimasi: string | null;
}

export interface FupbRekapPdfInput {
  filterLabel: string;
  printedBy: string;
  rows: FupbRow[];
  kebutuhan: FupbNeedRow[];
  cabang: FupbRekapCabang[];
  grade: FupbRekapGrade[];
  stockAsOf?: string | null;
  today: string;
}

export async function fupbRekapPdf({ filterLabel, printedBy, rows, kebutuhan, cabang, grade, stockAsOf, today }: FupbRekapPdfInput): Promise<JsPDF> {
  const doc = await newDoc();
  doc.setProperties({ title: 'Rekap FUP B', subject: 'Rekap FUP B - usulan pembelian cabang', creator: 'CRM TIRA' });
  const p = new Pdf(doc, 'Rekap FUP B', filterLabel, '');
  p.header();
  p.font(15, 'bold', INK);
  p.text('Rekap FUP B - Usulan Pembelian Cabang', M, p.y + 2);
  p.font(8.5, 'normal', MUTED);
  p.text(`Filter: ${filterLabel}${stockAsOf ? ` · stok gudang per ${fDate(stockAsOf)}` : ''}`, M, p.y + 7.5);
  p.y += 13;

  const tot = kebutuhan.reduce((t, g) => ({ kg: t.kg + g.kg, stok: t.stok + Math.min(g.stokKg, g.kg), beli: t.beli + g.beli }), { kg: 0, stok: 0, beli: 0 });
  const rp = rows.reduce((t, r) => t + r.totalHarga, 0);
  const lewat = cabang.reduce((t, c) => t + c.lewat, 0);
  p.tiles([
    { label: 'Usulan FUP B', value: String(rows.length), foot: `${cabang.length} cabang · ${idr(rp)}` },
    { label: 'Total diminta', value: kgS(tot.kg), foot: `${kebutuhan.length} material`, c: STEEL },
    { label: 'Bisa dari stok', value: kgS(tot.stok), foot: `${kebutuhan.filter((g) => !g.manual && g.beli <= 0).length} material stok cukup`, c: GREEN },
    { label: 'Perlu beli', value: kgS(tot.beli), foot: `${kebutuhan.filter((g) => g.beli > 0).length} material`, c: AMBER },
    { label: 'Lewat estimasi', value: String(lewat), foot: 'usulan terbuka', c: lewat ? RUST : MUTED },
  ]);

  p.section('Rekap kebutuhan', 'per material persis (grade + bentuk + ukuran), perlu beli = diminta - stok ukuran sama');
  p.table(
    [
      { h: 'No', w: 7, align: 'center' },
      { h: 'Material', w: 58 },
      { h: 'Cabang peminta (kg)', w: 50 },
      { h: 'FUP B', w: 11, align: 'right' },
      { h: 'Pcs', w: 11, align: 'right' },
      { h: 'Diminta (kg)', w: 18, align: 'right' },
      { h: 'Stok ukuran sama (kg)', w: 20, align: 'right' },
      { h: 'Perlu beli (kg)', w: 22, align: 'right' },
      { h: 'Kebutuhan paling awal', w: 22 },
    ],
    kebutuhan.map((g, k): PRow => {
      const d = g.estimasi ? daysBetween(today, g.estimasi) : null;
      return {
        cells: [
          String(k + 1),
          `${g.uraian}\n${[g.grade, g.bentuk].filter(Boolean).join(' · ')}`,
          g.perCabang.map((c) => `${c.cabang} ${qty(Math.round(c.kg))}`).join(', '),
          String(g.usulan),
          qty(g.pcs),
          qty(Math.round(g.kg)),
          g.manual ? '-' : qty(Math.round(g.stokKg)),
          g.manual ? `${qty(Math.round(g.beli))} (cek manual)` : g.beli > 0 ? qty(Math.round(g.beli)) : 'stok cukup',
          `${fDate(g.estimasi)}${d != null && d < 0 ? `\nlewat ${Math.round(-d)} hari` : ''}`,
        ],
        color: [null, null, null, null, null, null, null, g.manual ? MUTED : g.beli > 0 ? AMBER : GREEN, d != null && d < 0 ? RUST : null],
        bold: [false, true, false, false, false, true, false, true],
      };
    }).concat([{ cells: [' ', 'TOTAL', ' ', ' ', qty(kebutuhan.reduce((t, g) => t + g.pcs, 0)), qty(Math.round(tot.kg)), ' ', qty(Math.round(tot.beli)), ' '], color: [], bold: Array(9).fill(true), fill: [232, 236, 241] as RGB }]),
    7.3,
  );

  p.section('Rekap per cabang');
  const sum = (k: keyof FupbRekapCabang) => cabang.reduce((t, c) => t + (c[k] as number), 0);
  p.table(
    [
      { h: 'Cabang', w: 20 },
      { h: 'FUP B', w: 14, align: 'right' },
      { h: 'Diajukan', w: 16, align: 'right' },
      { h: 'Diterima', w: 16, align: 'right' },
      { h: 'Diproses', w: 16, align: 'right' },
      { h: 'Selesai', w: 16, align: 'right' },
      { h: 'Ditolak / batal', w: 18, align: 'right' },
      { h: 'Lewat estimasi', w: 18, align: 'right' },
      { h: 'Estimasi <= 14 hari', w: 20, align: 'right' },
      { h: 'Berat (kg)', w: 22, align: 'right' },
      { h: 'Total (Rp)', w: 30, align: 'right' },
      { h: 'Kebutuhan paling awal', w: 26 },
    ],
    cabang.map((c): PRow => ({
      cells: [c.cabang, String(c.usulan), String(c.diajukan || '-'), String(c.diterima || '-'), String(c.diproses || '-'), String(c.selesai || '-'), String(c.ditolak + c.dibatalkan || '-'), String(c.lewat || '-'), String(c.dekat || '-'), qty(Math.round(c.kg)), Math.round(c.rp).toLocaleString('id-ID'), fDate(c.estimasi)],
      color: [null, null, null, null, null, null, null, c.lewat ? RUST : null, c.dekat ? AMBER : null],
      bold: [true],
    })).concat([{ cells: ['TOTAL', String(sum('usulan')), String(sum('diajukan')), String(sum('diterima')), String(sum('diproses')), String(sum('selesai')), String(sum('ditolak') + sum('dibatalkan')), String(sum('lewat')), String(sum('dekat')), qty(Math.round(sum('kg'))), Math.round(sum('rp')).toLocaleString('id-ID'), ' '], color: [], bold: Array(12).fill(true), fill: [232, 236, 241] as RGB }]),
    7.4,
  );

  p.section('Rekap per grade', 'grade + bentuk, dengan ukuran terbanyak');
  p.table(
    [
      { h: 'Grade', w: 22 },
      { h: 'Bentuk', w: 16 },
      { h: 'FUP B', w: 11, align: 'right' },
      { h: 'Cabang', w: 30 },
      { h: 'Pcs', w: 11, align: 'right' },
      { h: 'Berat (kg)', w: 18, align: 'right' },
      { h: 'Total (Rp)', w: 24, align: 'right' },
      { h: 'Kebutuhan paling awal', w: 20 },
      { h: 'Ukuran terbanyak', w: 80 },
    ],
    grade.map((g) => ({
      cells: [g.grade, g.bentuk, String(g.usulan), g.cabang.join(', '), qty(g.pcs), qty(Math.round(g.kg)), Math.round(g.rp).toLocaleString('id-ID'), fDate(g.estimasi), g.ukuran.map((u) => `${u.uraian} (${qty(Math.round(u.kg))} kg)`).join('\n')],
      bold: [true],
    })),
    7.3,
  );

  p.section('Daftar usulan', `${rows.length} FUP B`);
  p.table(
    [
      { h: 'No FUP B', w: 30 },
      { h: 'Tanggal', w: 18 },
      { h: 'Cabang', w: 13 },
      { h: 'Pengaju', w: 26 },
      { h: 'Customer / kontrak', w: 40 },
      { h: 'Material', w: 60 },
      { h: 'Berat (kg)', w: 16, align: 'right' },
      { h: 'Total (Rp)', w: 24, align: 'right' },
      { h: 'Estimasi', w: 18 },
      { h: 'Status', w: 18 },
    ],
    rows.map((r) => {
      const st = FUPB_STATUS[r.status];
      return {
        cells: [r.noFupb, fDate(r.tglFupb), r.cabang, r.pengaju, `${r.customer || '(stok umum)'}${r.kontrakNomor ? `\nKontrak ${r.kontrakNomor}` : ''}`, r.items.map((i) => `${i.uraian} (${qty(num(i.qty))} pcs)`).join('\n'), qty(Math.round(r.totalBerat)), Math.round(r.totalHarga).toLocaleString('id-ID'), fDate(r.estimasi), st?.label || r.status],
        color: [null, null, null, null, null, null, null, null, null, FUPB_TONE[st?.tone || 'slate'] || null],
        bold: [true, false, true, false, false, false, false, false, false, true],
      };
    }),
    7.1,
  );

  p.footer(printedBy, 'Dokumen internal Purchasing / IPC - harga adalah harga jual, tanpa HPP');
  return doc;
}

// ---------------------------------------------------------------------------

// Formulir persetujuan dari laporan masalah (lib/issue-approval.ts).

export interface ApprovalPdfPerson {
  id: string;
  name: string;
  role: string;
  cabang?: string | null;
}

export interface ApprovalPdfInput {
  issue: {
    id: string;
    customer: string;
    cabang: string | null;
    se: string | null;
    kategoriLabel: string;
    urgensiLabel: string;
    statusLabel: string;
    keterangan: string;
    noDoc?: string | null;
    sumber?: string | null;
    pjNames: string[];
  };
  approval: {
    id: string;
    judul: string;
    detail: string;
    mintaNama: string;
    at: string;
    status: string;
    statusLabel: string;
    selesaiAt?: string | null;
    penyetujuIds: string[];
    jawaban: { userId: string; nama: string; keputusan: 'setuju' | 'tolak'; alasan: string; at: string }[];
  };
  people: ApprovalPdfPerson[];
  roleLabel: (role: string) => string;
  printedBy: string;
}

/** Nomor referensi formulir: PST/<cabang>/<yyyymmdd>/<6 huruf id>. */
export function approvalRefNo(a: { id: string; at: string }, cabang: string | null): string {
  const d = new Date(a.at);
  const ymd = Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  return `PST/${(cabang || 'XX').toUpperCase()}/${ymd}/${a.id.replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase()}`;
}

export async function approvalPdf({ issue, approval: a, people, roleLabel, printedBy }: ApprovalPdfInput): Promise<JsPDF> {
  const doc = await newDoc();
  const ref = approvalRefNo(a, issue.cabang);
  doc.setProperties({ title: `Formulir Persetujuan ${ref}`, subject: a.judul, creator: 'CRM TIRA' });
  const p = new Pdf(doc, ref, `${issue.customer}${issue.cabang ? ` · ${issue.cabang}` : ''}`, '');
  p.unit = issue.sumber === 'purchasing' ? 'PURCHASING' : 'SALES';
  p.header();
  const tone: RGB = a.status === 'disetujui' ? GREEN : a.status === 'ditolak' ? RUST : a.status === 'dibatalkan' ? MUTED : AMBER;
  p.font(15, 'bold', INK);
  p.text('Formulir Persetujuan', M, p.y + 2);
  p.chip(a.statusLabel.toUpperCase(), p.pw - M, p.y + 2, tone, 'right');
  p.y += 8;

  const who = (id: string) => people.find((u) => u.id === id);
  const label = (id: string) => {
    const u = who(id);
    return u ? `${roleLabel(u.role)}${u.cabang ? ` ${u.cabang}` : ''}` : '-';
  };
  p.infoGrid(
    [
      ['No. referensi', ref],
      ['Tanggal permintaan', fDateTime(a.at)],
      ['Diminta oleh', a.mintaNama],
      ['Status', `${a.statusLabel}${a.selesaiAt ? ` · ${fDateTime(a.selesaiAt)}` : ''}`],
      ['Customer', issue.customer],
      ['Cabang · Sales', `${issue.cabang || '-'} · ${issue.se || '-'}`],
      ['Dokumen', issue.noDoc || '-'],
      ['Masalah', `${issue.kategoriLabel} · urgensi ${issue.urgensiLabel} · ${issue.statusLabel}`],
    ],
    2,
  );

  p.section('Yang dimintakan persetujuan');
  p.note('Permintaan', a.detail ? `${a.judul}\n${a.detail}` : a.judul, AMBER);
  p.section('Latar belakang masalah', issue.pjNames.length ? `PJ: ${issue.pjNames.join(', ')}` : undefined);
  p.note('Uraian masalah', issue.keterangan || '-', STEEL);

  p.section('Keputusan penyetuju', 'semua penyetuju harus setuju; satu yang tidak setuju membuat permintaan ditolak');
  p.table(
    [
      { h: 'No', w: 7, align: 'center' },
      { h: 'Penyetuju', w: 34 },
      { h: 'Jabatan', w: 22 },
      { h: 'Keputusan', w: 24 },
      { h: 'Alasan / catatan', w: 66 },
      { h: 'Waktu', w: 27 },
    ],
    a.penyetujuIds.map((id, k) => {
      const j = a.jawaban.find((x) => x.userId === id);
      const dec = j ? (j.keputusan === 'setuju' ? 'SETUJU' : 'TIDAK SETUJU') : a.status === 'menunggu' ? 'Belum menjawab' : '-';
      return {
        cells: [String(k + 1), j?.nama || who(id)?.name || '-', label(id), dec, j?.alasan || '-', j ? fDateTime(j.at) : '-'],
        color: [null, null, null, j ? (j.keputusan === 'setuju' ? GREEN : RUST) : MUTED],
        bold: [false, true, false, true],
      };
    }),
    7.8,
  );

  const boxes = [{ label: 'Diminta oleh', nama: a.mintaNama, note: fDateTime(a.at), c: STEEL as RGB }].concat(
    a.penyetujuIds.slice(0, 3).map((id) => {
      const j = a.jawaban.find((x) => x.userId === id);
      return {
        label: `Penyetuju · ${label(id)}`,
        nama: j?.nama || who(id)?.name || '',
        note: j ? `${j.keputusan === 'setuju' ? 'SETUJU' : 'TIDAK SETUJU'} · ${fDateTime(j.at)}` : '',
        c: j ? (j.keputusan === 'setuju' ? GREEN : RUST) : MUTED,
      };
    }),
  );
  const bw = (p.pw - 2 * M - 4 * (boxes.length - 1)) / boxes.length;
  const bh = 32;
  p.ensure(bh + 12);
  p.section('Tanda tangan');
  boxes.forEach((t, i) => {
    const x = M + i * (bw + 4);
    p.draw(LINE);
    doc.setLineWidth(0.3);
    doc.rect(x, p.y, bw, bh);
    p.font(7.3, 'bold', MUTED);
    p.text(p.split(t.label.toUpperCase(), bw - 6)[0], x + 3, p.y + 4.5);
    if (t.note) {
      p.font(7.6, 'bold', t.c);
      p.text(p.split(t.note, bw - 6)[0], x + 3, p.y + 9);
    }
    p.draw([170, 180, 192]);
    doc.line(x + 3, p.y + bh - 12, x + bw - 3, p.y + bh - 12);
    p.font(7.3, 'normal', MUTED);
    p.text('Nama:', x + 3, p.y + bh - 7.6);
    if (t.nama) {
      p.font(7.8, 'bold', TEXT);
      p.text(p.split(t.nama, bw - 18)[0], x + 12, p.y + bh - 7.6);
    }
    p.font(7.3, 'normal', MUTED);
    p.text('Tanggal:', x + 3, p.y + bh - 3.2);
  });
  p.y += bh + 3;
  if (a.penyetujuIds.length > 3) {
    p.font(7.2, 'italic', MUTED);
    p.text(`+ ${a.penyetujuIds.length - 3} penyetuju lain tercatat di tabel keputusan.`, M, p.y + 2);
  }

  p.footer(printedBy, 'Dokumen internal - keputusan tercatat di CRM (masalah pipeline)');
  return doc;
}

export function pdfDownload(doc: JsPDF, fileName: string) {
  doc.save(fileName.replace(/[^\w.-]+/g, '_'));
}

/** Cetak: buka PDF di iframe tersembunyi lalu panggil dialog print browser. */
export function pdfPrint(doc: JsPDF) {
  const url = URL.createObjectURL(doc.output('blob'));
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  frame.src = url;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      window.open(url, '_blank');
    }
    setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
    }, 60000);
  };
  document.body.appendChild(frame);
}
