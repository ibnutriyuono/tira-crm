/**
 * Persetujuan harga Surat Penawaran / FUP A / Kontrak bertingkat (client-safe).
 *
 * Dasar: margin = (harga jual − HPP) ÷ harga jual, per item. HPP dari jawaban
 * RFQ Purchasing, atau HPP stok gudang untuk barang stok (bila HPP tidak ada,
 * dianggap harga patokan × (1 − margin patokan)). Harga patokan yang dilihat
 * Sales = HPP ÷ (1 − margin patokan, default 35%).
 *
 * Margin item terendah menentukan siapa yang cukup menyetujui (sama untuk
 * ketiga unit usaha, penyetujunya menurut unit):
 *   ≥ marginSe (30%)   → tanpa persetujuan (SE; di atas 35% bebas)
 *   ≥ marginBm (25%)   → BM cabang (RM regional juga boleh)
 *   ≥ marginGm (15%)   → GM — TS: GM · TAS: GM TAS · AA: GM AA
 *   ≥ 0%               → TS: VP · TAS: Direktur TAS · AA: Direktur AA
 *   < 0% (di bawah HPP) → VP Steel
 * Angka tepat di batas ikut jenjang yang lebih rendah (tepat 15% → GM).
 * VP Steel boleh menyetujui semua jenjang di semua unit. Penyetuju tingkat
 * lebih tinggi selalu boleh menyetujui tingkat di bawahnya; pembuat surat yang
 * tingkatnya sudah cukup tidak perlu persetujuan.
 */
import type { OpsRules } from './ops-rules';
import { asUnit, unitOf } from './units';

export type MarginLevel = 'bm' | 'rm' | 'gm' | 'vp' | 'rugi';
export const MARGIN_LEVELS: MarginLevel[] = ['bm', 'rm', 'gm', 'vp', 'rugi'];
export const MARGIN_LEVEL_LABEL: Record<MarginLevel, string> = { bm: 'BM', rm: 'RM', gm: 'GM', vp: 'VP', rugi: 'VP' };

/** Label penyetuju menurut unit: "GM TAS", "Direktur AA", "VP (di bawah HPP)". */
export function marginLevelLabel(level: MarginLevel, unitUsaha?: unknown): string {
  const u = unitOf(unitUsaha);
  if (level === 'rugi') return 'VP (harga di bawah HPP)';
  if (level === 'vp') return u === 'TS' ? 'VP' : `Direktur ${u}`;
  if (level === 'gm') return u === 'TS' ? 'GM' : `GM ${u}`;
  return MARGIN_LEVEL_LABEL[level];
}

/**
 * Peringkat wewenang: Admin 6, VP Steel 5, Direktur unit 4, GM / GM unit 3,
 * RM 2, BM 1; role lain (Sales, Admin Sales, dll.) 0. Unit diperiksa terpisah
 * (canApproveUnit).
 */
export function marginRank(role: string | null | undefined, unitUsaha?: string | null): number {
  if (role === 'admin') return 6;
  if (role === 'vp') return asUnit(unitUsaha) ? 4 : 5;
  return role === 'gm' ? 3 : role === 'rm' ? 2 : role === 'bm' ? 1 : 0;
}
export const levelRank = (l: MarginLevel) => MARGIN_LEVELS.indexOf(l) + 1;

/** Penyetuju tingkat GM / Direktur hanya untuk unitnya; VP Steel, Admin, BM, RM semua unit. */
export function canApproveUnit(user: { role: string; unitUsaha?: string | null }, unitUsaha: unknown): boolean {
  const own = asUnit(user.unitUsaha);
  const u = unitOf(unitUsaha);
  if (user.role === 'gm') return (own ?? 'TS') === u;
  if (user.role === 'vp') return !own || own === u;
  return true;
}

/** Tingkat penyetuju untuk margin terendah (%); null = tidak perlu persetujuan. */
export function levelForMargin(margin: number, rules: Pick<OpsRules, 'marginSe' | 'marginBm' | 'marginGm'>): MarginLevel | null {
  const m = margin + 1e-9;
  if (m >= rules.marginSe) return null;
  if (m >= rules.marginBm) return 'bm';
  if (m >= rules.marginGm) return 'gm';
  if (m >= 0) return 'vp';
  return 'rugi';
}

export const asLevel = (v: unknown): MarginLevel => (MARGIN_LEVELS.includes(v as MarginLevel) ? (v as MarginLevel) : 'vp');

/**
 * Margin (%) dari diskon terhadap harga patokan, bila HPP tidak diketahui
 * (Kontrak Harga): HPP dianggap patokan × (1 − margin patokan), jadi
 * margin = 1 − (1 − patokan) ÷ (1 − diskon).
 */
export function marginFromDisc(discPct: number, patokanPct: number): number {
  const d = 1 - discPct / 100;
  if (d <= 0) return -100;
  return (1 - (1 - patokanPct / 100) / d) * 100;
}

/** Tingkat penyetuju dari diskon terhadap harga patokan (Kontrak Harga). */
export function levelForDisc(discPct: number | null, rules: Pick<OpsRules, 'marginSe' | 'marginBm' | 'marginGm' | 'stockMarginPct'>): MarginLevel | null {
  return discPct == null ? null : levelForMargin(marginFromDisc(discPct, rules.stockMarginPct), rules);
}
