/**
 * Batas waktu & margin yang dipakai pengingat / eskalasi otomatis Operation
 * dan persetujuan harga Surat Penawaran berbasis margin (SE / BM / GM / VP — lib/margin-tier.ts). Disimpan di tabel Setting (key "opsRules"),
 * diubah Admin di "Pengaturan Batas Waktu & Margin". Client-safe.
 */
export interface OpsRules {
  /** Target waktu jawab RFQ oleh Purchasing (hari) — tampil di Beranda GM Operation. */
  rfqTargetHari: number;
  /** RFQ belum dijawab lebih dari N hari → pengingat ke Purchasing. */
  rfqIngatHari: number;
  /** RFQ belum dijawab lebih dari N hari → eskalasi ke GM Operation. */
  rfqEskalasiHari: number;
  /** Barang lewat target kedatangan lebih dari N hari → GM Operation. */
  telatOpsHari: number;
  /** Barang lewat target kedatangan lebih dari N hari → VP. */
  telatVpHari: number;
  /** Margin minimum (harga jual − HPP) ÷ harga jual yang boleh dipakai Sales (SE) tanpa persetujuan (%). */
  marginSe: number;
  /** Margin minimum yang cukup disetujui BM cabang (%). */
  marginBm: number;
  /** Margin minimum yang cukup disetujui GM / GM unit (%); di bawahnya VP / Direktur unit, di bawah HPP VP Steel. */
  marginGm: number;
  /** Selisih DO terfaktur CRM vs Sales Dashboard Sage per cabang per bulan yang masih dianggap sama (Rupiah). */
  fakturSelisihRp: number;
  /** Lead Marketing belum ditunjuk Sales lebih dari N hari → pengingat BM. */
  leadTugasHari: number;
  /** Sales sudah ditunjuk tapi belum ada penawaran lebih dari N hari → pengingat Sales (tembusan BM). */
  leadPenawaranHari: number;
  /** Lead belum sampai penawaran lebih dari N hari sejak masuk → eskalasi RM + Marketing pembuatnya. */
  leadEskalasiHari: number;
  /** Saran harga jual dari stok gudang = HPP ÷ (1 − N%) — gross margin, sama seperti margin di jawaban RFQ. */
  stockMarginPct: number;
}

export const DEFAULT_OPS_RULES: OpsRules = {
  rfqTargetHari: 2,
  rfqIngatHari: 2,
  rfqEskalasiHari: 3,
  telatOpsHari: 7,
  telatVpHari: 14,
  marginSe: 30,
  marginBm: 25,
  marginGm: 15,
  fakturSelisihRp: 1000000,
  leadTugasHari: 1,
  leadPenawaranHari: 3,
  leadEskalasiHari: 5,
  stockMarginPct: 35,
};

export const OPS_RULE_FIELDS: { key: keyof OpsRules; label: string; unit: string; hint: string; min: number; max: number }[] = [
  { key: 'rfqTargetHari', label: 'Target waktu jawab RFQ', unit: 'hari', hint: 'Patokan kinerja Purchasing di Beranda GM Operation.', min: 1, max: 30 },
  { key: 'rfqIngatHari', label: 'Pengingat RFQ belum dijawab', unit: 'hari', hint: 'Lewat batas ini Purchasing diberi pengingat.', min: 1, max: 30 },
  { key: 'rfqEskalasiHari', label: 'Eskalasi RFQ ke GM Operation', unit: 'hari', hint: 'Lewat batas ini GM Operation diberi tahu.', min: 1, max: 60 },
  { key: 'telatOpsHari', label: 'Barang telat → GM Operation', unit: 'hari', hint: 'Hari lewat target kedatangan (PO Indent).', min: 1, max: 90 },
  { key: 'telatVpHari', label: 'Barang telat → VP', unit: 'hari', hint: 'Hari lewat target kedatangan (PO Indent).', min: 1, max: 180 },
  { key: 'leadTugasHari', label: 'Lead belum ditunjuk Sales → BM', unit: 'hari', hint: 'Lead dari Marketing tanpa Sales lewat batas ini: BM diingatkan.', min: 1, max: 30 },
  { key: 'leadPenawaranHari', label: 'Lead belum ada penawaran → Sales', unit: 'hari', hint: 'Sejak Sales ditunjuk; BM ikut diberi tahu.', min: 1, max: 30 },
  { key: 'leadEskalasiHari', label: 'Eskalasi lead ke RM', unit: 'hari', hint: 'Sejak lead masuk belum sampai penawaran: RM & Marketing pembuatnya diberi tahu.', min: 1, max: 60 },
  { key: 'marginSe', label: 'Margin minimum Sales (SE) tanpa persetujuan', unit: '%', hint: 'Margin = (harga jual − HPP) ÷ harga jual. Item dengan margin sebesar ini atau lebih langsung bisa dikirim.', min: 0, max: 90 },
  { key: 'marginBm', label: 'Margin minimum persetujuan BM', unit: '%', hint: 'Margin sampai batas ini cukup disetujui BM cabang.', min: 0, max: 90 },
  { key: 'marginGm', label: 'Margin minimum persetujuan GM', unit: '%', hint: 'Sampai batas ini cukup GM (TS) / GM TAS / GM AA. Di bawahnya VP (TS) / Direktur unit; di bawah HPP VP Steel.', min: 0, max: 90 },
  { key: 'fakturSelisihRp', label: 'Toleransi selisih faktur vs Sales Dashboard', unit: 'Rp', hint: 'Per cabang per bulan: selisih DO terfaktur CRM dengan file Sales Dashboard (Sage) di atas angka ini dinotifikasikan ke Admin Sales & BM cabang.', min: 0, max: 1000000000 },
  { key: 'stockMarginPct', label: 'Margin harga patokan', unit: '%', hint: 'Harga patokan = HPP ÷ (1 − margin), untuk barang stok dan isian awal harga jual jawaban RFQ; 35% → HPP ÷ 0,65. Tampil ke Sales tanpa angka HPP.', min: 0, max: 90 },
];

export function normalizeOpsRules(raw: unknown): OpsRules {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_OPS_RULES };
  OPS_RULE_FIELDS.forEach((f) => {
    const v = Number(src[f.key]);
    if (Number.isFinite(v) && v >= f.min && v <= f.max) out[f.key] = Math.round(v * 10) / 10;
  });
  // Eskalasi tidak boleh lebih cepat dari pengingat / tingkat sebelumnya.
  if (out.rfqEskalasiHari < out.rfqIngatHari) out.rfqEskalasiHari = out.rfqIngatHari;
  if (out.telatVpHari < out.telatOpsHari) out.telatVpHari = out.telatOpsHari;
  if (out.leadEskalasiHari < out.leadTugasHari) out.leadEskalasiHari = out.leadTugasHari;
  // Batas margin turun bertingkat: SE ≥ BM ≥ GM.
  if (out.marginBm > out.marginSe) out.marginBm = out.marginSe;
  if (out.marginGm > out.marginBm) out.marginGm = out.marginBm;
  return out;
}
