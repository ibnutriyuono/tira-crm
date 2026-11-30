import { normalizeLine } from './format';
import type { RfqHppFields } from './rfq-price';
import type { Rfq, RfqItem } from './types';

/**
 * Pencocokan baris material prospek ↔ item jawaban RFQ.
 *
 * Satu aturan dipakai di dua tempat supaya selalu sama:
 *  - server: cek diskon Surat Penawaran / FUP A (lib/margin-check.ts) — harga
 *    jual RFQ yang cocok menjadi harga acuan diskon;
 *  - form prospek: "Jawaban RFQ" di atas saran harga stok (StockSuggest).
 * Line & grade wajib sama (bila keduanya terisi); grade sama, nama material
 * dan tebal yang muncul di uraian menambah skor. Skor minimal 2.
 */

export type RfqCandItem = RfqItem & RfqHppFields & { marginView?: number };

export interface RfqCand {
  item: RfqCandItem;
  rfqNo: string;
  rfqId?: string;
  /** Posisi item di RFQ — bersama rfqId jadi kunci "Pakai". */
  idx?: number;
  answeredAt?: string | null;
}

export interface RfqMatchIn {
  line?: string;
  uraian?: string;
  grade?: string;
}

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const low = (s: unknown) => String(s ?? '').trim().toLowerCase();

/** Harga jawaban Purchasing yang bisa jadi acuan diskon: dalam Rupiah dan > 0. */
export function isIdrPriced(item: Partial<RfqItem>): boolean {
  const idr = !item.currency || String(item.currency).toUpperCase() === 'IDR';
  return !item.noQuote && idr && n(item.hargaPurchasing) > 0;
}

/** Skor kecocokan; 0 = tidak cocok. */
export function rfqMatchScore(it: RfqMatchIn, c: Pick<RfqCand, 'item'>): number {
  const line = normalizeLine(it.line);
  const grade = low(it.grade);
  const text = low(it.uraian);
  const cl = normalizeLine(c.item.line);
  if (line && cl && !cl.split(/\s*,\s*/).some((x) => line.split(/\s*,\s*/).includes(x))) return 0;
  const cg = low(c.item.grade);
  if (grade && cg && grade !== cg && !text.includes(cg)) return 0;
  let score = 1;
  if (grade && cg && grade === cg) score += 2;
  else if (cg && text.includes(cg)) score += 1;
  const mat = low(c.item.material);
  if (mat && text.includes(mat)) score += 1;
  const th = String(c.item.thick ?? '').trim();
  if (th && new RegExp(`(^|[^0-9.])${th.replace('.', '\\.')}([^0-9.]|$)`).test(text)) score += 1;
  return score;
}

/** Item RFQ paling cocok (urutan kandidat = RFQ terbaru dulu; skor sama → yang lebih awal menang). */
export function bestRfqMatch<C extends Pick<RfqCand, 'item'>>(it: RfqMatchIn, cands: C[]): C | null {
  let best: C | null = null;
  let bestScore = 0;
  cands.forEach((c) => {
    const s = rfqMatchScore(it, c);
    if (s > bestScore) {
      best = c;
      bestScore = s;
    }
  });
  return bestScore >= 2 ? best : null;
}

/** Kandidat acuan diskon (server): item ber-harga Rupiah dari RFQ prospek, RFQ terbaru dulu. */
export function rfqPriceCands(rfqs: { id?: string; noRfq?: string | null; items?: unknown; jawabanRfqAt?: unknown }[]): RfqCand[] {
  const out: RfqCand[] = [];
  rfqs.forEach((r) => {
    const list = (Array.isArray(r.items) ? r.items : []) as RfqCandItem[];
    list.forEach((item, idx) => {
      if (isIdrPriced(item)) out.push({ item, rfqNo: r.noRfq || 'RFQ', rfqId: r.id, idx, answeredAt: r.jawabanRfqAt ? String(r.jawabanRfqAt) : null });
    });
  });
  return out;
}

/**
 * Semua jawaban RFQ yang cocok dengan satu baris prospek (form): item yang
 * sudah dijawab (berharga, mata uang apa pun, atau "tidak bisa dipenuhi"),
 * urut: yang jadi acuan diskon dulu, lalu skor, lalu RFQ terbaru.
 */
export function rfqAnswersFor(it: RfqMatchIn, rfqs: Rfq[]): (RfqCand & { isRef: boolean })[] {
  const live = rfqs
    .filter((r) => !r.cancelledAt)
    .slice()
    .sort((a, b) => String(b.createdAt || b.tglRfq || '').localeCompare(String(a.createdAt || a.tglRfq || '')));
  const ref = bestRfqMatch(it, rfqPriceCands(live));
  const all: (RfqCand & { score: number })[] = [];
  live.forEach((r) => {
    ((Array.isArray(r.items) ? r.items : []) as RfqCandItem[]).forEach((item, idx) => {
      const answered = n(item.hargaPurchasing) > 0 || !!item.noQuote;
      if (!answered) return;
      const score = rfqMatchScore(it, { item });
      if (score >= 2) all.push({ item, rfqNo: r.noRfq || 'RFQ', rfqId: r.id, idx, answeredAt: r.jawabanRfqAt ? String(r.jawabanRfqAt) : null, score });
    });
  });
  const isRef = (c: RfqCand) => !!ref && c.rfqId === ref.rfqId && c.idx === ref.idx;
  return all
    .map((c, order) => ({ ...c, order, isRef: isRef(c) }))
    .sort((a, b) => Number(b.isRef) - Number(a.isRef) || b.score - a.score || a.order - b.order)
    .map(({ score: _s, order: _o, ...c }) => c);
}

/** Kunci "Pakai" yang disimpan di material prospek. */
export const rfqKeyOf = (c: Pick<RfqCand, 'rfqId' | 'idx'>) => `${c.rfqId || ''}:${c.idx ?? ''}`;

/**
 * Harga/kg untuk diisi dari jawaban RFQ: UOM KG dipakai apa adanya; UOM per
 * batang / pcs / lembar dibagi berat/pc. Hanya Rupiah.
 */
export function rfqHargaKg(item: Partial<RfqItem>, beratPc: number): number | null {
  if (!isIdrPriced(item)) return null;
  const uom = String(item.uom || 'KG').trim().toUpperCase();
  const harga = n(item.hargaPurchasing);
  if (uom === 'KG' || uom === '') return Math.round(harga);
  if (/^(PCS|PC|BTG|BATANG|LBR|LEMBAR|SHEET|UNIT|SET)$/.test(uom) && beratPc > 0) return Math.round(harga / beratPc);
  return null;
}
