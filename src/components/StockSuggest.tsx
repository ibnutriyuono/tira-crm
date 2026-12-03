'use client';

import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api-client';
import { marginRank } from '@/lib/margin-tier';
import { formatDateID } from '@/lib/format';
import { canSeeHpp, canSeeMarginPct } from '@/lib/roles';
import { actualMargin, hasHpp, hppIdr } from '@/lib/rfq-price';
import { rfqHargaKg, rfqKeyOf, type RfqCand } from '@/lib/rfq-match';
import { FSV_META, fmtQty, locCabang, locLabel, matchStock, stockVariants, unitShort, type StockMatch } from '@/lib/stock';
import { useStock } from '@/hooks/useStock';
import { useDataStore } from '@/store/useDataStore';
import { useT } from '@/store/useLangStore';

const rp = (n: number) => `Rp ${n.toLocaleString('id-ID')}`;

/**
 * Saran dari stok gudang untuk satu baris material prospek — tampil di atas
 * "Kondisi stok": saran harga jual minimal (HPP stok ÷ (1 − margin), tanpa
 * menampilkan HPP) beserta batas diskon Sales / BM / GM / VP dari saran itu
 * (sama dengan cek diskon Surat Penawaran), posisi stok per gudang, kondisi (FSV + umur), dan semua
 * varian grade (-D / -G) yang ada. "Pakai" mengisi Harga/kg (bila satuan kg)
 * dan Kondisi stok (Ready / Ready cabang lain) bila masih kosong.
 */
export function StockSuggest({
  grade,
  bentuk,
  dim,
  cabang,
  chosen = '',
  onUse,
  rfq,
}: {
  grade: string;
  bentuk: string;
  dim: Record<string, string | undefined>;
  cabang: string;
  /** Item No stok yang dipilih Sales ("Pakai") — jadi patokan saran harga & cek diskon. */
  chosen?: string;
  onUse: (p: { hargaKg?: string; stok?: 'ready' | 'ready2'; itemNo: string }) => void;
  /** Jawaban RFQ Purchasing yang cocok dengan baris ini — tampil paling atas. */
  rfq?: RfqProps;
}) {
  const tr = useT();
  const { items, meta } = useStock(!!grade.trim());
  const [all, setAll] = useState(false);
  const [disc, setDisc] = useState(false);
  const matches = useMemo(() => (items.length && grade.trim() ? matchStock({ grade, bentuk, dim }, items, cabang, 12) : []), [items, grade, bentuk, dim, cabang]);
  const variants = useMemo(() => (items.length && grade.trim() ? stockVariants(grade, items) : []), [items, grade]);
  const hasSize = ['tebal', 'dia', 'sisi'].some((k) => String(dim[k] || '').trim());

  const rfqBlock = rfq && rfq.answers.length ? <RfqAnswers {...rfq} cabang={cabang} /> : null;
  const rfqIsRef = !!rfq?.answers.some((a) => a.isRef);
  if (!items.length || !grade.trim() || !variants.length) return rfqBlock;
  const asOf = meta?.asOf ? ` · ${tr('per')} ${formatDateID(meta.asOf)}` : '';

  if (!hasSize || !matches.length) {
    return (
      <>
        {rfqBlock}
        <div className="stk-sug stk-quiet">
          <span className="stk-ic" aria-hidden="true">▣</span>
          {hasSize
            ? <>{tr('Grade ini ada di stok gudang, tapi ukurannya belum ada yang cocok.')}{asOf}</>
            : <>{tr('Grade ini ada di stok gudang')} ({variants.map((v) => (v ? `-${v}` : tr('standar'))).join(', ')}) — {tr('isi ukuran untuk melihat saran harga & posisi stok.')}</>}
        </div>
      </>
    );
  }

  // Patokan: stok yang dipilih Sales; bila belum memilih, opsi teratas yang punya HPP.
  const picked = chosen ? matches.find((m) => m.row.itemNo === chosen) || null : null;
  const best = (picked && picked.row.saran != null ? picked : null) || matches.find((m) => m.row.saran != null) || null;
  // Ringkas: opsi terbaik tiap varian (standar / -D / -G) selalu tampil, lalu dilengkapi sampai 3.
  const shown = all
    ? matches
    : (() => {
        const pick: StockMatch[] = picked ? [picked] : [];
        matches.forEach((m) => {
          if (!pick.some((p) => (p.row.variant || '') === (m.row.variant || ''))) pick.push(m);
        });
        matches.forEach((m) => {
          if (pick.length < 3 && !pick.includes(m)) pick.push(m);
        });
        return matches.filter((m) => pick.includes(m));
      })();
  const hasDG = variants.some((v) => v === 'D' || v === 'G');
  return (
    <>
    {rfqBlock}
    <div className="stk-sug">
      <div className="stk-head">
        {best ? (
          rfqIsRef ? (
            <b>
              {tr('Pembanding stok gudang: saran harga minimal')} {rp(best.row.saran as number)}/{unitShort(best.row.unit)}
            </b>
          ) : (
            <b>
              {tr('Saran harga jual minimal')} {rp(best.row.saran as number)}/{unitShort(best.row.unit)} — {tr('cek subsystem sebelum menawarkan')}
            </b>
          )
        ) : null}
        {best ? (
          rfqIsRef ? (
            <span className="stk-basis">{tr('Patokan harga & cek diskon memakai jawaban RFQ di atas; stok tampil sebagai pembanding.')}</span>
          ) : (
            <span className="stk-basis">
              {picked === best ? `${tr('Patokan: stok dipilih')} — ` : `${tr('Patokan: opsi stok teratas')} — `}
              {best.row.description.replace(/\s+/g, ' ')}
              {picked !== best && ` · ${tr('klik "Pakai" pada opsi lain untuk mengganti patokan')}`}
            </span>
          )
        ) : (
          <b>{tr('Ada di stok gudang — HPP belum tersedia, tanyakan harga ke Purchasing. Cek subsystem sebelum menawarkan.')}</b>
        )}
        <span className="muted">
          {matches.length} {tr('opsi stok')}{hasDG ? ` · ${tr('termasuk varian')} ${variants.filter(Boolean).map((v) => `-${v}`).join(' / ')}` : ''}{asOf}
          {!matches[0].exact && ` · ${tr('ukuran persis tidak ada — ditampilkan ukuran terdekat di atasnya')}`}
        </span>
        {best && !rfqIsRef && (
          <button type="button" className="link-btn stk-disc-btn" onClick={() => setDisc(!disc)} aria-expanded={disc}>
            {disc ? tr('Tutup') : 'discount?'}
          </button>
        )}
        {best && !rfqIsRef && disc && <DiscountPanel saran={best.row.saran as number} unit={unitShort(best.row.unit)} cabang={cabang} />}
      </div>
      <ul className="stk-list">
        {shown.map((m) => (
          <Opt key={m.row.id} m={m} onUse={onUse} picked={m.row.itemNo === chosen} />
        ))}
      </ul>
      {matches.length > shown.length || all ? (
        <button type="button" className="link-btn" onClick={() => setAll(!all)}>
          {all ? tr('Sembunyikan') : `${tr('Lihat semua')} (${matches.length})`}
        </button>
      ) : null}
    </div>
    </>
  );
}

type RfqAnswer = RfqCand & { isRef: boolean };
export interface RfqProps {
  answers: RfqAnswer[];
  /** Berat/pc baris (kg) — untuk mengubah harga per pcs / batang ke harga/kg. */
  beratPc: number;
  /** Kunci jawaban RFQ yang sedang dipakai ("rfqId:idx"). */
  chosenKey: string;
  onUse: (p: { hargaKg: string; rfqKey: string }) => void;
}

const nz = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const pct = (v: number) => `${v.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`;

function rfqSpec(it: RfqAnswer['item']): string {
  const dims = [it.dia ? `Ø${it.dia}` : '', it.thick, it.width, it.length].map((x) => String(x ?? '').trim()).filter(Boolean);
  return [it.material, it.grade, dims.join(' × ')].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
}

/**
 * Jawaban RFQ Purchasing untuk satu baris — selalu di atas saran stok, warna
 * berbeda. Isi menurut role: semua melihat harga jual, waktu kirim, asal &
 * catatan Purchasing; BM ditambah margin %; role ber-HPP (GM, VP, GM
 * Operation, Purchasing, Admin) ditambah HPP, margin dan vendor. Server sudah
 * membuang HPP / vendor untuk role lain. "Pakai" mengisi Harga/kg.
 */
function RfqAnswers({ answers, beratPc, chosenKey, onUse, cabang }: RfqProps & { cabang: string }) {
  const tr = useT();
  const role = useDataStore((s) => s.currentUser?.role);
  const [disc, setDisc] = useState(false);
  const showHpp = canSeeHpp(role);
  const showMargin = canSeeMarginPct(role);
  const ref = answers.find((a) => a.isRef) || null;
  const refKg = ref ? rfqHargaKg(ref.item, beratPc) : null;
  return (
    <div className="stk-sug rfq-sug">
      <div className="stk-head">
        {ref ? (
          <b>
            {tr('Harga jawaban RFQ')} {rp(nz(ref.item.hargaPurchasing))}/{String(ref.item.uom || 'KG').toUpperCase()} — {tr('patokan harga & cek diskon')}
          </b>
        ) : (
          <b>{tr('Jawaban RFQ Purchasing')}</b>
        )}
        <span className="stk-basis">
          {ref ? `${tr('Dari')} ${ref.rfqNo}` : tr('Belum ada harga Rupiah yang bisa jadi patokan')}
          {answers.length > 1 ? ` · ${answers.length} ${tr('jawaban cocok')}` : ''}
          {ref && refKg != null && String(ref.item.uom || 'KG').toUpperCase() !== 'KG' ? ` · ≈ ${rp(refKg)}/kg` : ''}
        </span>
        {ref && refKg != null && (
          <button type="button" className="link-btn stk-disc-btn" onClick={() => setDisc(!disc)} aria-expanded={disc}>
            {disc ? tr('Tutup') : 'discount?'}
          </button>
        )}
        {ref && refKg != null && disc && <DiscountPanel saran={refKg} unit="kg" cabang={cabang} />}
      </div>
      <ul className="stk-list">
        {answers.map((a) => {
          const it = a.item;
          const key = rfqKeyOf(a);
          const picked = key === chosenKey;
          const uom = String(it.uom || 'KG').toUpperCase();
          const cur = String(it.currency || 'IDR').toUpperCase();
          const kgPrice = rfqHargaKg(it, beratPc);
          const margin = showHpp ? actualMargin(it) : showMargin && typeof it.marginView === 'number' ? it.marginView : null;
          return (
            <li key={key} className={`${a.isRef ? 'ref' : ''}${picked ? ' picked' : ''}`}>
              <div className="stk-l1">
                <span className="badge rfq-badge">RFQ</span>
                <span className="stk-desc">{a.rfqNo}</span>
                <span className="muted">{rfqSpec(it)}</span>
                {a.isRef && <span className="badge steel">{tr('patokan')}</span>}
                <span className="stk-price">
                  {it.noQuote ? tr('Tidak bisa dipenuhi') : `${cur === 'IDR' ? rp(nz(it.hargaPurchasing)) : `${cur} ${nz(it.hargaPurchasing).toLocaleString('id-ID')}`}/${uom}`}
                </span>
              </div>
              <div className="stk-l2">
                <span className="rfq-info">
                  {a.answeredAt && <span>{tr('dijawab')} {formatDateID(a.answeredAt.slice(0, 10))}</span>}
                  {it.deliveryTime && <span>{tr('Kirim')}: {it.deliveryTime}</span>}
                  {it.coo && <span>{tr('Asal')}: {it.coo}</span>}
                  {margin != null && <span className="rfq-sec">{tr('Margin')} {pct(margin)}</span>}
                  {showHpp && hasHpp(it) && <span className="rfq-sec">HPP {rp(Math.round(hppIdr(it)))}/{uom}</span>}
                  {showHpp && it.vendorNama && <span className="rfq-sec">{tr('Vendor')}: {it.vendorNama}</span>}
                  {it.note && <span className="rfq-note">{it.note}</span>}
                </span>
                {!it.noQuote && (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={kgPrice == null}
                    title={kgPrice == null ? tr('Harga bukan Rupiah atau satuan tidak bisa diubah ke kg (isi berat/pc dulu)') : tr('Isi Harga/kg dengan harga jawaban RFQ ini')}
                    onClick={() => kgPrice != null && onUse({ hargaKg: String(kgPrice), rfqKey: key })}
                  >
                    {picked ? `✓ ${tr('Dipakai')}` : uom !== 'KG' && kgPrice != null ? `${tr('Pakai')} (${rp(kgPrice)}/kg)` : tr('Pakai')}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Opt({ m, onUse, picked }: { m: StockMatch; picked: boolean; onUse: (p: { hargaKg?: string; stok?: 'ready' | 'ready2'; itemNo: string }) => void }) {
  const tr = useT();
  const r = m.row;
  const u = unitShort(r.unit);
  const f = r.fsv ? FSV_META[r.fsv] : null;
  const locs = Object.entries(r.locations).sort((a, b) => b[1] - a[1]);
  return (
    <li className={`${m.local ? 'local' : ''}${picked ? ' picked' : ''}`}>
      <div className="stk-l1">
        <span className="stk-desc">{r.description.replace(/\s+/g, ' ')}</span>
        {r.variant && <span className={`badge ${r.variant === 'D' ? 'steel' : 'violet'}`}>-{r.variant}</span>}
        {m.fits === false && <span className="badge slate" title={tr('Lebar × panjang stok lebih kecil dari yang diminta')}>{tr('ukuran lebih kecil')}</span>}
        <span className="stk-price">{r.saran != null ? `${tr('min.')} ${rp(r.saran)}/${u}` : tr('HPP belum ada')}</span>
      </div>
      <div className="stk-l2">
        <span>
          <b>{fmtQty(r.qty)} {u}</b>
          {f && <span className={`stk-fsv ${f.cls}`}>{tr(f.label)}</span>}
          {r.ageDays != null && <span className="muted"> · {tr('umur')} {fmtQty(r.ageDays)} {tr('hari')}</span>}
        </span>
        <span className="stk-locs">
          {locs.map(([loc, q]) => (
            <span key={loc} className={m.local && locCabang(loc) ? 'here' : ''}>
              {locLabel(loc)}{locCabang(loc) ? ` (${locCabang(loc)})` : ''} {fmtQty(q)}
            </span>
          ))}
        </span>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          title={u === 'kg' && r.saran != null ? tr('Isi Harga/kg dengan saran ini dan Kondisi stok') : tr('Isi Kondisi stok')}
          onClick={() => onUse({ hargaKg: u === 'kg' && r.saran != null ? String(r.saran) : undefined, stok: m.local ? 'ready' : 'ready2', itemNo: r.itemNo })}
        >
          {picked ? `✓ ${tr('Dipakai')}` : tr('Pakai')}
        </button>
      </div>
    </li>
  );
}

type Approver = { name: string; role: string; label: string };
const approverCache = new Map<string, Promise<Record<string, Approver[]>>>();

/**
 * Saran diskon dari saran harga stok: harga terendah tiap tingkat dan siapa
 * yang menyetujui (BM cabang, GM, VP — sama dengan penerima pengajuan di
 * Surat Penawaran). Batas role user sendiri ditandai: di dalam batas itu
 * surat langsung bisa dikirim tanpa persetujuan.
 */
function DiscountPanel({ saran, unit, cabang }: { saran: number; unit: string; cabang: string }) {
  const tr = useT();
  const rules = useDataStore((s) => s.opsRules);
  const me = useDataStore((s) => s.currentUser);
  const [who, setWho] = useState<Record<string, Approver[]> | null>(null);
  useEffect(() => {
    const key = cabang.toUpperCase();
    if (!approverCache.has(key)) approverCache.set(key, api.get<Record<string, Approver[]>>(`/api/margin-approvals/approvers?cabang=${encodeURIComponent(key)}`).catch(() => ({})));
    let live = true;
    approverCache.get(key)!.then((r) => live && setWho(r));
    return () => {
      live = false;
    };
  }, [cabang]);
  const rank = marginRank(me?.role, me?.unitUsaha);
  const myIdx = rank >= 4 ? 3 : rank >= 3 ? 2 : rank >= 1 ? 1 : 0;
  // Persen margin hanya untuk role yang boleh melihatnya; Sales cukup batas harganya.
  const showPct = canSeeMarginPct(me?.role);
  const names = (k: string) => (who ? (who[k] || []).map((a) => (a.label && a.label !== k.toUpperCase() ? `${a.name} (${a.label})` : a.name)).join(', ') || '–' : '…');
  // Harga minimum per jenjang dari saran harga (= HPP ÷ (1 − patokan)):
  // harga untuk margin m = saran × (1 − patokan) ÷ (1 − m).
  const priceAt = (m: number) => Math.ceil((saran * (1 - rules.stockMarginPct / 100)) / (1 - m / 100));
  const tiers: [number, string, string][] = [
    [rules.marginSe, tr('Sales (SE)'), tr('tanpa persetujuan')],
    [rules.marginBm, 'BM', names('bm')],
    [rules.marginGm, 'GM', names('gm')],
    [0, 'VP', names('vp')],
  ];
  const myLimit = tiers[myIdx][0];
  return (
    <div className="stk-disc">
      <div className="stk-disc-grid">
        {tiers.map(([m, role, acc], i) => (
          <div key={i} className={`stk-disc-row${i === myIdx ? ' mine' : ''}`}>
            <span>{showPct ? `≥ ${m}%` : ''}</span>
            <span className="mono">{i === 3 ? `< ${rp(priceAt(tiers[2][0]))}` : `≥ ${rp(priceAt(m))}`}/{unit}</span>
            <b>{role}</b>
            <span>{acc}</span>
          </div>
        ))}
      </div>
      <div className="muted">
        {myIdx < 3 ? `${tr('Anda bisa langsung mengirim surat dengan harga minimal')} ${rp(priceAt(myLimit))}/${unit}.` : tr('Anda bisa menyetujui semua harga di atas HPP.')} {tr('Harga di bawah HPP perlu persetujuan VP Steel.')}
      </div>
    </div>
  );
}
