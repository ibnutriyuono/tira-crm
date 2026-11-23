import { cabangRegMap } from './auth';
import { FUPB_CREATE_ROLES, FUPB_PURCH_ROLES, fupbTotals, type FupbItem, type FupbRow, type FupbStatus } from './fupb';
import { prisma } from './prisma';
import type { SafeUser } from './types';

const up = (s: string | null | undefined) => (s || '').trim().toUpperCase();

export const isFupbPurch = (u: SafeUser) => FUPB_PURCH_ROLES.includes(u.role);
export const canCreateFupb = (u: SafeUser) => FUPB_CREATE_ROLES.includes(u.role);

/**
 * Siapa melihat FUP B mana: Sales → yang ia buat / ajukan; BM & Admin Sales →
 * cabangnya; RM → regionalnya; GM / VP / Purchasing / GM Operation / Admin →
 * semua. Role lain (PIC Line 05, Marketing) tidak.
 */
export async function fupbScopeWhere(user: SafeUser): Promise<Record<string, unknown>> {
  if (['gm', 'vp', 'admin', 'purchasing', 'gmops'].includes(user.role)) return {};
  if (user.role === 'sales') {
    return { OR: [{ createdById: user.id }, { pengaju: { equals: user.name, mode: 'insensitive' } }] };
  }
  if (user.role === 'bm' || user.role === 'salesadmin') return { cabang: { equals: user.cabang || '__none__', mode: 'insensitive' } };
  if (user.role === 'rm') {
    const map = await cabangRegMap();
    const mine = Object.keys(map).filter((c) => map[c] === (user.reg ?? -1));
    return { OR: [{ reg: user.reg ?? -1 }, { cabang: { in: mine, mode: 'insensitive' } }] };
  }
  return { id: '__none__' };
}

/** Pengaju / cabangnya boleh mengubah selama belum diproses. */
export function canEditFupb(user: SafeUser, f: { createdById: string; cabang: string; status: string }): boolean {
  if (!['diajukan', 'diterima'].includes(f.status)) return false;
  if (user.role === 'admin' || f.createdById === user.id) return true;
  if ((user.role === 'bm' || user.role === 'salesadmin') && up(user.cabang) === up(f.cabang)) return true;
  return false;
}

export async function nextFupbNo(cabang: string, tgl: string): Promise<string> {
  const year = /^\d{4}/.test(tgl) ? tgl.slice(0, 4) : String(new Date().getFullYear());
  const prefix = `FUPB/${up(cabang) || 'XX'}/${year}/`;
  const rows = await prisma.fupb.findMany({ where: { noFupb: { startsWith: prefix } }, select: { noFupb: true } });
  const max = rows.reduce((m, r) => Math.max(m, Number(r.noFupb.slice(prefix.length)) || 0), 0);
  return `${prefix}${String(max + 1).padStart(3, '0')}`;
}

const numOr0 = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Bersihkan item kiriman form; baris tanpa uraian / qty dibuang. */
export function cleanItems(raw: unknown): FupbItem[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Record<string, unknown>[])
    .map((r) => {
      const dim: Record<string, string> = {};
      if (r.dim && typeof r.dim === 'object') Object.entries(r.dim as Record<string, unknown>).forEach(([k, v]) => String(v ?? '').trim() && (dim[k] = String(v).trim().slice(0, 20)));
      const est = String(r.estimasi || '');
      return {
        ...(r as object),
        line: String(r.line || '').slice(0, 60),
        uraian: String(r.uraian || '').trim().slice(0, 300),
        grade: String(r.grade || '').trim().slice(0, 60),
        bentuk: String(r.bentuk || '').slice(0, 30),
        dim,
        qty: numOr0(r.qty),
        beratPc: numOr0(r.beratPc),
        hargaKg: numOr0(r.hargaKg),
        harga: numOr0(r.harga),
        estimasi: /^\d{4}-\d{2}-\d{2}$/.test(est) ? est : '',
        stokItemNo: String(r.stokItemNo || '').slice(0, 60) || undefined,
      } as FupbItem;
    })
    .filter((it) => it.uraian && it.qty > 0);
}

export function toFupbRow(f: {
  id: string; noFupb: string; tglFupb: string; cabang: string; reg: number | null; pengaju: string; customer: string | null; kontrakId: string | null; kontrakNomor: string | null;
  items: unknown; totalBerat: number; totalHarga: number; estimasi: string | null; catatan: string | null; status: string; purchNote: string | null; history: unknown;
  createdById: string; createdBy: string; createdAt: Date; updatedAt: Date;
}): FupbRow {
  return {
    ...f,
    items: (f.items as FupbItem[]) || [],
    status: f.status as FupbStatus,
    history: (f.history as FupbRow['history']) || [],
    createdAt: f.createdAt.toISOString(),
    updatedAt: f.updatedAt.toISOString(),
  };
}

export function totalsOf(items: FupbItem[]) {
  const t = fupbTotals(items);
  return { totalBerat: t.berat, totalHarga: t.harga, estimasi: t.estimasi };
}

/** Penerima notifikasi FUP B baru: Purchasing + GM Operation (IPC). */
export async function purchRecipients(): Promise<string[]> {
  const rows = await prisma.user.findMany({ where: { role: { in: ['purchasing', 'gmops'] }, pausedAt: null }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** Penerima kabar status: pembuat + BM & Admin Sales cabang. */
export async function ownerRecipients(f: { createdById: string; cabang: string }): Promise<string[]> {
  const rows = await prisma.user.findMany({ where: { role: { in: ['bm', 'salesadmin'] }, cabang: { equals: f.cabang, mode: 'insensitive' }, pausedAt: null }, select: { id: true } });
  return Array.from(new Set([f.createdById, ...rows.map((r) => r.id)]));
}
