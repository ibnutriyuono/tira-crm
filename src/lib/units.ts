/**
 * Unit usaha (badan usaha terpisah) — client-safe.
 *
 *   TS  = Tira Steel           (MS, SS, WP — lini yang sudah berjalan)
 *   TAS = Tira Andalan Steel   (fabrikasi, proyek)
 *   AA  = Alpha Austenite      (bronze & kawat las)
 *
 * Cabang memasarkan semua unit. Setiap prospek (dan RFQ / FUP A / persetujuan
 * turunannya) milik satu unit; sales memilihnya saat membuat prospek. Data
 * lama otomatis TS.
 *
 * Pimpinan unit memakai role yang sudah ada ditambah `unitUsaha` di akun:
 *   vp  tanpa unit = VP Steel (semua unit)   · vp  + TAS/AA = Direktur unit
 *   gm  tanpa unit = GM Tira Steel           · gm  + TAS/AA = GM unit
 *   purchasing tanpa unit = Purchasing TS    · purchasing + AA = Purchasing Alpha
 * Dengan begitu semua hak GM / VP yang sudah ada berlaku apa adanya, dan
 * cakupan datanya dibatasi ke unitnya (userUnits).
 */
export type UnitUsaha = 'TS' | 'TAS' | 'AA';

export const UNITS: UnitUsaha[] = ['TS', 'TAS', 'AA'];
export const DEFAULT_UNIT: UnitUsaha = 'TS';

export const UNIT_META: Record<UnitUsaha, { name: string; short: string; company: string; color: string; produk: string }> = {
  TS: { name: 'Tira Steel', short: 'TS', company: 'Tira Steel', color: '#1D4F91', produk: 'MS, SS, WP' },
  TAS: { name: 'Tira Andalan Steel', short: 'TAS', company: 'Tira Andalan Steel', color: '#A8561A', produk: 'Fabrikasi, proyek' },
  AA: { name: 'Alpha Austenite', short: 'AA', company: 'Alpha Austenite', color: '#6B4BA1', produk: 'Bronze & kawat las' },
};

export function asUnit(v: unknown): UnitUsaha | null {
  const s = String(v ?? '').trim().toUpperCase();
  return (UNITS as string[]).includes(s) ? (s as UnitUsaha) : null;
}

/** Unit sebuah baris data; kosong / tak dikenal = TS (data lama). */
export function unitOf(v: unknown): UnitUsaha {
  return asUnit(v) ?? DEFAULT_UNIT;
}

interface UnitUser {
  role: string;
  unitUsaha?: string | null;
}

/**
 * Unit yang datanya boleh dibaca user ini.
 *  - VP tanpa unit, Admin, dan role cabang (Sales, BM, Admin Sales, RM) serta
 *    Marketing: semua unit — cabang menjual semuanya.
 *  - VP / GM dengan unit (Direktur / GM unit): unitnya saja.
 *  - GM tanpa unit: Tira Steel.
 *  - GM Operation: TS + TAS (SCM bersama).
 *  - Purchasing: TS, atau AA bila akunnya Purchasing Alpha.
 *  - Estimator (purchasing05): TAS + item Line 05 di dokumen TS (diatur terpisah di scope dokumen).
 */
export function userUnits(user: UnitUser | null | undefined): UnitUsaha[] {
  if (!user) return [];
  const own = asUnit(user.unitUsaha);
  switch (user.role) {
    case 'vp':
      return own ? [own] : [...UNITS];
    case 'gm':
      return [own ?? 'TS'];
    case 'gmops':
      return ['TS', 'TAS'];
    case 'purchasing':
      return own === 'AA' ? ['AA'] : ['TS'];
    case 'purchasing05':
      return ['TS', 'TAS'];
    default:
      return [...UNITS];
  }
}

/**
 * Unit data SCM (vendor, stok, HPP gudang) yang boleh dibaca: Tira Steel dan
 * Tira Andalan Steel memakai SCM bersama (data bertanda TS); Alpha Austenite
 * terpisah penuh (AA).
 */
export function scmUnits(user: UnitUser | null | undefined): UnitUsaha[] {
  if (user?.role === 'purchasing05') return ['TS'];
  const set = new Set<UnitUsaha>(userUnits(user).map((u): UnitUsaha => (u === 'TAS' ? 'TS' : u)));
  return UNITS.filter((u) => set.has(u));
}

/** Unit SCM tempat data baru (vendor) dari user ini disimpan. */
export function scmUnitOfUser(user: UnitUser | null | undefined): UnitUsaha {
  return asUnit(user?.unitUsaha) === 'AA' ? 'AA' : 'TS';
}

/** True bila user dibatasi ke sebagian unit saja (perlu filter unit di query). */
export function isUnitRestricted(user: UnitUser | null | undefined): boolean {
  return userUnits(user).length < UNITS.length;
}

export function canSeeUnit(user: UnitUser | null | undefined, unit: unknown): boolean {
  return userUnits(user).includes(unitOf(unit));
}

/** VP Steel: VP tanpa unit — satu-satunya yang menyetujui harga di bawah HPP. */
export function isVpSteel(user: UnitUser | null | undefined): boolean {
  return !!user && user.role === 'vp' && !asUnit(user.unitUsaha);
}

/** Label jabatan, termasuk unitnya: "Direktur TAS", "GM AA", "Estimator", … */
export function roleLabelFor(role: string, unitUsaha: string | null | undefined, base: Record<string, string>): string {
  const u = asUnit(unitUsaha);
  if (role === 'vp') return u ? `Direktur ${u}` : base.vp || 'VP';
  if (role === 'gm') return u && u !== 'TS' ? `GM ${u}` : base.gm || 'GM';
  if (role === 'purchasing' && u === 'AA') return 'Purchasing AA';
  return base[role] || role;
}

/**
 * Pilihan role di form user. "direktur" dan "gmunit" adalah pilihan form saja —
 * disimpan sebagai vp / gm + unit.
 */
export function formRoleOf(role: string, unitUsaha: string | null | undefined): string {
  const u = asUnit(unitUsaha);
  if (role === 'vp' && u) return 'direktur';
  if (role === 'gm' && u && u !== 'TS') return 'gmunit';
  return role;
}

/** Kebalikan formRoleOf: { role, unitUsaha } yang disimpan. */
export function storedRoleOf(formRole: string, unit: unknown): { role: string; unitUsaha: UnitUsaha | null } {
  const u = asUnit(unit);
  if (formRole === 'direktur') return { role: 'vp', unitUsaha: u && u !== 'TS' ? u : 'TAS' };
  if (formRole === 'gmunit') return { role: 'gm', unitUsaha: u && u !== 'TS' ? u : 'TAS' };
  if (formRole === 'purchasing') return { role: 'purchasing', unitUsaha: u === 'AA' ? 'AA' : null };
  return { role: formRole, unitUsaha: null };
}

/** Unit yang dijual tiap cabang (Pengaturan Unit & Cabang). Cabang tanpa entri = semua unit. */
export type CabangUnits = Record<string, UnitUsaha[]>;

export function unitsForCabang(map: CabangUnits | null | undefined, cabang: string | null | undefined): UnitUsaha[] {
  const key = String(cabang ?? '').trim().toUpperCase();
  const list = key && map ? map[key] : undefined;
  return list && list.length ? UNITS.filter((u) => list.includes(u)) : [...UNITS];
}

export function normalizeCabangUnits(raw: unknown): CabangUnits {
  const out: CabangUnits = {};
  if (!raw || typeof raw !== 'object') return out;
  Object.entries(raw as Record<string, unknown>).forEach(([k, v]) => {
    const key = k.trim().toUpperCase();
    if (!key || key.length > 40) return;
    const list = Array.isArray(v) ? (v.map(asUnit).filter(Boolean) as UnitUsaha[]) : [];
    if (list.length) out[key] = UNITS.filter((u) => list.includes(u));
  });
  return out;
}
