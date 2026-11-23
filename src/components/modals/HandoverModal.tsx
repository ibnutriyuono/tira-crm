'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal } from '../Modal';
import { api } from '@/lib/api-client';
import { STATUS_META } from '@/lib/constants';
import { formatDateID, formatDateTimeID, formatRupiah } from '@/lib/format';
import {
  HANDOVER_REASONS,
  UNDO_DAYS,
  canUndoHandover,
  reasonLabel,
  type HoPerson,
  type HoPreview,
  type SalesHandoverRow,
} from '@/lib/handover';
import { useDataStore } from '@/store/useDataStore';
import { useT } from '@/store/useLangStore';
import { useUiStore } from '@/store/useUiStore';

type View = 'list' | 'form' | 'detail';

const pad = (n: number) => String(n).padStart(2, '0');
const tomorrow = () => {
  const d = new Date(Date.now() + 86400000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const rpM = (v: number) => (v >= 1e9 ? `Rp ${(v / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 2 })} M` : formatRupiah(Math.round(v)));
const ROLE_SHORT: Record<string, string> = { sales: 'Sales', bm: 'BM', rm: 'RM', gm: 'GM', vp: 'VP' };
/** "SL · Siti Lestari" untuk yang ber-Kode SE, "Bambang (RM)" untuk yang tidak. */
const who = (p: { se?: string | null; name: string; role?: string }) => (p.se ? `${p.se} · ${p.name}` : `${p.name}${p.role ? ` (${ROLE_SHORT[p.role] || p.role})` : ''}`);
const hasSe = (p: HoPerson) => !!p.se && ['sales', 'bm'].includes(p.role);
const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const mLabel = (m: string) => `${BULAN[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/**
 * Serah Terima Sales: riwayat → form (pilih Sales lama, penerima per customer,
 * peran Key Account, target bulan depan, akun lama) → detail (+ batalkan ≤ 7 hari).
 * Dibuka dari menu Customer › Serah Terima Sales, Kelola User, dan notifikasi.
 */
export function HandoverModal() {
  const tr = useT();
  const show = useUiStore((s) => s.modal === 'handover');
  const ctx = useUiStore((s) => s.handoverCtx);
  const closeModal = useUiStore((s) => s.closeModal);
  const toast = useDataStore((s) => s.toast);

  const [seen, setSeen] = useState('');
  const [view, setView] = useState<View>('list');
  const [id, setId] = useState<string | null>(null);
  const [rows, setRows] = useState<SalesHandoverRow[]>([]);
  const [cands, setCands] = useState<HoPerson[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<SalesHandoverRow | null>(null);
  const [fromId, setFromId] = useState('');

  const ctxKey = show ? JSON.stringify(ctx || {}) : '';
  if (ctxKey !== seen) {
    setSeen(ctxKey);
    if (show) {
      setView(ctx?.view || (ctx?.id ? 'detail' : ctx?.fromUserId ? 'form' : 'list'));
      setId(ctx?.id || null);
      setFromId(ctx?.fromUserId || '');
      setDetail(null);
    }
  }

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get<{ handovers: SalesHandoverRow[]; candidates: HoPerson[]; canManage: boolean }>('/api/handover');
      setRows(r.handovers);
      setCands(r.candidates);
      setCanManage(r.canManage);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal memuat', 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!show) return;
    if (view === 'list' || view === 'form') void loadList();
    if (view === 'detail' && id) {
      let alive = true;
      api
        .get<{ handover: SalesHandoverRow }>(`/api/handover/${id}`)
        .then((r) => alive && setDetail(r.handover))
        .catch((e) => toast(e instanceof Error ? e.message : 'Gagal memuat', 'error'));
      return () => {
        alive = false;
      };
    }
  }, [show, view, id, loadList, toast]);

  const close = () => {
    useUiStore.setState({ handoverCtx: null });
    closeModal();
  };
  const openDetail = (hid: string) => {
    setId(hid);
    setDetail(null);
    setView('detail');
  };
  const title = view === 'form' ? tr('Serah terima baru') : view === 'detail' ? `${tr('Serah terima')} ${detail ? `${detail.fromSe || detail.fromName} · ${formatDateID(detail.effectiveDate)}` : ''}` : tr('Serah Terima Sales');

  return (
    <Modal
      show={show}
      onClose={close}
      title={title}
      xwide
      footer={
        <>
          {view !== 'list' && (
            <button type="button" className="btn btn-outline" onClick={() => setView('list')}>
              ‹ {tr('Riwayat serah terima')}
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={close}>
            {tr('Tutup')}
          </button>
        </>
      }
    >
      {view === 'list' && <HandoverList rows={rows} loading={loading} canManage={canManage} onOpen={openDetail} onNew={() => { setFromId(''); setView('form'); }} />}
      {view === 'form' && <HandoverForm cands={cands} fromId={fromId} setFromId={setFromId} onDone={openDetail} />}
      {view === 'detail' && (detail ? <HandoverDetail h={detail} onChanged={setDetail} /> : <div className="empty-state" style={{ padding: 30 }}><p>{tr('Memuat…')}</p></div>)}
    </Modal>
  );
}

function HandoverList({ rows, loading, canManage, onOpen, onNew }: { rows: SalesHandoverRow[]; loading: boolean; canManage: boolean; onOpen: (id: string) => void; onNew: () => void }) {
  const tr = useT();
  return (
    <>
      <div className="toolbar-row" style={{ alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
        <div className="field-note" style={{ margin: 0, flex: 1, minWidth: 260 }}>
          {tr('Pindahkan pekerjaan user yang resign, pindah cabang, cuti panjang atau rotasi ke user lain. Sales / BM ber-Kode SE: customer & prospek terbuka; BM, RM, GM: peran di tim Key Account dan tugas kunjungan yang mereka berikan. Deal selesai, aktivitas dan KPI lama tetap atas nama user lama.')}
        </div>
        {canManage && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onNew}>
            + {tr('Serah terima baru')}
          </button>
        )}
      </div>
      {loading && !rows.length ? (
        <div className="field-note">{tr('Memuat…')}</div>
      ) : !rows.length ? (
        <div className="empty-state" style={{ padding: 30 }}>
          <p>{tr('Belum ada serah terima.')}</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="simple-table">
            <thead>
              <tr>
                <th>{tr('Efektif')}</th>
                <th>{tr('Dari')}</th>
                <th>{tr('Ke')}</th>
                <th>{tr('Alasan')}</th>
                <th style={{ textAlign: 'right' }}>{tr('Customer · prospek')}</th>
                <th>{tr('Oleh')}</th>
                <th>{tr('Status')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => {
                const c = h.recipients.reduce((a, r) => a + r.customers, 0);
                const p = h.recipients.reduce((a, r) => a + r.prospects, 0);
                return (
                  <tr key={h.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{formatDateID(h.effectiveDate)}</td>
                    <td><b className="mono">{h.fromSe || h.fromName}</b> <span style={{ fontSize: 12, color: 'var(--text-soft)' }}>{h.fromName}{h.cabang ? ` · ${h.cabang}` : ''}</span></td>
                    <td>{h.recipients.map((r) => r.se || r.name).join(', ')}</td>
                    <td>{tr(reasonLabel(h.reason))}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{c} · {p}</td>
                    <td style={{ fontSize: 12.5 }}>{h.byName}<div style={{ fontSize: 11, color: 'var(--text-soft)' }}>{formatDateTimeID(h.createdAt)}</div></td>
                    <td>{h.undoneAt ? <span className="badge slate">{tr('Dibatalkan')}</span> : <span className="badge green">{tr('Berlaku')}</span>}</td>
                    <td><button type="button" className="btn btn-outline btn-sm" onClick={() => onOpen(h.id)}>{tr('Buka')}</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function HandoverForm({ cands, fromId, setFromId, onDone }: { cands: HoPerson[]; fromId: string; setFromId: (v: string) => void; onDone: (id: string) => void }) {
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const [pv, setPv] = useState<HoPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [reason, setReason] = useState('resign');
  const [eff, setEff] = useState(tomorrow());
  const [note, setNote] = useState('');
  const [account, setAccount] = useState<'jeda' | 'tetap'>('jeda');
  const [targetMode, setTargetMode] = useState<'tetap' | 'pindah'>('tetap');
  const [assign, setAssign] = useState<Record<string, string>>({});
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [kam, setKam] = useState<Record<string, string>>({});
  const [givenTo, setGivenTo] = useState('');
  const [open, setOpen] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!fromId) {
      setPv(null);
      return;
    }
    let alive = true;
    setLoading(true);
    api
      .get<HoPreview>(`/api/handover/preview?fromUserId=${encodeURIComponent(fromId)}`)
      .then((r) => {
        if (!alive) return;
        setPv(r);
        const first = r.recipients.find(hasSe)?.id || '';
        // Penerus peran (KAM, pemberi tugas): utamakan role yang sama.
        const same = r.recipients.find((x) => x.role === r.from.role && x.cabang === r.from.cabang)?.id || r.recipients.find((x) => x.role === r.from.role)?.id || first || r.recipients[0]?.id || '';
        const a: Record<string, string> = {};
        const o: Record<string, boolean> = {};
        r.customers.forEach((c) => {
          a[c.key] = first;
          o[c.key] = c.prospects.length + c.plans + c.tasks > 0;
        });
        setAssign(a);
        setOn(o);
        const k: Record<string, string> = {};
        r.kam.forEach((g) => (k[g.id] = same));
        setKam(k);
        setGivenTo(r.given ? same : '');
        setAccount(r.from.paused ? 'tetap' : 'jeda');
      })
      .catch((e) => toast(e instanceof Error ? e.message : 'Gagal memuat', 'error'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [fromId, toast]);

  const name = useMemo(() => new Map((pv?.recipients || []).map((r) => [r.id, r])), [pv]);
  const per = useMemo(() => {
    const m = new Map<string, { r: HoPerson; customers: number; prospects: number; nilai: number; plans: number; tasks: number; kam: number; given: number }>();
    if (!pv) return [];
    const get = (id: string) => {
      const r = name.get(id);
      if (!r) return null;
      if (!m.has(id)) m.set(id, { r, customers: 0, prospects: 0, nilai: 0, plans: 0, tasks: 0, kam: 0, given: 0 });
      return m.get(id)!;
    };
    pv.customers.forEach((c) => {
      if (!on[c.key]) return;
      const s = get(assign[c.key]);
      if (!s) return;
      s.customers += 1;
      s.prospects += c.prospects.length;
      s.nilai += c.nilai;
      s.plans += c.plans;
      s.tasks += c.tasks;
    });
    pv.kam.forEach((g) => {
      const s = kam[g.id] ? get(kam[g.id]) : null;
      if (s) s.kam += 1;
    });
    if (pv.given && givenTo) {
      const s = get(givenTo);
      if (s) s.given += pv.given;
    }
    return Array.from(m.values());
  }, [pv, on, assign, kam, givenTo, name]);
  const stayCust = (pv?.customers || []).filter((c) => !on[c.key]);
  const targetTot = (pv?.targets || []).reduce((a, t) => a + t.amount, 0);
  const totNilai = per.reduce((a, s) => a + s.nilai, 0);

  async function submit() {
    if (!pv) return;
    if (!per.length) return toast(tr('Pilih minimal satu customer atau peran Key Account.'), 'error');
    const txt = `${tr('Proses serah terima')} ${who(pv.from)}?\n\n${per.map((s) => `→ ${who(s.r)}: ${[s.customers ? `${s.customers} customer, ${s.prospects} prospek` : '', s.kam ? `${s.kam} peran KAM` : '', s.given ? `${s.given} tugas diberikan` : ''].filter(Boolean).join(', ')}`).join('\n')}${account === 'jeda' ? `\n\n${tr('Akun')} ${pv.from.name} ${tr('akan dijeda.')}` : ''}\n\n${tr('Bisa dibatalkan dalam')} ${UNDO_DAYS} ${tr('hari')}.`;
    if (!window.confirm(txt)) return;
    setSaving(true);
    try {
      const r = await api.post<{ handover: SalesHandoverRow }>('/api/handover', {
        fromUserId: pv.from.id,
        reason,
        note,
        effectiveDate: eff,
        accountAction: account,
        targetMode,
        assign: Object.fromEntries(Object.entries(assign).filter(([k]) => on[k])),
        kam,
        givenTo: givenTo || undefined,
      });
      toast(tr('Serah terima diproses'), 'success');
      onDone(r.handover.id);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal', 'error');
    } finally {
      setSaving(false);
    }
  }

  const fill = (id: string) => {
    if (!pv) return;
    const a: Record<string, string> = {};
    pv.customers.forEach((c) => (a[c.key] = id));
    setAssign(a);
  };

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
      <div style={{ flex: '999 1 620px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
          <div className="field">
            <label htmlFor="ho-from">{tr('Dari user')}</label>
            <select id="ho-from" value={fromId} onChange={(e) => setFromId(e.target.value)}>
              <option value="">{tr('— pilih Sales —')}</option>
              {cands.map((c) => (
                <option key={c.id} value={c.id}>{who(c)}{c.cabang ? ` (${c.cabang})` : ''}{c.paused ? ` · ${tr('dijeda')}` : ''}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ho-reason">{tr('Alasan')}</label>
            <select id="ho-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
              {HANDOVER_REASONS.map((r) => <option key={r.key} value={r.key}>{tr(r.label)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ho-eff">{tr('Tanggal efektif')}</label>
            <input id="ho-eff" type="date" value={eff} onChange={(e) => setEff(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="ho-acc">{tr('Akun user lama setelahnya')}</label>
            <select id="ho-acc" value={account} onChange={(e) => setAccount(e.target.value as 'jeda' | 'tetap')} disabled={!!pv?.from.paused}>
              <option value="jeda">{tr('Jeda (tidak bisa login, riwayat tetap)')}</option>
              <option value="tetap">{tr('Tetap aktif')}</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor="ho-note">{tr('Catatan (opsional)')}</label>
          <input id="ho-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder={tr('mis. pindah ke cabang SBY mulai Desember')} />
        </div>

        {!fromId ? (
          <div className="empty-state" style={{ padding: 24 }}><p>{tr('Pilih user yang diserahterimakan: Sales, BM, RM atau GM.')}</p></div>
        ) : loading || !pv ? (
          <div className="field-note">{tr('Memuat customer & pekerjaan terbuka…')}</div>
        ) : !pv.recipients.length ? (
          <div className="field-note">{tr('Tidak ada user aktif lain dalam cakupan Anda untuk menerima.')}</div>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <b>{tr('Customer & pekerjaan terbuka milik')} {pv.from.se || pv.from.name}</b>
              {pv.customers.length > 0 && <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
                {tr('Isi semua ke')}
                {pv.recipients.filter(hasSe).slice(0, 4).map((r) => (
                  <button key={r.id} type="button" className="btn btn-outline btn-sm" onClick={() => fill(r.id)}>{r.se}</button>
                ))}
              </span>}
            </div>
            {!pv.customers.length ? (
              <div className="field-note">{pv.from.se ? tr('Tidak ada prospek terbuka, rencana penjualan atau tugas kunjungan.') : tr('User ini tidak memegang customer (tanpa Kode SE). Yang bisa diserahterimakan: peran di tim Key Account dan tugas kunjungan yang ia berikan.')}</div>
            ) : (
              <div className="table-wrap" style={{ borderTop: 'none' }}>
                <table className="simple-table">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}><span className="sr-only">{tr('Pindah')}</span>✓</th>
                      <th>{tr('Customer')}</th>
                      <th>{tr('Penerima')}</th>
                      <th style={{ textAlign: 'right' }}>{tr('Prospek terbuka')}</th>
                      <th style={{ width: 220 }}>{tr('Ikut pindah')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pv.customers.map((c) => (
                      <tr key={c.key} style={on[c.key] ? undefined : { opacity: 0.55 }}>
                        <td style={{ verticalAlign: 'top' }}>
                          <input type="checkbox" checked={!!on[c.key]} onChange={(e) => setOn({ ...on, [c.key]: e.target.checked })} aria-label={c.name} style={{ width: 18, height: 18 }} />
                        </td>
                        <td style={{ verticalAlign: 'top' }}>
                          <b>{c.name}</b> {c.kam && <span className="badge" style={{ background: '#EDE7F6', color: '#4B3A8C' }}>KAM · {c.kam}</span>}
                          <div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{c.cabang || '-'}</div>
                          {open === c.key && (
                            <div style={{ marginTop: 6, borderLeft: '2px solid #DDE3EA', paddingLeft: 8, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
                              {c.prospects.map((p) => (
                                <div key={p.id}>
                                  <span className={`badge ${STATUS_META[p.status]?.color || 'slate'}`} style={{ fontSize: 10.5 }}>{p.openPo ? tr('PO belum terkirim') : tr(STATUS_META[p.status]?.label || '-')}</span> {p.label} · {rpM(p.nilai)}
                                  {p.followUpAt ? ` · FU ${formatDateID(p.followUpAt)}` : ''}
                                </div>
                              ))}
                            </div>
                          )}
                          {c.prospects.length > 0 && (
                            <button type="button" className="link-btn" style={{ fontSize: 12, marginTop: 4 }} onClick={() => setOpen(open === c.key ? '' : c.key)}>
                              {open === c.key ? tr('Tutup rincian') : `${tr('Lihat')} ${c.prospects.length} ${tr('prospek')}`}
                            </button>
                          )}
                        </td>
                        <td style={{ verticalAlign: 'top' }}>
                          <select value={assign[c.key] || ''} onChange={(e) => setAssign({ ...assign, [c.key]: e.target.value })} aria-label={`${tr('Penerima')} ${c.name}`} disabled={!on[c.key]}>
                            {pv.recipients.filter(hasSe).map((r) => <option key={r.id} value={r.id}>{who(r)}{r.cabang ? ` (${r.cabang})` : ''}</option>)}
                          </select>
                        </td>
                        <td className="mono" style={{ textAlign: 'right', verticalAlign: 'top' }}>
                          <b>{c.prospects.length}</b>
                          <div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{c.nilai ? rpM(c.nilai) : '—'}</div>
                        </td>
                        <td style={{ fontSize: 12, verticalAlign: 'top' }}>
                          {[c.plans ? `${c.plans} ${tr('baris rencana')}` : '', c.tasks ? `${c.tasks} ${tr('tugas kunjungan')}` : '', c.prospects.some((p) => p.followUpAt) ? `${c.prospects.filter((p) => p.followUpAt).length} ${tr('jadwal follow-up')}` : ''].filter(Boolean).join(' · ') || '—'}
                        </td>

                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {pv.kam.length > 0 && (
              <div style={{ border: '1px solid var(--border, #DDE3EA)', borderRadius: 8, padding: '10px 12px' }}>
                <b>{tr('Peran di tim Key Account')}</b>
                {pv.kam.map((g) => (
                  <div key={g.id} style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                    <span style={{ flex: 1, minWidth: 200 }}>{g.name} · {g.peran === 'ketua' ? tr('Ketua') : tr('Anggota')}</span>
                    <select value={kam[g.id] || ''} onChange={(e) => setKam({ ...kam, [g.id]: e.target.value })} aria-label={`${tr('Pengganti')} ${g.name}`}>
                      <option value="">{tr('— tetap / atur nanti —')}</option>
                      {pv.recipients.map((r) => <option key={r.id} value={r.id}>{who(r)}{r.cabang ? ` (${r.cabang})` : ''}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            )}

            {pv.given > 0 && (
              <div style={{ border: '1px solid var(--border, #DDE3EA)', borderRadius: 8, padding: '10px 12px' }}>
                <b>{tr('Tugas kunjungan yang diberikan')} {pv.from.name}</b>
                <div className="field-note" style={{ margin: '4px 0 8px' }}>{pv.given} {tr('tugas belum dilaporkan. Laporan & permintaan jadwal ulangnya akan masuk ke penerus.')}</div>
                <select value={givenTo} onChange={(e) => setGivenTo(e.target.value)} aria-label={tr('Penerus pemberi tugas')}>
                  <option value="">{tr('— tetap / atur nanti —')}</option>
                  {pv.recipients.map((r) => <option key={r.id} value={r.id}>{who(r)}{r.cabang ? ` (${r.cabang})` : ''}</option>)}
                </select>
              </div>
            )}

            {!!pv.from.se && <div style={{ border: '1px solid var(--border, #DDE3EA)', borderRadius: 8, padding: '10px 12px' }}>
              <b>{tr('Target')}</b>
              <div className="field-note" style={{ margin: '4px 0 8px' }}>
                {tr('Target bulan berjalan tetap atas nama')} {pv.from.se}{targetTot ? ` · ${tr('target bulan depan s.d. Desember')} ${rpM(targetTot)} (${pv.targets.map((t) => mLabel(t.periode)).join(', ')})` : ` · ${tr('belum ada target bulan depan')}`}
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 6 }}>
                <input type="radio" name="ho-target" checked={targetMode === 'tetap'} onChange={() => setTargetMode('tetap')} style={{ width: 'auto', marginTop: 3 }} />
                <span>{tr('Tidak diubah — atur sendiri di Target & Rencana')}</span>
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <input type="radio" name="ho-target" checked={targetMode === 'pindah'} onChange={() => setTargetMode('pindah')} disabled={!targetTot} style={{ width: 'auto', marginTop: 3 }} />
                <span>{tr('Target bulan depan s.d. Desember ikut pindah, dibagi sebanding nilai prospek yang diterima')}</span>
              </label>
            </div>}
          </>
        )}
      </div>

      <aside style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ border: '1px solid var(--border, #DDE3EA)', borderRadius: 8, overflow: 'hidden' }}>
          <div style={{ background: '#F1F4F8', padding: '8px 12px', fontWeight: 700 }}>{tr('Ringkasan')}</div>
          <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            {!per.length && <div className="field-note" style={{ margin: 0 }}>{tr('Belum ada yang dipindah.')}</div>}
            {per.map((s) => (
              <div key={s.r.id} style={{ border: '1px solid var(--border, #DDE3EA)', borderRadius: 8, padding: '8px 10px' }}>
                <b>→ {who(s.r)}</b>
                {s.customers > 0 && <div className="mono" style={{ fontSize: 18, fontWeight: 600, margin: '2px 0' }}>{s.prospects} {tr('prospek')}</div>}
                <div style={{ fontSize: 12, color: 'var(--text-soft)', lineHeight: 1.5 }}>
                  {[
                    s.customers ? `${s.customers} ${tr('customer')} · ${rpM(s.nilai)}` : '',
                    s.plans ? `${s.plans} ${tr('baris rencana')}` : '',
                    s.tasks ? `${s.tasks} ${tr('tugas')}` : '',
                    s.kam ? `${s.kam} ${tr('peran KAM')}` : '',
                    s.given ? `${s.given} ${tr('tugas diberikan')}` : '',
                  ].filter(Boolean).join(' · ')}
                  {targetMode === 'pindah' && targetTot && s.prospects > 0 ? ` · ${tr('target')} ±${rpM(totNilai > 0 ? (targetTot * s.nilai) / totNilai : targetTot / per.length)}` : ''}
                </div>
              </div>
            ))}
            {pv && (
              <div style={{ border: '1px dashed #C9D2DC', borderRadius: 8, padding: '8px 10px', fontSize: 12.5, lineHeight: 1.5 }}>
                <b>{tr('Tetap atas nama')} {pv.from.se || pv.from.name}</b>
                <br />
                {stayCust.length ? `${stayCust.length} ${tr('customer tidak dicentang')} · ` : ''}
                {pv.from.se ? `${pv.stays} ${tr('prospek selesai / kalah')} · ${tr('aktivitas harian')} · ${tr('target & KPI bulan berjalan')}` : tr('aktivitas harian & riwayat persetujuan')}
              </div>
            )}
            {pv && <div className="field-note" style={{ margin: 0 }}>{tr('Diberi tahu: penerima, BM & Admin Sales cabang')} {pv.from.cabang || ''}. {tr('Pindahan langsung berlaku saat diproses; tanggal efektif dicatat. Bisa dibatalkan')} {UNDO_DAYS} {tr('hari')}.</div>}
          </div>
        </div>
        <button type="button" className="btn btn-primary" style={{ minHeight: 44 }} disabled={!per.length || saving} onClick={() => void submit()}>
          {saving ? tr('Memproses…') : tr('Proses serah terima')}
        </button>
      </aside>
    </div>
  );
}

function HandoverDetail({ h, onChanged }: { h: SalesHandoverRow; onChanged: (h: SalesHandoverRow) => void }) {
  const tr = useT();
  const toast = useDataStore((s) => s.toast);
  const me = useDataStore((s) => s.currentUser);
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());
  const undoable = canUndoHandover(h, now) && !!me && (me.id === h.byId || ['bm', 'rm', 'gm', 'vp', 'admin'].includes(me.role));
  const byCust = useMemo(() => {
    const moved = h.moves?.prospects || [];
    const m = new Map<string, { to: string; items: typeof moved }>();
    moved.forEach((p) => {
      const k = `${p.customer}|${p.to}`;
      if (!m.has(k)) m.set(k, { to: p.to, items: [] });
      m.get(k)!.items.push(p);
    });
    return Array.from(m.entries()).map(([k, v]) => ({ customer: k.split('|')[0], ...v }));
  }, [h.moves]);

  async function undo() {
    const note = window.prompt(`${tr('Batalkan serah terima')} ${h.fromSe || h.fromName}? ${tr('Yang belum diubah lagi kembali ke')} ${h.fromSe || h.fromName}.\n\n${tr('Alasan pembatalan:')}`, '');
    if (note === null) return;
    setBusy(true);
    try {
      const r = await api.patch<{ handover: SalesHandoverRow; skipped: number }>(`/api/handover/${h.id}`, { action: 'undo', note });
      toast(r.skipped ? `${tr('Dibatalkan')} — ${r.skipped} ${tr('data sudah berubah sesudahnya, dilewati')}` : tr('Serah terima dibatalkan'), 'success');
      onChanged(r.handover);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Gagal', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ background: h.undoneAt ? '#ECEEF2' : '#E3F2E8', color: h.undoneAt ? '#3A4656' : '#1D6B3E', borderRadius: 8, padding: '10px 14px', lineHeight: 1.5 }}>
        <b>{who({ se: h.fromSe, name: h.fromName })} → {h.recipients.map((r) => who(r)).join(' & ')}</b>
        <div style={{ fontSize: 13 }}>
          {tr(reasonLabel(h.reason))} · {tr('efektif')} {formatDateID(h.effectiveDate)} · {tr('diproses')} {h.byName}, {formatDateTimeID(h.createdAt)}
          {h.accountAction === 'jeda' ? ` · ${tr('akun')} ${h.fromSe || h.fromName} ${tr('dijeda')}` : ''}
          {h.targetMode === 'pindah' ? ` · ${tr('target bulan depan ikut pindah')}` : ''}
          {h.note ? ` · ${h.note}` : ''}
        </div>
        {h.undoneAt && <div style={{ fontSize: 13, marginTop: 4 }}><b>{tr('Dibatalkan')}</b> {h.undoneBy}, {formatDateTimeID(h.undoneAt)}{h.undoNote ? ` — ${h.undoNote}` : ''}</div>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
        {h.recipients.map((r) => (
          <div key={r.userId} style={{ border: '1px solid var(--border, #DDE3EA)', borderRadius: 8, padding: '10px 12px', fontSize: 13, lineHeight: 1.6 }}>
            <b>→ {who(r)}</b>
            {r.customers > 0 && <div>{r.customers} {tr('customer')} · <b>{r.prospects} {tr('prospek')}</b> ({rpM(r.nilai)})</div>}
            <div style={{ color: 'var(--text-soft)' }}>{[r.plans ? `${r.plans} ${tr('baris rencana')}` : '', r.tasks ? `${r.tasks} ${tr('tugas kunjungan')}` : '', r.kam ? `${r.kam} ${tr('peran KAM')}` : '', r.given ? `${r.given} ${tr('tugas diberikan')}` : '', r.target ? `${tr('target')} ${rpM(r.target)}` : ''].filter(Boolean).join(' · ') || '—'}</div>
          </div>
        ))}
      </div>

      {byCust.length > 0 && (
        <div className="table-wrap">
          <table className="simple-table">
            <thead>
              <tr>
                <th>{tr('Customer')}</th>
                <th>{tr('Ke')}</th>
                <th>{tr('Prospek yang dipindah')}</th>
              </tr>
            </thead>
            <tbody>
              {byCust.map((c) => (
                <tr key={`${c.customer}|${c.to}`}>
                  <td><b>{c.customer}</b></td>
                  <td className="mono">{c.to}</td>
                  <td style={{ fontSize: 12.5 }}>{c.items.map((p) => <div key={p.id}>{p.label || '-'}{p.nilai ? ` · ${rpM(p.nilai)}` : ''}</div>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {undoable && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-outline" style={{ color: '#9C3324', borderColor: '#E3A39C' }} disabled={busy} onClick={() => void undo()}>
            {tr('Batalkan serah terima')}
          </button>
          <span className="field-note" style={{ margin: 0 }}>{tr('Bisa dibatalkan sampai')} {UNDO_DAYS} {tr('hari setelah diproses. Data yang sudah diubah lagi sesudahnya tidak dikembalikan.')}</span>
        </div>
      )}
    </div>
  );
}
