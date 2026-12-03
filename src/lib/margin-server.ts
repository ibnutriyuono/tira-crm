import { prisma } from './prisma';
import { canSeeHpp, canSeeMarginPct } from './roles';
import { checkQuoteMargins, priceKey, type MarginLine, type QuoteLineIn } from './margin-check';
import { getOpsRules } from './ops-escalation';
import { asLevel, canApproveUnit, levelRank, marginLevelLabel, marginRank, MARGIN_LEVELS, type MarginLevel } from './margin-tier';
import { unitOf, type UnitUsaha } from './units';
import type { Material, Prospect, SafeUser } from './types';
import { getProspectMaterials, num } from './format';
import { isFabRow, materialToRow, rowBeratPc, rowUraian, type SpecExtra } from './material-spec';

const up = (s: string | null | undefined) => (s || '').trim().toUpperCase();

export interface MarginApprovalView {
  id: string;
  prospectId: string;
  customer: string;
  cabang: string | null;
  se: string | null;
  nomor: string | null;
  status: string;
  alasan: string | null;
  minMargin: number;
  level: MarginLevel;
  lowestMargin: number | null;
  /** 'margin2' (aturan margin per unit, sejak phase69) | 'diskon' | 'margin' (pengajuan lama). */
  basis: string;
  /** Unit usaha prospek (lib/units.ts). */
  unitUsaha: string;
  /** Label penyetuju menurut unit ("GM TAS", "Direktur AA", …). */
  levelLabel: string;
  maxDiscount: number | null;
  /** User ini boleh memutuskan pengajuan ini. */
  canDecide?: boolean;
  /** penawaran | fupa */
  source: string;
  fupaId: string | null;
  requestedByName: string;
  decidedByName: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  /** Hanya untuk role yang boleh melihat HPP. */
  lines?: (MarginLine & { uraian: string })[];
}

export function cleanQuoteItems(v: unknown): QuoteLineIn[] {
  const list = Array.isArray(v) ? v : [];
  return list.slice(0, 60).map((x) => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const num = (k: string) => (Number.isFinite(Number(o[k])) ? Number(o[k]) : 0);
    return { line: String(o.line ?? '').slice(0, 20), uraian: String(o.uraian ?? '').slice(0, 300), grade: String(o.grade ?? '').slice(0, 60), qty: num('qty'), beratPc: num('beratPc'), hargaKg: num('hargaKg'), harga: num('harga') };
  });
}

/** Sisi aman untuk role tanpa HPP: harga patokan, diskon & tingkat penyetuju boleh, HPP & margin tidak. */
export function publicLine(l: MarginLine) {
  return { idx: l.idx, checked: l.checked, below: l.below, lv: l.lv ?? null, ref: l.ref, refSrc: l.refSrc, refDesc: l.refDesc, perPcs: l.perPcs, discount: l.discount };
}

/** Tingkat tertinggi yang dibutuhkan dari baris-baris surat. */
function topLevel(lines: MarginLine[]): MarginLevel | null {
  let best: MarginLevel | null = null;
  lines.forEach((l) => {
    if (l.lv && (!best || levelRank(l.lv) > levelRank(best))) best = l.lv;
  });
  return best;
}

/** Margin item terendah di antara baris yang perlu persetujuan. */
function lowestOf(lines: MarginLine[]): number | null {
  const ms = lines.filter((l) => l.below && l.margin != null).map((l) => l.margin as number);
  return ms.length ? Math.min(...ms) : null;
}

/** Wewenang user cukup untuk tingkat ini di unit ini. */
function selfApproves(user: SafeUser, level: MarginLevel | null, unit: UnitUsaha): boolean {
  return !!level && marginRank(user.role, user.unitUsaha) >= levelRank(level) && canApproveUnit(user, unit);
}

/**
 * Status harga surat: item dengan margin di bawah batas Sales, tingkat
 * penyetuju yang dibutuhkan (menurut margin item terendah dan unit usaha
 * prospek), dan persetujuan yang berlaku untuk harga yang sama. Pembuat surat
 * yang wewenangnya sudah cukup tidak perlu persetujuan.
 */
export async function marginStatus(user: SafeUser, prospectId: string, items: QuoteLineIn[]) {
  const rules = await getOpsRules();
  const [lines, pr] = await Promise.all([checkQuoteMargins(prospectId, items, rules), prisma.prospect.findUnique({ where: { id: prospectId }, select: { unitUsaha: true } })]);
  const unit = unitOf(pr?.unitUsaha);
  const below = lines.filter((l) => l.below);
  const maxDisc = below.length ? Math.max(...below.map((l) => l.discount ?? 0)) : null;
  const level = topLevel(lines);
  const key = priceKey(items);
  const latest = await prisma.marginApproval.findFirst({ where: { prospectId, priceKey: key }, orderBy: { createdAt: 'desc' } });
  const self = selfApproves(user, level, unit);
  const approved = latest?.status === 'disetujui' && (!level || levelRank(asLevel(latest.level)) >= levelRank(level));
  const needs = below.length > 0 && !self && !approved;
  const hpp = canSeeHpp(user.role);
  const lowest = lowestOf(lines);
  return {
    marginSe: rules.marginSe,
    marginBm: rules.marginBm,
    marginGm: rules.marginGm,
    patokanPct: rules.stockMarginPct,
    unitUsaha: unit,
    maxDiscount: maxDisc,
    /** Margin item terendah — hanya untuk role yang boleh melihat persen margin. */
    lowestMargin: canSeeMarginPct(user.role) ? lowest : null,
    rugi: level === 'rugi',
    level,
    levelLabel: level ? marginLevelLabel(level, unit) : '',
    needs,
    checked: lines.filter((l) => l.checked).length,
    below: below.length,
    lines: lines.map((l) => (hpp ? l : publicLine(l))),
    approval: latest ? { id: latest.id, status: latest.status, decidedByName: latest.decidedByName, decisionNote: latest.decisionNote, decidedAt: latest.decidedAt?.toISOString() ?? null, createdAt: latest.createdAt.toISOString() } : null,
    key,
  };
}

/**
 * Penerima pengajuan: penyetuju tingkat yang dibutuhkan di cakupan prospek
 * (BM cabangnya, RM regionalnya, GM, VP); bila tidak ada akun aktif di tingkat
 * itu, naik ke tingkat berikutnya; terakhir Admin.
 */
export async function marginApproverIdsFor(level: MarginLevel, scope: { cabang: string | null; reg: number | null; unitUsaha?: string | null }): Promise<string[]> {
  return (await marginApproversFor(level, scope)).map((r) => r.id);
}

/**
 * Penyetuju untuk satu tingkat: tingkat itu dulu, lalu naik bila kosong
 * (BM → RM → GM unit → VP / Direktur unit → VP Steel → Admin). GM & VP menurut
 * unit usaha prospek: TS = GM / VP, TAS = GM TAS / Direktur TAS, dst.
 */
export async function marginApproversFor(level: MarginLevel, scope: { cabang: string | null; reg: number | null; unitUsaha?: string | null }): Promise<{ id: string; name: string; role: string; unitUsaha?: string | null }[]> {
  const unit = unitOf(scope.unitUsaha);
  for (const l of MARGIN_LEVELS.slice(levelRank(level) - 1)) {
    const where =
      l === 'bm'
        ? scope.cabang
          ? { role: 'bm' as const, cabang: { equals: scope.cabang, mode: 'insensitive' as const } }
          : null
        : l === 'rm'
          ? scope.reg != null
            ? { role: 'rm' as const, reg: scope.reg }
            : null
          : l === 'gm'
            ? unit === 'TS'
              ? { role: 'gm' as const, OR: [{ unitUsaha: null }, { unitUsaha: 'TS' }] }
              : { role: 'gm' as const, unitUsaha: unit }
            : l === 'vp' && unit !== 'TS'
              ? { role: 'vp' as const, unitUsaha: unit }
              : { role: 'vp' as const, unitUsaha: null };
    if (!where) continue;
    const rows = await prisma.user.findMany({ where: { ...where, pausedAt: null }, select: { id: true, name: true, role: true, unitUsaha: true }, orderBy: { name: 'asc' } });
    if (rows.length) return rows;
  }
  return prisma.user.findMany({ where: { role: 'admin', pausedAt: null }, select: { id: true, name: true, role: true, unitUsaha: true }, orderBy: { name: 'asc' } });
}

/**
 * Boleh memutuskan: wewenang ≥ tingkat pengajuan, di unitnya (GM / Direktur
 * unit) dan cakupannya (BM cabang, RM regional). VP Steel & Admin semua.
 * VP (TS) belum ada → GM.
 */
export async function canDecideMargin(user: SafeUser, a: { level: string; cabang: string | null; reg: number | null; unitUsaha?: string | null }): Promise<boolean> {
  const level = asLevel(a.level);
  const rank = marginRank(user.role, user.unitUsaha);
  if (rank >= 5) return true;
  if (!canApproveUnit(user, a.unitUsaha)) return false;
  if (rank >= levelRank(level)) {
    if (user.role === 'bm') return !!user.cabang && up(user.cabang) === up(a.cabang);
    if (user.role === 'rm') return user.reg != null && a.reg != null && user.reg === a.reg;
    return true;
  }
  if (level === 'vp' && user.role === 'gm') {
    const unit = unitOf(a.unitUsaha);
    return (await prisma.user.count({ where: { role: 'vp', pausedAt: null, ...(unit === 'TS' ? {} : { unitUsaha: unit }) } })) === 0;
  }
  return false;
}

export function approvalView(a: Awaited<ReturnType<typeof prisma.marginApproval.findFirst>> & object, withLines: boolean | 'margin'): MarginApprovalView {
  return {
    id: a.id,
    prospectId: a.prospectId,
    customer: a.customer,
    cabang: a.cabang,
    se: a.se,
    nomor: a.nomor,
    status: a.status,
    alasan: a.alasan,
    minMargin: a.minMargin,
    level: asLevel(a.level),
    lowestMargin: a.lowestMargin ?? null,
    basis: a.basis,
    unitUsaha: unitOf(a.unitUsaha),
    levelLabel: marginLevelLabel(asLevel(a.level), a.unitUsaha),
    maxDiscount: a.maxDiscount ?? null,
    source: a.source || 'penawaran',
    fupaId: a.fupaId ?? null,
    requestedByName: a.requestedByName,
    decidedByName: a.decidedByName,
    decisionNote: a.decisionNote,
    decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
    createdAt: a.createdAt.toISOString(),
    // BM: diskon + persentase margin, tanpa HPP. Role lain tanpa HPP: diskon & harga saja.
    ...(withLines === 'margin' || withLines === true ? {} : { lowestMargin: null }),
    ...(withLines === 'margin'
      ? { lines: (a.items as unknown as (MarginLine & { uraian: string })[]).map((l) => ({ ...l, hpp: null, rfqNo: '' })) }
      : withLines
        ? { lines: a.items as unknown as (MarginLine & { uraian: string })[] }
        : { lines: (a.items as unknown as (MarginLine & { uraian: string })[]).map((l) => ({ ...l, hpp: null, margin: null, rfqNo: '' })) }),
  };
}

/** Baris harga prospek (harga PO / penawaran per material) dalam bentuk baris surat. */
export function prospectQuoteLines(p: Prospect): QuoteLineIn[] {
  const rows = (getProspectMaterials(p) as (Material & SpecExtra)[]).map((m) => materialToRow(m));
  return rows.map((r) => ({
    line: r.line,
    uraian: rowUraian(r),
    grade: r.grade,
    qty: num(r.pcs),
    beratPc: isFabRow(r) ? 0 : rowBeratPc(r),
    hargaKg: num(r.hargaKg),
    harga: isFabRow(r) ? num(r.hargaUnit) : num(r.hargaKg) * rowBeratPc(r),
  }));
}

/**
 * Cek diskon FUP A: harga PO di prospek (harga jual ke customer) dibanding harga
 * jual Purchasing (jawaban RFQ) atau saran harga stok — aturan & tingkat sama
 * dengan Surat Penawaran. Persetujuan yang sudah ada untuk prospek ini (dari
 * penawaran atau FUP A) berlaku bila tingkatnya cukup dan diskonnya tidak lebih
 * kecil dari diskon sekarang.
 */
export async function fupaDiscountStatus(user: SafeUser, prospectId: string) {
  const p = await prisma.prospect.findUnique({ where: { id: prospectId } });
  if (!p) return null;
  const items = prospectQuoteLines(p as unknown as Prospect);
  const st = await marginStatus(user, prospectId, items);
  const level = st.level;
  const all = await prisma.marginApproval.findMany({ where: { prospectId }, orderBy: { createdAt: 'desc' }, take: 20 });
  // Dihitung ulang di server (st.lines untuk Sales tanpa angka margin).
  const lowNow = lowestOf(await checkQuoteMargins(prospectId, items, await getOpsRules()));
  // Persetujuan berbasis margin berlaku bila margin yang disetujui tidak lebih tinggi dari margin sekarang.
  const covers = (a: (typeof all)[number]) =>
    a.status === 'disetujui' &&
    !!level &&
    levelRank(asLevel(a.level)) >= levelRank(level) &&
    (a.basis === 'margin2' ? lowNow == null || (a.lowestMargin ?? 999) <= lowNow + 0.05 : a.basis !== 'diskon' || (a.maxDiscount ?? -1) >= (st.maxDiscount ?? 0) - 0.05);
  const ok = all.find(covers);
  const latest = ok || all.find((a) => a.source === 'fupa') || all[0] || null;
  const self = selfApproves(user, level, unitOf(st.unitUsaha));
  const needs = st.below > 0 && !self && !ok;
  return {
    ...st,
    needs,
    self,
    customer: p.customer || '-',
    approval: latest
      ? { id: latest.id, status: latest.status, source: latest.source, level: latest.level, maxDiscount: latest.maxDiscount, decidedByName: latest.decidedByName, decisionNote: latest.decisionNote, decidedAt: latest.decidedAt?.toISOString() ?? null, createdAt: latest.createdAt.toISOString(), covers: !!ok && ok.id === latest.id }
      : null,
    uraian: items.map((it) => it.uraian || ''),
  };
}
