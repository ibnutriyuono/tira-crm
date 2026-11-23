/**
 * FUP B — usulan pembelian dari cabang ke Purchasing / IPC.
 *
 * Diisi Sales / Admin Sales / BM (dan pimpinan): cabang, nama yang mengajukan,
 * customer (opsional), kontrak (opsional), daftar material — grade + bentuk +
 * dimensi diambil dari stok gudang atau diketik manual, berat dihitung
 * otomatis dari ukuran — dengan qty, harga/kg, total dan estimasi kebutuhan.
 * Purchasing / IPC (GM Operation) menerima, memproses (pesan ke vendor) dan
 * menyelesaikan atau menolak dengan catatan.
 *
 * Client-safe.
 */

export type FupbStatus = 'diajukan' | 'diterima' | 'diproses' | 'selesai' | 'ditolak' | 'dibatalkan';

export const FUPB_STATUS: Record<FupbStatus, { label: string; tone: string; hint: string }> = {
  diajukan: { label: 'Diajukan', tone: 'blue', hint: 'menunggu Purchasing / IPC' },
  diterima: { label: 'Diterima', tone: 'amber', hint: 'sedang dikaji Purchasing / IPC' },
  diproses: { label: 'Diproses', tone: 'amber', hint: 'dipesan ke vendor / mill' },
  selesai: { label: 'Selesai', tone: 'green', hint: 'barang sudah datang / usulan terpenuhi' },
  ditolak: { label: 'Ditolak', tone: 'rust', hint: 'tidak dibeli — lihat catatan' },
  dibatalkan: { label: 'Dibatalkan', tone: 'slate', hint: 'ditarik oleh pengaju' },
};
export const FUPB_STATUS_KEYS = Object.keys(FUPB_STATUS) as FupbStatus[];
export const FUPB_OPEN: FupbStatus[] = ['diajukan', 'diterima', 'diproses'];

/** Aksi Purchasing / IPC dan pengaju, beserta status asal yang boleh. */
export const FUPB_ACTIONS: Record<string, { label: string; to: FupbStatus; from: FupbStatus[]; side: 'purch' | 'owner'; needNote?: boolean }> = {
  terima: { label: 'Terima', to: 'diterima', from: ['diajukan'], side: 'purch' },
  proses: { label: 'Proses / pesan', to: 'diproses', from: ['diajukan', 'diterima'], side: 'purch' },
  selesai: { label: 'Selesai', to: 'selesai', from: ['diterima', 'diproses'], side: 'purch' },
  tolak: { label: 'Tolak', to: 'ditolak', from: ['diajukan', 'diterima', 'diproses'], side: 'purch', needNote: true },
  batal: { label: 'Batalkan', to: 'dibatalkan', from: ['diajukan', 'diterima'], side: 'owner', needNote: true },
  buka: { label: 'Buka lagi', to: 'diterima', from: ['ditolak', 'selesai'], side: 'purch' },
};

/** Role yang memproses FUP B (Purchasing / IPC). GM Operation membawahi Purchasing & IPC. */
export const FUPB_PURCH_ROLES = ['purchasing', 'gmops', 'admin'];
/** Role yang boleh membuat FUP B. */
export const FUPB_CREATE_ROLES = ['sales', 'salesadmin', 'bm', 'rm', 'gm', 'vp', 'admin'];

export interface FupbItem {
  line?: string;
  uraian: string;
  grade?: string;
  bentuk?: string;
  dim?: Record<string, string>;
  qty: number;
  beratPc: number;
  hargaKg: number;
  harga?: number;
  /** YYYY-MM-DD */
  estimasi?: string;
  /** Item No stok gudang yang dijadikan acuan (bila dipilih dari stok). */
  stokItemNo?: string;
  [k: string]: unknown;
}

export interface FupbHistory {
  at: string;
  by: string;
  status: FupbStatus | 'dibuat' | 'diubah';
  note?: string;
}

export interface FupbRow {
  id: string;
  noFupb: string;
  tglFupb: string;
  cabang: string;
  reg: number | null;
  pengaju: string;
  customer: string | null;
  kontrakId: string | null;
  kontrakNomor: string | null;
  items: FupbItem[];
  totalBerat: number;
  totalHarga: number;
  estimasi: string | null;
  catatan: string | null;
  status: FupbStatus;
  purchNote: string | null;
  history: FupbHistory[];
  createdById: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export const itemBerat = (it: Pick<FupbItem, 'qty' | 'beratPc'>) => (Number(it.qty) || 0) * (Number(it.beratPc) || 0);
export const itemTotal = (it: Pick<FupbItem, 'qty' | 'beratPc' | 'hargaKg' | 'harga'>) => {
  const kg = itemBerat(it);
  return kg > 0 && Number(it.hargaKg) > 0 ? kg * Number(it.hargaKg) : (Number(it.qty) || 0) * (Number(it.harga) || 0);
};
export function fupbTotals(items: FupbItem[]): { berat: number; harga: number; estimasi: string | null } {
  const dates = items.map((i) => i.estimasi || '').filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return {
    berat: Math.round(items.reduce((s, i) => s + itemBerat(i), 0) * 100) / 100,
    harga: Math.round(items.reduce((s, i) => s + itemTotal(i), 0)),
    estimasi: dates[0] || null,
  };
}

/** Hari menuju estimasi kebutuhan (negatif = lewat). */
export function daysTo(date: string | null, today: string): number | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
  return Math.round((Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) - Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10))) / 86400000);
}

export interface FupbRekapCabang {
  cabang: string;
  usulan: number;
  diajukan: number;
  diterima: number;
  diproses: number;
  selesai: number;
  ditolak: number;
  dibatalkan: number;
  /** Usulan terbuka yang estimasi kebutuhannya sudah lewat. */
  lewat: number;
  /** Usulan terbuka yang estimasi kebutuhannya ≤ 14 hari lagi. */
  dekat: number;
  kg: number;
  rp: number;
  /** Estimasi kebutuhan paling awal dari usulan terbuka. */
  estimasi: string | null;
}

/** Rekap FUP B per cabang (urut total kg terbesar). */
export function fupbRekapCabang(rows: FupbRow[], today: string): FupbRekapCabang[] {
  const m = new Map<string, FupbRekapCabang>();
  for (const r of rows) {
    const c = m.get(r.cabang) || { cabang: r.cabang, usulan: 0, diajukan: 0, diterima: 0, diproses: 0, selesai: 0, ditolak: 0, dibatalkan: 0, lewat: 0, dekat: 0, kg: 0, rp: 0, estimasi: null };
    c.usulan += 1;
    c[r.status] += 1;
    c.kg += r.totalBerat;
    c.rp += r.totalHarga;
    if (FUPB_OPEN.includes(r.status)) {
      const d = daysTo(r.estimasi, today);
      if (d != null && d < 0) c.lewat += 1;
      else if (d != null && d <= 14) c.dekat += 1;
      if (r.estimasi && (!c.estimasi || r.estimasi < c.estimasi)) c.estimasi = r.estimasi;
    }
    m.set(r.cabang, c);
  }
  return [...m.values()].sort((a, b) => b.kg - a.kg || a.cabang.localeCompare(b.cabang));
}

export interface FupbRekapGrade {
  key: string;
  grade: string;
  bentuk: string;
  usulan: number;
  cabang: string[];
  pcs: number;
  kg: number;
  rp: number;
  estimasi: string | null;
  /** Ukuran terbanyak (uraian → kg), maks. 4. */
  ukuran: { uraian: string; kg: number }[];
}

/** Rekap material yang diusulkan per grade + bentuk (urut total kg terbesar). */
export function fupbRekapGrade(rows: FupbRow[]): FupbRekapGrade[] {
  const m = new Map<string, FupbRekapGrade & { ids: Set<string>; uk: Map<string, number> }>();
  for (const r of rows) {
    for (const it of r.items) {
      const grade = String(it.grade || '').trim().toUpperCase() || '(tanpa grade)';
      const bentuk = String(it.bentuk || '').trim() || '-';
      const key = `${grade}|${bentuk}`;
      const g = m.get(key) || { key, grade, bentuk, usulan: 0, cabang: [], pcs: 0, kg: 0, rp: 0, estimasi: null, ukuran: [], ids: new Set<string>(), uk: new Map<string, number>() };
      g.ids.add(r.id);
      if (!g.cabang.includes(r.cabang)) g.cabang.push(r.cabang);
      const kg = itemBerat(it);
      g.pcs += Number(it.qty) || 0;
      g.kg += kg;
      g.rp += itemTotal(it);
      const est = it.estimasi || r.estimasi || '';
      if (est && (!g.estimasi || est < g.estimasi)) g.estimasi = est;
      g.uk.set(it.uraian, (g.uk.get(it.uraian) || 0) + kg);
      m.set(key, g);
    }
  }
  return [...m.values()]
    .map(({ ids, uk, ...g }) => ({
      ...g,
      usulan: ids.size,
      cabang: g.cabang.sort(),
      ukuran: [...uk.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([uraian, kg]) => ({ uraian, kg })),
    }))
    .sort((a, b) => b.kg - a.kg || a.key.localeCompare(b.key));
}

export interface FupbRekapMaterial {
  key: string;
  uraian: string;
  grade: string;
  bentuk: string;
  dim: Record<string, string>;
  usulan: number;
  /** Berat per cabang peminta. */
  perCabang: { cabang: string; kg: number }[];
  pcs: number;
  kg: number;
  rp: number;
  estimasi: string | null;
  noFupb: string[];
}

const DIM_KEYS = ['tebal', 'lebar', 'panjang', 'dia', 'od', 'sisi', 'wt'];
const normDim = (v: unknown) => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? String(Math.round(n * 100) / 100) : '';
};

/**
 * Rekap kebutuhan per material persis (grade + bentuk + ukuran) dari semua FUP B:
 * dasar Purchasing / IPC untuk melihat total yang diminta semua cabang sebelum
 * dibandingkan dengan stok. Item tanpa ukuran dikelompokkan per uraian.
 */
export function fupbRekapMaterial(rows: FupbRow[]): FupbRekapMaterial[] {
  const m = new Map<string, FupbRekapMaterial & { ids: Set<string>; cab: Map<string, number> }>();
  for (const r of rows) {
    for (const it of r.items) {
      const grade = String(it.grade || '').trim().toUpperCase();
      const bentuk = String(it.bentuk || '').trim();
      const dim: Record<string, string> = {};
      for (const k of DIM_KEYS) {
        const v = normDim((it.dim as Record<string, unknown> | undefined)?.[k]);
        if (v) dim[k] = v;
      }
      const dimKey = DIM_KEYS.map((k) => dim[k] || '').join('x');
      const key = grade && dimKey.replace(/x/g, '') ? `${grade.replace(/[\s-]+/g, '')}|${bentuk}|${dimKey}` : `U|${it.uraian.trim().toUpperCase()}`;
      const g = m.get(key) || { key, uraian: it.uraian, grade, bentuk, dim, usulan: 0, perCabang: [], pcs: 0, kg: 0, rp: 0, estimasi: null, noFupb: [], ids: new Set<string>(), cab: new Map<string, number>() };
      const kg = itemBerat(it);
      g.ids.add(r.id);
      if (!g.noFupb.includes(r.noFupb)) g.noFupb.push(r.noFupb);
      g.cab.set(r.cabang, (g.cab.get(r.cabang) || 0) + kg);
      g.pcs += Number(it.qty) || 0;
      g.kg += kg;
      g.rp += itemTotal(it);
      const est = it.estimasi || r.estimasi || '';
      if (est && (!g.estimasi || est < g.estimasi)) g.estimasi = est;
      m.set(key, g);
    }
  }
  return [...m.values()].map(({ ids, cab, ...g }) => ({
    ...g,
    usulan: ids.size,
    perCabang: [...cab.entries()].sort((a, b) => b[1] - a[1]).map(([cabang, kg]) => ({ cabang, kg })),
  }));
}
