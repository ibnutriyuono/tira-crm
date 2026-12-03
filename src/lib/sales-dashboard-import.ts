import { CABANG_LIST, cabangKey } from './constants';
import type { SalesDashboardBranch } from './sales-dashboard';

/**
 * Baca file "Sales Dashboard" Sage (sheet "Budget Vs Actual"): blok BRANCH
 * paling atas — baris cabang (REGION & Grand Total dilewati), kolom SALES,
 * BUDGET SALES, dan kolom bulan yang judul di atasnya "YYYY-M". Blok SALESMAN
 * di bawahnya diabaikan. HPP & margin tidak dibaca.
 */
export interface SalesDashboardParse {
  asOf: string | null;
  year: string | null;
  branches: SalesDashboardBranch[];
  unknown: string[];
  sheet: string;
}

const s = (v: unknown) => String(v ?? '').trim();
const n = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const x = parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(x) ? x : 0;
};
const ymd = (v: unknown): string | null => {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return new Date(v.getTime() + 7 * 3600000).toISOString().slice(0, 10);
  const m = String(v ?? '').match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : null;
};

export async function parseSalesDashboard(buf: Buffer): Promise<SalesDashboardParse> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
  const names = [...wb.SheetNames].sort((a, b) => Number(/budget\s*vs\s*actual/i.test(b)) - Number(/budget\s*vs\s*actual/i.test(a)));
  for (const name of names) {
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: null });
    const hi = aoa.findIndex((r) => Array.isArray(r) && r.some((c) => /^branch$/i.test(s(c))) && r.some((c) => /^sales$/i.test(s(c))));
    if (hi < 1) continue;
    const head = (aoa[hi] as unknown[]).map(s);
    const cBranch = head.findIndex((h) => /^branch$/i.test(h));
    const cSales = head.findIndex((h) => /^sales$/i.test(h));
    const cBudget = head.findIndex((h) => /^budget/i.test(h));
    // Judul bulan "2026-1" … "2026-12" di baris tepat di atas judul kolom.
    const perRow = (aoa[hi - 1] || []) as unknown[];
    const monthCols: { col: number; periode: string }[] = [];
    perRow.forEach((c, i) => {
      const m = s(c).match(/^(\d{4})-(\d{1,2})$/);
      if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) monthCols.push({ col: i, periode: `${m[1]}-${m[2].padStart(2, '0')}` });
    });
    if (!monthCols.length) continue;
    // Tanggal data: sel setelah "PERIOD YTD".
    let asOf: string | null = null;
    for (const r of aoa.slice(0, hi)) {
      if (!Array.isArray(r)) continue;
      const i = r.findIndex((c) => /period\s*ytd/i.test(s(c)));
      if (i >= 0) {
        asOf = r.slice(i + 1).map(ymd).find(Boolean) || null;
        break;
      }
    }
    const branches: SalesDashboardBranch[] = [];
    const unknown: string[] = [];
    for (const r of aoa.slice(hi + 1)) {
      if (!Array.isArray(r)) continue;
      const label = s(r[cBranch]);
      if (!label) continue;
      if (/^grand\s*total/i.test(label) || /^salesman$/i.test(label)) break;
      if (/^region/i.test(label)) continue;
      const code = cabangKey(label);
      if (!CABANG_LIST.includes(code)) {
        unknown.push(label);
        continue;
      }
      const months: Record<string, number> = {};
      monthCols.forEach(({ col, periode }) => (months[periode] = n(r[col])));
      branches.push({ cabang: code, name: label, months, sales: n(r[cSales]), budget: cBudget >= 0 ? n(r[cBudget]) : 0 });
    }
    if (!branches.length) continue;
    return { asOf, year: monthCols[0].periode.slice(0, 4), branches, unknown, sheet: name };
  }
  throw new Error('Sheet "Budget Vs Actual" dengan kolom BRANCH, SALES dan bulan (YYYY-M) tidak ditemukan.');
}
