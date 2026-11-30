'use client';

import { useMemo, useState } from 'react';
import { IconPlus, IconTrash } from './icons';
import { RFQ_LOKAL_OPTIONS } from '@/lib/constants';
import { formatRupiah, normalizeLine, num } from '@/lib/format';
import {
  SATUAN_FAB,
  SHAPES,
  SHAPE_NAMES,
  autoUraian,
  autoWeight,
  emptyRow,
  isFabRow,
  parseMaterialText,
  roundUpKg,
  rowBeratPc,
  rowTotal,
  rowUraian,
  type DimKey,
  type SpecRow,
} from '@/lib/material-spec';

import { useT } from '@/store/useLangStore';
import { StockSuggest } from './StockSuggest';
import { rfqAnswersFor } from '@/lib/rfq-match';
import type { Rfq } from '@/lib/types';
import { StockPicker, stockToSpec } from './StockPicker';
import { useMaterialLexicon } from '@/hooks/useMaterialLexicon';
import { findGrade, gradeOptions, parseWithLexicon } from '@/lib/material-learn';
import { STOK_KEYS, STOK_META, needsArrival, type StokKond } from '@/lib/item-stock';
interface Props {
  /** 'prospek' shows Harga/kg + Total; 'doc' (RFQ / FUP A) shows Lokal/Import + tanggal butuh; 'lead' (Marketing) only spec, qty & berat. */
  variant: 'prospek' | 'doc' | 'lead' | 'fupb';
  rows: SpecRow[];
  onChange: (rows: SpecRow[]) => void;
  /** Rendered under a row (e.g. Purchasing's answer on an RFQ item). */
  renderRowExtra?: (row: SpecRow, idx: number) => React.ReactNode;
  /** The form already shows its own totals. */
  hideSummary?: boolean;
  /** Prospek: cabang prospek — stok gudang di cabang ini ditandai "Ready stock". */
  cabang?: string;
  /** Prospek: RFQ prospek ini — jawabannya tampil paling atas di saran harga. */
  rfqs?: Rfq[];
}

const kg = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 });

/**
 * Daftar Material — the same editor on Edit Prospek, RFQ and FUP A.
 * Bentuk decides which dimension boxes show; berat/pc (rounded up) and the
 * uraian are filled in from them, and either can still be typed over.
 */
export function MaterialSpecEditor({ variant, rows, onChange, renderRowExtra, hideSummary, cabang = '', rfqs }: Props) {
  const tr = useT();
  const [paste, setPaste] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const fupb = variant === 'fupb';
  // FUP B memakai Harga/kg + Total seperti prospek, plus estimasi kebutuhan & ambil dari stok.
  const prospek = variant === 'prospek' || fupb;
  // Kamus material hasil belajar dari isian sebelumnya (lib/material-learn.ts).
  const lex = useMaterialLexicon();
  const gradeOpts = useMemo(() => gradeOptions(lex), [lex]);
  const nameOpts = useMemo(() => lex.names.slice(0, 400), [lex]);
  const hasDims = (r: SpecRow) => Object.values(r.dim).some((v) => String(v || '').trim());

  /** Grade selesai diketik: rapikan ejaannya, dan isi Line / bentuk dari kebiasaan grade itu bila masih kosong. */
  function onGradeDone(idx: number) {
    const r = rows[idx];
    const g = findGrade(lex, r.grade);
    if (!g) return;
    const patch: Partial<SpecRow> = {};
    if (g.g !== r.grade) patch.grade = g.g;
    if (!r.line.trim() && g.line) patch.line = g.line;
    if (g.bentuk && g.bentuk !== r.bentuk && !hasDims(r)) patch.bentuk = g.bentuk;
    if (Object.keys(patch).length) update(idx, patch);
  }

  /**
   * Uraian selesai diketik: bila sama dengan nama material yang pernah dipakai,
   * bentuk / grade / Line diisi dari situ dan uraian kembali otomatis (tinggal
   * isi ukuran). Bila berupa teks lengkap dengan ukuran ("creusabro 4800
   * 20x2000x6000"), bentuk, grade, ukuran dan Line dibaca dari teksnya.
   */
  function onUraianDone(idx: number) {
    const r = rows[idx];
    const text = r.uraianManual.trim();
    if (!text) return;
    const name = lex.names.find((x) => x.t.toLowerCase() === text.toLowerCase());
    if (name && !/\d{2,}\s*[x×*]/i.test(text)) {
      update(idx, {
        bentuk: name.bentuk || r.bentuk,
        grade: r.grade || name.grade,
        line: r.line.trim() ? r.line : name.line,
        uraianManual: name.bentuk ? '' : text,
      });
      return;
    }
    if (r.bentuk !== 'Lainnya' && hasDims(r)) return;
    const p = parseWithLexicon(text, lex, parseMaterialText);
    if (p.bentuk === 'Lainnya' || !Object.values(p.dim).some(Boolean)) return;
    update(idx, {
      bentuk: p.bentuk,
      grade: r.grade || p.grade,
      dim: p.dim,
      line: r.line.trim() ? r.line : p.line,
      pcs: p.pcs && (r.pcs === '1' || !r.pcs) ? p.pcs : r.pcs,
      uraianManual: '',
    });
  }

  const update = (idx: number, patch: Partial<SpecRow>) => onChange(rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  const setDim = (idx: number, k: DimKey, v: string) => update(idx, { dim: { ...rows[idx].dim, [k]: v } });
  const remove = (idx: number) => onChange(rows.length <= 1 ? [emptyRow()] : rows.filter((_, i) => i !== idx));

  function applyPaste() {
    const lines = paste.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) return;
    const added = lines.map((s) => {
      const p = parseWithLexicon(s, lex, parseMaterialText);
      return emptyRow({ line: p.line, bentuk: p.bentuk, grade: p.grade, dim: p.dim, pcs: p.pcs || '1', uraianManual: p.bentuk === 'Lainnya' ? s : '' });
    });
    // Replace the single blank starter row instead of leaving it on top.
    const keep = rows.filter((r) => r.line || r.grade || r.uraianManual || r.fabNama || Object.values(r.dim).some(Boolean));
    onChange([...keep, ...added]);
    setPaste('');
    setShowPaste(false);
  }

  const totalPcs = rows.reduce((s, r) => s + num(r.pcs), 0);
  const totalBerat = rows.reduce((s, r) => s + num(r.pcs) * rowBeratPc(r), 0);
  const totalValue = rows.reduce((s, r) => s + rowTotal(r), 0);

  return (
    <div className="msr">
      <div className="msr-paste-toggle">
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setShowPaste((v) => !v)}>
          {showPaste ? tr("Tutup") : tr("Tempel dari teks")}
        </button>
        <span className="field-note" style={{ margin: 0 }}>
          {tr("Ketik / tempel uraian lama, cth.")} <i>{tr("AS HQ 705 Dia 75 x 6 M")}</i> {tr("— bentuk, grade, ukuran, pcs dan Line terisi otomatis. Grade & nama material yang pernah diinput ikut disarankan.")}
        </span>
      </div>
      {showPaste && (
        <div className="msr-paste">
          <textarea
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            rows={3}
            placeholder={tr("Satu material per baris, cth.\nAS HQ 705 Dia 75 x 6 M\nTW 400 # 20 X 1500 X 3000 mm 2 lbr\nWF 200 x 100 x 5,5 x 8 x 12 M")}
          />
          <button type="button" className="btn btn-primary btn-sm" onClick={applyPaste}>
            {tr("Isi otomatis")}
          </button>
        </div>
      )}

      <datalist id="msr-grades">
        {gradeOpts.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      <datalist id="msr-names">
        {nameOpts.map((x) => (
          <option key={x.t} value={x.t}>{[x.bentuk, x.line ? `Line ${x.line}` : '', x.n > 1 ? `${x.n}×` : ''].filter(Boolean).join(' · ')}</option>
        ))}
      </datalist>

      {rows.map((r, idx) => {
        const fab = isFabRow(r);
        const dims = SHAPES[r.bentuk] || [];
        const auto = roundUpKg(autoWeight(r.bentuk, r.dim));
        const autoText = autoUraian(r.bentuk, r.grade, r.dim);
        const manualText = r.uraianManual.trim() !== '';
        return (
          <div className={`msr-row${fab ? ' msr-fab' : ''}`} key={r.key}>
            {fupb && !fab && (
              <StockPicker
                onPick={(st) => {
                  const sp = stockToSpec(st);
                  update(idx, { grade: sp.grade || r.grade, bentuk: sp.bentuk, dim: sp.dim, uraianManual: '', beratManual: '', src: { ...(r.src || {}), stokItemNo: st.itemNo } });
                }}
              />
            )}
            <div className="msr-top">
              <div className="msr-f msr-no">
                <label>{tr("No.")}</label>
                <div className="msr-no-val mono" title={`Material ke-${idx + 1} dari ${rows.length}`}>{idx + 1}</div>
              </div>
              <div className="msr-f msr-line">
                <label>{tr("Line")}</label>
                <input type="text" value={r.line} placeholder="02" onChange={(e) => update(idx, { line: e.target.value })} onBlur={(e) => update(idx, { line: normalizeLine(e.target.value) })} />
              </div>
              {fab ? (
                <>
                  <div className="msr-f msr-grow">
                    <label>{tr("Nama pekerjaan / item fabrikasi")}</label>
                    <input type="text" value={r.fabNama} placeholder={tr("cth. Bracket conveyor (sesuai gambar)")} onChange={(e) => update(idx, { fabNama: e.target.value })} />
                  </div>
                  <div className="msr-f" style={{ width: 170 }}>
                    <label>{tr("No. gambar / Rev")}</label>
                    <input type="text" value={r.noGambar} placeholder={tr("DWG-01 Rev.0")} onChange={(e) => update(idx, { noGambar: e.target.value })} />
                  </div>
                </>
              ) : (
                <>
                  <div className="msr-f" style={{ width: 132 }}>
                    <label>{tr("Bentuk")}</label>
                    <select value={r.bentuk} onChange={(e) => update(idx, { bentuk: e.target.value })}>
                      {SHAPE_NAMES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="msr-f" style={{ width: 118 }}>
                    <label>{tr("Grade")}</label>
                    <input type="text" list="msr-grades" value={r.grade} placeholder={tr("HQ 705")} onChange={(e) => update(idx, { grade: e.target.value })} onBlur={() => onGradeDone(idx)} />
                  </div>
                  <div className="msr-f msr-grow">
                    <label>{tr("Ukuran (mm)")}</label>
                    {dims.length === 0 ? (
                      <div className="field-note" style={{ margin: '9px 0 0' }}>{tr("Isi uraian di bawah")}</div>
                    ) : (
                      <div className="msr-dims">
                        {dims.map(([k, label], j) => (
                          <span key={k} className="msr-dim">
                            {j > 0 && <span aria-hidden="true">×</span>}
                            <input type="text" inputMode="decimal" aria-label={label} placeholder={label} value={r.dim[k] || ''} onChange={(e) => setDim(idx, k, e.target.value)} />
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
              <button type="button" className="icon-btn danger msr-del" onClick={() => remove(idx)} title={tr("Hapus material")}>
                <IconTrash />
              </button>
            </div>

            <div className="msr-bottom">
              {fab ? (
                <div className="msr-f msr-grow">
                  <label>{tr("Uraian")}</label>
                  <div className="msr-uraian-fab">{tr("LINE 05 · FABRIKASI — dijual per")} {r.satuan}{tr("; lampirkan gambar kerja di bagian Lampiran.")}</div>
                </div>
              ) : (
                <div className="msr-f msr-grow">
                  <label>
                    {tr("Uraian")} <span className={`msr-tag${manualText ? ' manual' : ''}`}>{manualText ? tr("diubah manual") : 'otomatis'}</span>
                  </label>
                  <input
                    type="text"
                    value={manualText ? r.uraianManual : autoText}
                    onChange={(e) => update(idx, { uraianManual: e.target.value === autoText ? '' : e.target.value })}
                    onBlur={() => onUraianDone(idx)}
                    list="msr-names"
                    placeholder={tr("Ketik nama material — saran dari isian sebelumnya")}
                  />
                </div>
              )}
              <div className="msr-f" style={{ width: 70 }}>
                <label>{fab ? tr("Qty") : tr("Pcs")}</label>
                <input type="number" min={0} step="any" value={r.pcs} onChange={(e) => update(idx, { pcs: e.target.value })} />
              </div>
              {fab ? (
                <div className="msr-f" style={{ width: 92 }}>
                  <label>{tr("Satuan")}</label>
                  <select value={r.satuan} onChange={(e) => update(idx, { satuan: e.target.value })}>
                    {SATUAN_FAB.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="msr-f" style={{ width: 96 }}>
                  <label title={tr("Otomatis dari ukuran, dibulatkan ke atas. Ketik untuk menimpa, kosongkan untuk kembali otomatis.")}>{tr("Berat/pc (kg)")}</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    className={r.beratManual.trim() === '' ? 'msr-auto' : ''}
                    value={r.beratManual.trim() !== '' ? r.beratManual : auto ? String(auto) : ''}
                    placeholder={tr("kg")}
                    onChange={(e) => update(idx, { beratManual: e.target.value === String(auto) ? '' : e.target.value })}
                  />
                </div>
              )}
              {prospek ? (
                <>
                  <div className="msr-f" style={{ width: 118 }}>
                    <label>{fab ? `Harga / ${r.satuan}` : tr("Harga/kg")}</label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={fab ? r.hargaUnit : r.hargaKg}
                      placeholder={tr("Rp")}
                      onChange={(e) => update(idx, fab ? { hargaUnit: e.target.value } : { hargaKg: e.target.value })}
                    />
                  </div>
                  <div className="msr-f msr-total" style={{ width: 128 }}>
                    <label>{tr("Total")}</label>
                    <div className="mono">{formatRupiah(rowTotal(r))}</div>
                  </div>
                  {fupb && (
                    <div className="msr-f" style={{ width: 146 }}>
                      <label>{tr("Estimasi kebutuhan")}</label>
                      <input type="date" value={r.estimasi} onChange={(e) => update(idx, { estimasi: e.target.value })} />
                    </div>
                  )}
                </>
              ) : variant === 'doc' ? (
                <>
                  <div className="msr-f" style={{ width: 128 }}>
                    <label>{tr("Lokal/Import")}</label>
                    <select value={r.lokal} onChange={(e) => update(idx, { lokal: e.target.value })}>
                      {RFQ_LOKAL_OPTIONS.map((o) => (
                        <option key={o.v} value={o.v}>
                          {o.l}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="msr-f" style={{ width: 146 }}>
                    <label>{fab ? tr("Target selesai") : tr("Estimasi kebutuhan")}</label>
                    <input type="date" value={r.estimasi} onChange={(e) => update(idx, { estimasi: e.target.value })} />
                  </div>
                </>
              ) : null}
            </div>
            {prospek && !fab && (
              <StockSuggest
                grade={r.grade}
                bentuk={r.bentuk}
                dim={r.dim}
                cabang={cabang}
                chosen={String(r.src?.stokItemNo || '')}
                onUse={(p) => update(idx, { ...(p.hargaKg ? { hargaKg: p.hargaKg } : {}), ...(p.stok && !r.stok ? { stok: p.stok } : {}), src: { ...(r.src || {}), stokItemNo: p.itemNo, rfqKey: undefined } })}
                rfq={
                  variant === 'prospek' && rfqs?.length
                    ? {
                        answers: rfqAnswersFor({ line: r.line, uraian: rowUraian(r), grade: r.grade }, rfqs),
                        beratPc: rowBeratPc(r),
                        chosenKey: String(r.src?.rfqKey || ''),
                        onUse: (p) => update(idx, { hargaKg: p.hargaKg, src: { ...(r.src || {}), rfqKey: p.rfqKey, stokItemNo: undefined } }),
                      }
                    : undefined
                }
              />
            )}
            {prospek && !fupb && (
              <div className="msr-stock">
                <div className="msr-f" style={{ width: 190 }}>
                  <label>{tr("Kondisi stok")}</label>
                  <select value={r.stok} onChange={(e) => update(idx, { stok: e.target.value })} className={r.stok ? `msr-stok-${STOK_META[r.stok as StokKond]?.cls || ''}` : ''}>
                    <option value="">{tr("— belum diisi —")}</option>
                    {STOK_KEYS.map((k) => (
                      <option key={k} value={k}>{tr(STOK_META[k].label)}</option>
                    ))}
                  </select>
                </div>
                {needsArrival(r.stok as StokKond) && (
                  <div className="msr-f" style={{ width: 150 }}>
                    <label>{tr("Perkiraan lama")}</label>
                    <input type="text" value={r.stokLama} placeholder={tr("cth. 6–8 mgg / 3 bln")} onChange={(e) => update(idx, { stokLama: e.target.value })} />
                  </div>
                )}
                {needsArrival(r.stok as StokKond) && <span className="field-note" style={{ margin: '0 0 8px' }}>{tr("Setelah PO, item ini masuk tab PO Indent Purchasing untuk diisi target kedatangan.")}</span>}
              </div>
            )}
            {renderRowExtra?.(r, idx)}
          </div>
        );
      })}

      <div className="msr-foot">
        <button type="button" className="btn btn-outline btn-sm" onClick={() => onChange([...rows, emptyRow()])}>
          <IconPlus /> {tr("Tambah Material")}
        </button>
        {!hideSummary && <div className="msr-sum">
          <span>
            {tr("Total Pcs")} <b className="mono">{kg(totalPcs)}</b>
          </span>
          <span>
            {tr("Total Berat")} <b className="mono">{kg(totalBerat)} {tr("kg")}</b>
          </span>
          {prospek && (
            <span>
              {tr("Total Value")} <b className="mono">{formatRupiah(totalValue)}</b>
            </span>
          )}
        </div>}
      </div>
    </div>
  );
}
