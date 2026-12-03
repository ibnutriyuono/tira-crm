import { prisma } from './prisma';
import type { SafeUser } from './types';
import { normalizeCabangUnits, unitOf, unitsForCabang, userUnits, type CabangUnits, type UnitUsaha } from './units';

/** Setting key: unit usaha yang dijual tiap cabang (Pengaturan Unit & Cabang). */
export const CABANG_UNITS_KEY = 'cabangUnits';

export async function getCabangUnits(): Promise<CabangUnits> {
  const row = await prisma.setting.findUnique({ where: { key: CABANG_UNITS_KEY } });
  return normalizeCabangUnits(row?.value);
}

/** Pengaturan unit & cabang: Admin dan VP Steel. */
export function canManageUnits(user: SafeUser): boolean {
  return user.role === 'admin' || (user.role === 'vp' && !user.unitUsaha);
}

/**
 * Unit usaha prospek dari isi form. Kosong saat membuat = TS (impor / klien
 * lama); saat mengubah, kosong = tetap. Unit harus termasuk unit yang dicakup
 * user (GM = TS, Direktur / GM unit = unitnya) dan dijual cabang prospek.
 */
export async function resolveProspectUnit(user: SafeUser, raw: unknown, cabang: string | null | undefined, existing?: string | null): Promise<{ unit: UnitUsaha } | { error: string }> {
  const given = raw !== undefined && raw !== null && String(raw).trim() !== '';
  const unit = given ? unitOf(raw) : existing ? unitOf(existing) : 'TS';
  if (given && unit !== unitOf(existing) && !userUnits(user).includes(unit)) return { error: `Akun Anda tidak mencakup unit ${unit}.` };
  if (given && unit !== unitOf(existing)) {
    const allowed = unitsForCabang(await getCabangUnits(), cabang);
    if (!allowed.includes(unit)) return { error: `Cabang ${cabang || '-'} tidak menjual unit ${unit} (Pengaturan Unit & Cabang).` };
  }
  return { unit };
}
