/**
 * Sales Dashboard (Sage, sheet "Budget Vs Actual") vs DO terfaktur di CRM —
 * client-safe.
 *
 * File Sales Dashboard diunggah Admin seperti data stok; setiap unggahan
 * menimpa yang lama. Yang disimpan hanya penjualan (SALES) per cabang per
 * bulan dan budget — kolom HPP & margin di file sengaja tidak disimpan
 * (rahasia dari Sales / Admin Sales / BM).
 *
 * Pembanding di CRM = DO terfaktur unit Tira Steel (status 5, terfaktur),
 * nilai prospek, dibukukan di bulan Tanggal Faktur (omzetPeriode) — sama dengan
 * "Pencapaian" di Analisa Eksekutif > Target. Bulan berjalan dihitung sampai
 * tanggal file (asOf). Selisih lebih dari batas toleransi (Batas Waktu &
 * Margin › Toleransi selisih faktur) ditandai dan dinotifikasikan.
 */
import { cabangKey } from './constants';
import { omzetPeriode } from './faktur';
import { num } from './format';
import { unitOf } from './units';

export interface SalesDashboardBranch {
  /** Kode cabang CRM (MDN, DKI, …). */
  cabang: string;
  /** Nama cabang di file (Medan, Jakarta, …). */
  name: string;
  /** Penjualan per bulan "YYYY-MM" (Rupiah). */
  months: Record<string, number>;
  /** Total penjualan YTD & budget setahun di file. */
  sales: number;
  budget: number;
}

export interface SalesDashboardData {
  fileName: string | null;
  uploadedAt: string | null;
  uploadedBy: string | null;
  /** Tanggal data di file (PERIOD YTD), YYYY-MM-DD. */
  asOf: string | null;
  year: string | null;
  branches: SalesDashboardBranch[];
  /** Nama cabang di file yang tidak dikenali (tidak dibandingkan). */
  unknown: string[];
}

export const EMPTY_SALES_DASHBOARD: SalesDashboardData = { fileName: null, uploadedAt: null, uploadedBy: null, asOf: null, year: null, branches: [], unknown: [] };

export interface FakturCell {
  cabang: string;
  periode: string;
  sage: number;
  crm: number;
  /** CRM − Sales Dashboard. */
  diff: number;
  mismatch: boolean;
  /** Jumlah DO terfaktur CRM di sel ini. */
  count: number;
}

export interface FakturCompare {
  periodes: string[];
  cells: FakturCell[];
  mismatches: FakturCell[];
}

interface DoLike {
  status?: number | string | null;
  terfaktur?: boolean;
  tglFaktur?: string | null;
  tglDelivery?: string | null;
  tglPO?: string | null;
  cabang?: string | null;
  value?: number | string | null;
  unitUsaha?: string | null;
}

/**
 * Bandingkan Sales Dashboard dengan DO terfaktur CRM per cabang per bulan.
 * `cabangs` (opsional) membatasi cabang yang dibandingkan (cakupan user).
 */
export function compareFaktur(data: SalesDashboardData, dos: DoLike[], tolerance: number, cabangs?: string[]): FakturCompare {
  const asOf = data.asOf || '';
  const asOfP = asOf.slice(0, 7);
  const allP = new Set<string>();
  data.branches.forEach((b) => Object.keys(b.months).forEach((p) => allP.add(p)));
  const periodes = Array.from(allP)
    .filter((p) => !asOfP || p <= asOfP)
    .sort();
  const inP = new Set(periodes);
  const only = cabangs ? new Set(cabangs.map(cabangKey)) : null;

  const crm = new Map<string, { v: number; n: number }>();
  dos.forEach((p) => {
    if (num(p.status) !== 5 || !p.terfaktur || unitOf(p.unitUsaha) !== 'TS') return;
    const per = omzetPeriode(p);
    if (!inP.has(per)) return;
    // Bulan berjalan: hanya faktur sampai tanggal file.
    if (per === asOfP && asOf && p.tglFaktur && p.tglFaktur.slice(0, 10) > asOf) return;
    const k = `${cabangKey(p.cabang)}|${per}`;
    const cur = crm.get(k) || { v: 0, n: 0 };
    cur.v += num(p.value);
    cur.n += 1;
    crm.set(k, cur);
  });

  const cells: FakturCell[] = [];
  data.branches.forEach((b) => {
    if (only && !only.has(b.cabang)) return;
    periodes.forEach((per) => {
      const sage = Math.round(num(b.months[per]));
      const c = crm.get(`${b.cabang}|${per}`) || { v: 0, n: 0 };
      const crmV = Math.round(c.v);
      const diff = crmV - sage;
      cells.push({ cabang: b.cabang, periode: per, sage, crm: crmV, diff, mismatch: Math.abs(diff) > Math.max(0, tolerance), count: c.n });
    });
  });
  return { periodes, cells, mismatches: cells.filter((c) => c.mismatch) };
}

const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
export function periodeShort(p: string): string {
  const m = Number(p.slice(5, 7));
  return m >= 1 && m <= 12 ? `${BULAN[m - 1]} ${p.slice(0, 4)}` : p;
}

export function rpShortJt(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${(a / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 2 })} M` : `${(a / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`;
  return `${v < 0 ? '−' : ''}Rp ${s}`;
}
