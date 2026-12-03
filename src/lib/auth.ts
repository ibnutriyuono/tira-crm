import { SignJWT, jwtVerify } from 'jose';
import { canEditSalesPlanFor } from './sales-plan-view';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { itemsHaveLine } from './doc-lines';
import { prisma } from './prisma';
import { activityOwner } from './sales-activity';
import type { SafeUser } from './types';
import { isBranchRole, isGmLevel, isOpsLead } from './roles';
import { isUnitRestricted, unitOf, userUnits } from './units';

export const SESSION_COOKIE = 'crm_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

function secretKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  return new TextEncoder().encode(secret);
}

export async function signSessionToken(userId: string): Promise<string> {
  return new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secretKey());
}

async function verifySessionToken(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey());
    return typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

export function toSafeUser(u: { id: string; username: string; name: string; role: string; customRole?: string | null; se: string | null; cabang: string | null; reg: number | null; unitUsaha?: string | null; email?: string | null; mustChangePassword?: boolean; signatureAt?: Date | null; pausedAt?: Date | null; pausedReason?: string | null; pausedBy?: string | null }): SafeUser {
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role as SafeUser['role'],
    customRole: u.customRole ?? null,
    se: u.se,
    cabang: u.cabang,
    reg: u.reg,
    unitUsaha: u.unitUsaha ?? null,
    email: u.email ?? null,
    mustChangePassword: !!u.mustChangePassword,
    signatureAt: u.signatureAt ? u.signatureAt.toISOString() : null,
    pausedAt: u.pausedAt ? u.pausedAt.toISOString() : null,
    pausedReason: u.pausedReason ?? null,
    pausedBy: u.pausedBy ?? null,
  };
}

export const PAUSED_MESSAGE = 'Akun Anda sedang dijeda oleh Admin. Hubungi Admin untuk mengaktifkannya kembali.';

/**
 * Sesi dari cookie: `paused` = token sah tetapi akunnya dijeda Admin —
 * diperlakukan seperti tidak login (requireUser menolak & menghapus cookie).
 */
export async function getSession(): Promise<{ user: SafeUser | null; paused: boolean }> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return { user: null, paused: false };
  const userId = await verifySessionToken(token);
  if (!userId) return { user: null, paused: false };
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return { user: null, paused: false };
  if (user.pausedAt) return { user: null, paused: true };
  return { user: toSafeUser(user), paused: false };
}

/** Server Component / Route Handler helper: reads the session cookie via next/headers. */
export async function getCurrentUser(): Promise<SafeUser | null> {
  return (await getSession()).user;
}

/** Middleware helper: reads the session cookie straight off the NextRequest. */
export async function getUserIdFromRequest(req: NextRequest): Promise<string | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

// Secure cookies are silently dropped by browsers over plain HTTP (e.g.
// serving straight off an IP:port without TLS in front) — deliberately not
// tied to NODE_ENV. Set COOKIE_SECURE=false in .env for any deployment
// that isn't behind TLS; defaults to secure (true) otherwise.
const cookieSecure = process.env.COOKIE_SECURE !== 'false';

export const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: cookieSecure,
  path: '/',
  maxAge: SESSION_TTL_SECONDS,
};

/** Purchasing staff, including the PIC Line 05 who works only Line 05 documents. */
export function isPurchasingRole(role: string | null | undefined): boolean {
  return role === 'purchasing' || role === 'purchasing05';
}

/** A filter that matches no row — the safe default for a role without access. */
const NONE = { id: '__none__' };

/**
 * Filter unit usaha (lib/units.ts) untuk user yang dibatasi ke sebagian unit
 * (GM = TS, Direktur / GM unit = unitnya, Purchasing AA, GM Operation = TS+TAS).
 * Null = tanpa batas unit.
 */
export function unitScopeWhere(user: SafeUser, field = 'unitUsaha') {
  return isUnitRestricted(user) ? { [field]: { in: userUnits(user) as string[] } } : null;
}

/** Gabungkan cakupan peran dengan cakupan unit. */
function withUnit<T extends object>(user: SafeUser, base: T): T | { AND: object[] } {
  const u = unitScopeWhere(user);
  return u ? { AND: [base, u] } : base;
}

/** Mirrors the original app's per-role data scoping (getFiltered()'s role branch). */
export function prospectScopeWhere(user: SafeUser) {
  return withUnit(user, prospectRoleScope(user));
}

function prospectRoleScope(user: SafeUser) {
  if (user.role === 'sales') return { se: { equals: user.se || '', mode: 'insensitive' as const } };
  if (isBranchRole(user.role)) return { cabang: { equals: user.cabang || '__none__', mode: 'insensitive' as const } };
  if (user.role === 'rm') return { reg: user.reg ?? -1 };
  // Purchasing works the whole country's demand, so it reads every prospect.
  // Listed explicitly rather than left to the fallthrough so that adding a
  // future role doesn't silently grant it access to everything.
  if (user.role === 'purchasing') return {};
  // PIC Line 05 works only RFQ / FUP A that contain a Line 05 item, nothing else.
  if (user.role === 'purchasing05') return NONE;
  // Product & Marketing: nasional, hanya baca (lead dibuat lewat /api/leads).
  if (user.role === 'marketing') return {};
  return {}; // gm, vp, gmops (hanya baca) & admin see everything
}

/**
 * The branches a sales account works in, read off its own prospects.
 *
 * Needed because `cabang` is not something a sales account is required to
 * have: Kelola User asks for Kode SE on a sales user and Cabang on a bm one
 * (see the guidance text in UserFormModal), and POST /api/users validates
 * neither — so a sales account created exactly as instructed stores
 * `cabang: ''`. Scoping such a user by that empty string would match no
 * branch at all and blank out their Customer list and Target Bulanan.
 *
 * Derived the same way cabangRegMap derives region -> branch: from the
 * prospect table, the only place the association is actually recorded.
 */
async function seCabangs(user: SafeUser): Promise<string[]> {
  const rows = await prisma.prospect.findMany({
    where: { se: { equals: user.se || '', mode: 'insensitive' }, cabang: { not: null } },
    select: { cabang: true },
    distinct: ['cabang'],
  });
  return rows.map((r) => r.cabang).filter((c): c is string => !!c);
}

/**
 * Customer and BudgetTarget share this exact shape: both key on `cabang`
 * only (neither has an `se` field), so sales is scoped by branch rather than
 * by SE — a customer or a branch target belongs to the branch, not to one SE
 * within it. rm resolves its own region's branches via cabangRegMap since
 * neither table carries `reg` directly.
 *
 * An account with no branch affiliation to resolve — no cabang, no se, or an
 * se with no prospects yet — matches nothing rather than everything. That is
 * the safe direction for a scope rule, but it does mean a brand-new sales
 * account sees an empty Customer list until its first prospect exists.
 */
async function cabangOnlyScopeWhere(user: SafeUser, cabangField: string) {
  if (user.role === 'purchasing05') return NONE;
  if (isBranchRole(user.role)) {
    // No branch on the account means nothing to scope to. Matching on '' would
    // otherwise quietly return any row stored with a blank cabang, which the
    // client mirror (myCabangScope) treats as no affiliation at all.
    if (!user.cabang) return { [cabangField]: { in: [] as string[], mode: 'insensitive' as const } };
    return { [cabangField]: { equals: user.cabang, mode: 'insensitive' as const } };
  }
  if (user.role === 'sales') {
    if (user.cabang) return { [cabangField]: { equals: user.cabang, mode: 'insensitive' as const } };
    if (!user.se) return { [cabangField]: { in: [] as string[], mode: 'insensitive' as const } };
    return { [cabangField]: { in: await seCabangs(user), mode: 'insensitive' as const } };
  }
  if (user.role === 'rm') {
    const map = await cabangRegMap();
    const myCabangs = Object.keys(map).filter((c) => map[c] === (user.reg ?? -1));
    return { [cabangField]: { in: myCabangs, mode: 'insensitive' as const } };
  }
  return {}; // gm, admin, purchasing see everything
}

export async function customerScopeWhere(user: SafeUser) {
  return cabangOnlyScopeWhere(user, 'cabang');
}

export async function budgetTargetScopeWhere(user: SafeUser) {
  return withUnit(user, await cabangOnlyScopeWhere(user, 'cabang'));
}

/** Target per SE: Sales hanya miliknya sendiri; BM/RM/GM per cakupan cabang. */
export async function seTargetScopeWhere(user: SafeUser) {
  if (user.role === 'sales') return { se: { equals: user.se || '__none__', mode: 'insensitive' as const } };
  return withUnit(user, await cabangOnlyScopeWhere(user, 'cabang'));
}

/**
 * Branch -> region lookup, rebuilt from the prospect table. A branch has no
 * standalone row, so its region is only knowable from the prospects filed
 * against it — this mirrors the single-file app's cabangRegMap().
 */
export async function cabangRegMap(): Promise<Record<string, number>> {
  // Regional per cabang = yang PALING BANYAK dipakai prospek cabang itu, bukan
  // baris pertama yang kebetulan terbaca — satu prospek impor dengan regional
  // salah tidak boleh memindahkan lead / RFQ baru ke regional lain. Cabang yang
  // belum punya prospek memakai regional akun BM / Sales-nya.
  const [rows, users] = await Promise.all([
    prisma.prospect.groupBy({ by: ['cabang', 'reg'], where: { cabang: { not: null }, reg: { not: null } }, _count: { _all: true } }),
    prisma.user.groupBy({ by: ['cabang', 'reg'], where: { cabang: { not: null }, reg: { not: null }, pausedAt: null }, _count: { _all: true } }),
  ]);
  const best = (list: { cabang: string | null; reg: number | null; _count: { _all: number } }[]) => {
    const tally: Record<string, { reg: number; n: number }> = {};
    list.forEach((r) => {
      if (!r.cabang || r.reg == null) return;
      const c = r.cabang.trim().toUpperCase();
      const cur = tally[c];
      if (!cur || r._count._all > cur.n) tally[c] = { reg: r.reg, n: r._count._all };
    });
    return tally;
  };
  const map: Record<string, number> = {};
  Object.entries(best(users)).forEach(([c, v]) => (map[c] = v.reg));
  Object.entries(best(rows)).forEach(([c, v]) => (map[c] = v.reg));
  return map;
}

/**
 * Per-role scoping for the purchasing documents (RFQ, FUP A), mirroring the
 * single-file app's rfqOrFupaScopedForRole().
 *
 * sales matches on `requestedBy`, which stores the user's display name. We
 * accept either the name or the username so a renamed account doesn't lose
 * sight of its own documents.
 *
 * rm matches the denormalized `reg` OR any branch that maps into their region
 * — rows created without a source prospect have a NULL reg, and filtering on
 * that column alone silently hid them.
 */
export async function docScopeWhere(
  user: SafeUser,
  fields: { cabangField?: string; requestedByField?: string; regField?: string; table?: 'rfq' | 'fupa' } = {},
) {
  // Estimator (purchasing05): semua dokumen unit TAS + dokumen lain yang berisi item Line 05.
  if (user.role === 'purchasing05') {
    return { status: { not: 'Draft' }, OR: [{ unitUsaha: 'TAS' }, { id: { in: await line05DocIds(fields.table || 'rfq') } }] };
  }
  return withUnit(user, await docRoleScope(user, fields));
}

async function docRoleScope(
  user: SafeUser,
  fields: { cabangField?: string; requestedByField?: string; regField?: string; table?: 'rfq' | 'fupa' } = {},
) {
  const { cabangField = 'cabang', requestedByField = 'requestedBy', regField = 'reg', table = 'rfq' } = fields;

  // Purchasing hanya menerima dokumen yang sudah "Kirim ke Purchasing" (bukan Draft).
  // (Estimator / purchasing05 ditangani di docScopeWhere.)
  if (user.role === 'purchasing') return { status: { not: 'Draft' } };

  if (user.role === 'sales') {
    return {
      OR: [
        { [requestedByField]: { equals: user.name, mode: 'insensitive' as const } },
        { [requestedByField]: { equals: user.username, mode: 'insensitive' as const } },
      ],
    };
  }
  if (isBranchRole(user.role)) {
    return { [cabangField]: { equals: user.cabang || '__none__', mode: 'insensitive' as const } };
  }
  if (user.role === 'rm') {
    const map = await cabangRegMap();
    const myCabangs = Object.keys(map).filter((c) => map[c] === (user.reg ?? -1));
    return {
      OR: [
        { [regField]: user.reg ?? -1 },
        { AND: [{ [regField]: null }, { [cabangField]: { in: myCabangs, mode: 'insensitive' as const } }] },
      ],
    };
  }
  return {}; // gm, admin & purchasing see everything
}

/**
 * Read scope for SalesPlan, same cabang->region hierarchy shape as
 * docScopeWhere but keyed on `se` for the sales role rather than
 * `requestedBy` — a sales plan belongs to a Sales Engineer, not to whichever
 * account happened to save it (a BM can fill one in on an SE's behalf).
 *
 * purchasing has no reason to see sales planning data, so it (and any future
 * role not listed) falls through to a filter that matches nothing rather
 * than inheriting gm/admin's open access by accident.
 */
export async function salesPlanScopeWhere(user: SafeUser) {
  // Rencana Penjualan satu per Sales per bulan (berisi baris semua unit) —
  // pimpinan unit tetap membacanya; pemilahan per unit di tampilan.
  if (user.role === 'admin' || isGmLevel(user.role)) return {};
  if (user.role === 'sales') {
    return { se: { equals: user.se || '', mode: 'insensitive' as const } };
  }
  if (isBranchRole(user.role)) {
    return { cabang: { equals: user.cabang || '__none__', mode: 'insensitive' as const } };
  }
  if (user.role === 'rm') {
    const map = await cabangRegMap();
    const myCabangs = Object.keys(map).filter((c) => map[c] === (user.reg ?? -1));
    return {
      OR: [
        { reg: user.reg ?? -1 },
        { AND: [{ reg: null }, { cabang: { in: myCabangs, mode: 'insensitive' as const } }] },
      ],
    };
  }
  return { id: '__none__' };
}

/**
 * Who may create/edit a given SE's plan: the SE themself, their own BM (BM
 * fills plans in on behalf of the SEs in their branch, same convention as
 * ProspectFormModal's lockCabang for bm), or GM/Admin. RM is read-only here —
 * they aggregate across several branches they don't individually run.
 */
export function canEditSalesPlan(user: SafeUser, targetSe: string, targetCabang: string | null) {
  return canEditSalesPlanFor(user, targetSe, targetCabang);
}

/**
 * Deleting a prospect is restricted to GM and Admin — Sales and BM can edit
 * their own rows but not remove pipeline history. Mirrors the single-file
 * app's canDeleteProspect().
 */
export function canDeleteProspect(user: SafeUser) {
  return isGmLevel(user.role) || user.role === 'admin';
}

/**
 * Ids of the RFQs / FUP As holding at least one Line 05 item. `items` is a
 * JSON array, so the match runs in SQL; "5" counts as "05" and a line may be
 * a list such as "02, 05" (see normalizeLine).
 */
async function line05DocIds(table: 'rfq' | 'fupa'): Promise<string[]> {
  const tbl = table === 'fupa' ? '"Fupa"' : '"Rfq"';
  const rows = (await prisma.$queryRawUnsafe(
    `SELECT d.id FROM ${tbl} d
      WHERE jsonb_typeof(d.items::jsonb) = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(d.items::jsonb) e,
                 unnest(string_to_array(COALESCE(e->>'line', ''), ',')) l
           WHERE lpad(btrim(l), 2, '0') = '05'
        )`,
  )) as { id: string }[];
  return rows.map((r: { id: string }) => r.id);
}

/** Write-side permission for the purchasing module (vendors, quotations, status moves). */
export function canEditPurchasing(user: SafeUser) {
  return isPurchasingRole(user.role) || user.role === 'admin';
}

/**
 * Purchasing work on one RFQ / FUP A: Purchasing and Admin on any document,
 * the PIC Line 05 only on documents that contain a Line 05 item.
 */
export function canWorkDoc(user: SafeUser, items: unknown, unitUsaha?: unknown) {
  if (user.role === 'purchasing05') return unitOf(unitUsaha) === 'TAS' || itemsHaveLine(items);
  if (user.role === 'purchasing' && !userUnits(user).includes(unitOf(unitUsaha))) return false;
  return user.role === 'purchasing' || user.role === 'admin';
}

/** Who may fill in the purchasing answer on an RFQ / FUP A. */
export function canEditRfqAnswer(user: SafeUser, items?: unknown, unitUsaha?: unknown) {
  if (user.role === 'purchasing05') return unitOf(unitUsaha) === 'TAS' || itemsHaveLine(items);
  if (!userUnits(user).includes(unitOf(unitUsaha))) return false;
  return user.role === 'purchasing' || user.role === 'admin' || user.role === 'gm' || isOpsLead(user.role);
}

/**
 * Read guard for things hanging off one document (quotations, attachments,
 * discussion). Only the PIC Line 05 is narrowed here; other roles keep the
 * access they already had.
 */
export async function docVisibleTo(user: SafeUser, ref: { rfqId?: string | null; fupaId?: string | null }): Promise<boolean> {
  if (user.role !== 'purchasing05' && !isUnitRestricted(user)) return true;
  if (!ref.rfqId && !ref.fupaId) return user.role !== 'purchasing05';
  const doc = ref.rfqId
    ? await prisma.rfq.findUnique({ where: { id: ref.rfqId }, select: { items: true, unitUsaha: true } })
    : await prisma.fupa.findUnique({ where: { id: ref.fupaId as string }, select: { items: true, unitUsaha: true } });
  if (!doc) return false;
  if (user.role === 'purchasing05') return unitOf(doc.unitUsaha) === 'TAS' || itemsHaveLine(doc.items);
  return userUnits(user).includes(unitOf(doc.unitUsaha));
}

/**
 * Who may set a branch's sales target. rm is limited to branches in their own
 * region, resolved through the prospect data (a branch has no standalone row).
 */
export async function canEditBudgetTarget(user: SafeUser, cabang: string, unitUsaha: unknown = 'TS'): Promise<boolean> {
  const target = (cabang || '').toUpperCase();
  // Target per unit: GM (TS), Direktur / GM unit (unitnya), VP Steel & Admin (semua).
  if (!userUnits(user).includes(unitOf(unitUsaha))) return false;
  if (user.role === 'admin' || isGmLevel(user.role)) return true;
  if (user.role === 'rm') {
    // Resolved here rather than taken as an optional argument: the previous
    // signature defaulted to "allowed" when the caller omitted the map, which
    // let any RM edit any branch's target.
    const map = await cabangRegMap();
    return map[target] === (user.reg ?? -1);
  }
  if (user.role === 'bm') return (user.cabang || '').toUpperCase() === target;
  return false;
}

/**
 * Read scope for SalesActivity / ActivityTarget. Both carry the same se /
 * cabang / reg columns as SalesPlan, so the hierarchy is identical: sales sees
 * their own SE, bm their branch, rm their region, gm/admin everything, and
 * every other role (purchasing) only its own rows (activityOwner).
 */
export async function salesActivityScopeWhere(user: SafeUser) {
  // Product & Marketing membaca aktivitas nasional (riwayat kontak customer, reaktivasi).
  if (user.role === 'marketing') return {};
  const base = await salesPlanScopeWhere(user);
  const own = activityOwner(user);
  // Admin / GM melihat semua; role lain: cakupannya + aktivitasnya sendiri.
  if (!own || Object.keys(base).length === 0) return base;
  return { OR: [base, { se: { equals: own, mode: 'insensitive' as const } }] };
}

/**
 * Every role logs its own activities, always under its own identity (see
 * activityOwner) -- never on someone else's behalf: an entry typed in for an
 * SE would count toward that SE's KPI without the SE having done it.
 */
export function canWriteSalesActivity(user: SafeUser): boolean {
  return activityOwner(user) !== null;
}

/**
 * Perjalanan dinas: GM/admin see every trip; an RM sees their own plus the
 * trips of BMs in their region and any trip into a branch of their region;
 * a BM sees their own plus trips into their branch (e.g. the RM visiting).
 * Sales see their own trips; everyone also sees the trips they join as peserta.
 */
export function visitTripScopeWhere(user: SafeUser) {
  if (user.role === 'admin' || isGmLevel(user.role)) return {};
  // Peserta perjalanan selalu bisa melihat perjalanan yang diikutinya.
  const peserta = { pesertaIds: { array_contains: [user.id] } };
  if (user.role === 'rm') {
    const reg = user.reg ?? -1;
    return { OR: [{ ownerId: user.id }, { ownerReg: reg }, { reg }, peserta] };
  }
  if (user.role === 'bm') {
    return { OR: [{ ownerId: user.id }, { cabang: { equals: user.cabang || '__none__', mode: 'insensitive' as const } }, peserta] };
  }
  // Sales: perjalanan miliknya sendiri + yang diikutinya sebagai peserta.
  if (user.role === 'sales') return { OR: [{ ownerId: user.id }, peserta] };
  return peserta;
}
