'use client';

import { useMemo, useState } from 'react';
import { useStock } from '@/hooks/useStock';
import { fmtQty, locLabel, unitShort, type StockRow } from '@/lib/stock';
import { useT } from '@/store/useLangStore';

/**
 * Cari material di stok gudang (snapshot Sage) dan pakai spesifikasinya:
 * grade (+ varian -D / -G), bentuk dan ukuran terisi otomatis — tetap bisa
 * diubah manual sesudahnya. Dipakai di FUP B.
 */
export function StockPicker({ onPick }: { onPick: (row: StockRow) => void }) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const { items, meta } = useStock(open || q.trim().length > 0);
  const hits = useMemo(() => {
    const toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!toks.length) return [];
    return items
      .filter((s) => {
        const t = `${s.description} ${s.itemNo} ${s.grade || ''}`.toLowerCase();
        return toks.every((k) => t.includes(k));
      })
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 10);
  }, [items, q]);

  return (
    <div className="stk-pick">
      <label className="sr-only" htmlFor="stk-pick-q">{tr('Cari di stok gudang')}</label>
      <input
        id="stk-pick-q"
        type="search"
        value={q}
        placeholder={tr('Ambil dari stok: ketik grade / ukuran, mis. "TW 500 12"')}
        onFocus={() => setOpen(true)}
        onChange={(e) => setQ(e.target.value)}
      />
      {q.trim() && (
        <div className="stk-pick-list" role="listbox">
          {!items.length ? (
            <div className="field-note" style={{ margin: 0, padding: 8 }}>{tr('Data stok belum diunggah Admin.')}</div>
          ) : !hits.length ? (
            <div className="field-note" style={{ margin: 0, padding: 8 }}>{tr('Tidak ada di stok — isi spesifikasi manual di bawah.')}</div>
          ) : (
            hits.map((s) => {
              const locs = Object.entries(s.locations).filter(([, n]) => n > 0).map(([l, n]) => `${locLabel(l)} ${fmtQty(n)}`).join(' · ');
              return (
                <button
                  key={s.id}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="stk-pick-opt"
                  onClick={() => {
                    onPick(s);
                    setQ('');
                  }}
                >
                  <b>{s.description}</b>
                  <span>{s.itemNo} · {tr('stok')} {fmtQty(s.qty)} {unitShort(s.unit)}{locs ? ` · ${locs}` : ''}</span>
                </button>
              );
            })
          )}
          {meta?.asOf && <div className="field-note" style={{ margin: 0, padding: '4px 8px' }}>{tr('Stok per')} {meta.asOf}</div>}
        </div>
      )}
    </div>
  );
}

/** Stok → isian form material: grade (+ varian), bentuk, ukuran (mm, teks). */
export function stockToSpec(s: StockRow): { grade: string; bentuk: string; dim: Record<string, string> } {
  const dim: Record<string, string> = {};
  const put = (k: string, v: number | undefined) => v && (dim[k] = String(v));
  const bentuk = s.bentuk || 'Lainnya';
  if (bentuk === 'Pipe') put('od', s.dim.dia);
  else put('dia', s.dim.dia);
  put('tebal', s.dim.tebal);
  put('lebar', s.dim.lebar);
  put('panjang', s.dim.panjang);
  put('sisi', s.dim.sisi);
  return { grade: s.grade || '', bentuk, dim };
}
