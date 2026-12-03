'use client';

import { useState } from 'react';
import { rpShort } from '@/lib/customer-profile';
import { ROLE_LABELS, STATUS_META } from '@/lib/constants';
import type { SalesStats, UserProfile, TeamRow } from '@/lib/user-profile';
import { useT } from '@/store/useLangStore';

const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const bln = (p: string) => BULAN[Number(p.slice(5, 7)) - 1] || p;
const pc = (v: number | null | undefined) => (v == null ? '—' : `${String(v).replace('.', ',')}%`);
const dy = (v: number | null | undefined) => (v == null ? '—' : `${String(v).replace('.', ',')} hari`);
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

function Bar({ v, tone = 'acc' }: { v: number | null | undefined; tone?: 'acc' | 'ok' | 'bad' | 'mute' }) {
  const w = Math.max(0, Math.min(100, v || 0));
  return (
    <div className="up-bar" aria-hidden="true">
      <i className={`up-${tone}`} style={{ width: `${w}%` }} />
    </div>
  );
}

function Kpi({ label, value, sub, bar, tone }: { label: string; value: string; sub?: string; bar?: number | null; tone?: 'ok' | 'bad' }) {
  return (
    <div className="up-card up-kpi">
      <div className="up-lab">{label}</div>
      <div className="up-big">{value}</div>
      {bar !== undefined && <Bar v={bar} />}
      {sub && <div className={`up-sub${tone ? ` up-t-${tone}` : ''}`}>{sub}</div>}
    </div>
  );
}

function Row({ k, v, bar, tone }: { k: string; v: string; bar?: number | null; tone?: 'acc' | 'ok' | 'bad' | 'mute' }) {
  return (
    <>
      <div className="up-row">
        <span>{k}</span>
        <b>{v}</b>
      </div>
      {bar !== undefined && <Bar v={bar} tone={tone} />}
    </>
  );
}

/** Kartu & panel penjualan (Sales, atau bagian Penjualan pribadi BM). */
function SalesBlock({ s, p, title }: { s: SalesStats; p: UserProfile; title?: string }) {
  const tr = useT();
  const avgCab = p.comparison?.avg;
  const maxM = Math.max(1, ...s.monthly.map((m) => Math.max(m.omzet, m.target)));
  const maxStage = Math.max(1, ...s.stages.map((x) => x.count));
  const lossTotal = s.lossFactors.reduce((a, f) => a + f.count, 0);
  return (
    <>
      {title && <h3 className="up-h2" id="up-pribadi">{title}</h3>}
      <div className="up-kpis">
        <Kpi label={tr('Omzet vs target')} value={rpShort(s.omzet)} bar={s.targetPct} sub={s.target ? `${pc(s.targetPct)} ${tr('dari')} ${rpShort(s.target)}${p.manager?.personalShare != null && title ? ` · ${pc(p.manager.personalShare)} ${tr('omzet cabang')}` : ''}` : tr('Target belum diisi')} />
        <Kpi label={tr('Pipeline aktif')} value={rpShort(s.pipelineValue)} sub={`${s.pipelineCount} ${tr('prospek · tahap 1–4')}`} />
        <Kpi label={tr('Win rate')} value={pc(s.winRate)} sub={`${s.won} ${tr('menang')} / ${s.lost} ${tr('kalah')}${avgCab?.winRate != null ? ` · ${tr('cabang')} ${pc(avgCab.winRate)}` : ''}`} tone={s.winRate != null && avgCab?.winRate != null ? (s.winRate >= avgCab.winRate ? 'ok' : 'bad') : undefined} />
        <Kpi label={tr('Follow-up tepat waktu')} value={pc(s.fuOnTimePct)} sub={`${s.fuOverdue} ${tr('terlambat dari')} ${s.fuActive}`} tone={s.fuOverdue ? 'bad' : undefined} />
        <Kpi label={tr('Kunjungan')} value={String(s.visits)} sub={`${tr('tugas')} ${s.tasks.given} · ${s.tasks.rescheduled} ${tr('dijadwal ulang')}`} />
        <Kpi label={tr('Prospek macet > 14 hari')} value={String(s.stale.count)} sub={rpShort(s.stale.value)} tone={s.stale.count ? 'bad' : undefined} />
      </div>

      <div className="up-flex">
        <section className="up-card up-grow">
          <h4 className="up-h">{tr('Omzet terfaktur vs target')}</h4>
          <div className="up-chart" role="img" aria-label={tr('Omzet terfaktur per bulan')}>
            {s.monthly.map((m) => (
              <div key={m.periode} className="up-col">
                <div className="up-colv">{m.omzet ? rpShort(m.omzet).replace('Rp ', '') : '0'}</div>
                <div className="up-colbox">
                  {m.target > 0 && <i className="up-tgt" style={{ bottom: `${(m.target / maxM) * 100}%` }} title={`${tr('Target')} ${rpShort(m.target)}`} />}
                  <i className={`up-colbar${m.target && m.omzet >= m.target ? ' up-hit' : ''}`} style={{ height: `${(m.omzet / maxM) * 100}%` }} />
                </div>
                <div className="up-colk">{bln(m.periode)}</div>
              </div>
            ))}
          </div>
          <div className="up-note">{tr('Garis tipis = target bulan itu. Batang amber = target tercapai.')} GIT {rpShort(s.git)}</div>
        </section>
        <section className="up-card up-side">
          <h4 className="up-h">{tr('Ringkasan otomatis')}</h4>
          <Notes p={p} />
        </section>
      </div>

      <div className="up-grid3">
        <section className="up-card">
          <h4 className="up-h">{tr('Pipeline per tahap')}</h4>
          {s.stages.map((x) => (
            <Row key={x.status} k={`${x.status} ${tr(STATUS_META[x.status]?.label || '')}`} v={`${x.count} · ${tr('rata')} ${Math.round(x.avgDays)} ${tr('hari')}`} bar={(x.count / maxStage) * 100} tone="mute" />
          ))}
        </section>
        <section className="up-card">
          <h4 className="up-h">{tr('Disiplin kerja')}</h4>
          <Row k={tr('Follow-up tepat waktu')} v={pc(s.fuOnTimePct)} bar={s.fuOnTimePct} tone={(s.fuOnTimePct ?? 100) >= 80 ? 'ok' : 'acc'} />
          <Row k={tr('Kelengkapan isian prospek')} v={pc(s.completenessPct)} bar={s.completenessPct} tone={(s.completenessPct ?? 100) >= 80 ? 'ok' : 'acc'} />
          <Row k={tr('Hari dengan catatan aktivitas')} v={`${pc(s.activityDaysPct)} (${s.activityDays}/${s.workDays})`} bar={s.activityDaysPct} tone={(s.activityDaysPct ?? 100) >= 70 ? 'ok' : 'bad'} />
          <Row k={tr('Tugas kunjungan selesai')} v={`${s.tasks.done} / ${s.tasks.given}`} />
          <Row k={tr('RFQ dibuat / penawaran dikirim')} v={`${s.rfqCount} / ${s.quotesSent}`} />
        </section>
        <section className="up-card">
          <h4 className="up-h">{tr('Hasil & QCD')}</h4>
          <Row k={tr('Menang / kalah')} v={`${s.won} / ${s.lost}`} />
          <div className="up-lab up-mt">{tr('Faktor kalah')}</div>
          {lossTotal ? (
            <div className="up-stack">
              {s.lossFactors.slice(0, 4).map((f, i) => (
                <div key={f.key} className={`up-seg up-seg${i}`} style={{ width: `${(f.count / lossTotal) * 100}%` }} title={`${tr(f.label)}: ${f.count}`}>
                  {(f.count / lossTotal) * 100 >= 18 ? `${tr(f.label)} ${Math.round((f.count / lossTotal) * 100)}%` : ''}
                </div>
              ))}
            </div>
          ) : (
            <div className="up-note">{tr('Belum ada Lose Order di periode ini.')}</div>
          )}
          <div className="up-lab up-mt">{tr('Kompetitor yang paling sering menang')}</div>
          <div className="up-small">{s.competitors.length ? s.competitors.map((c) => `${c.name} · ${c.count}×`).join(' · ') : '—'}</div>
          <div className="up-lab up-mt">{tr('Segmen (nilai pipeline + deal)')}</div>
          {s.segments.map((g) => (
            <Row key={g.name} k={tr(g.name)} v={pc(g.pct)} bar={g.pct} tone="mute" />
          ))}
        </section>
      </div>

      {p.comparison && (
        <section className="up-card">
          <h4 className="up-h">{tr('Posisi dibanding cabang')}</h4>
          <div className="up-cmp">
            <Cmp k={tr('Capaian target')} v={s.targetPct} a={p.comparison.avg.targetPct} r={p.comparison.rank?.targetPct} n={p.comparison.rank?.n} max={150} />
            <Cmp k={tr('Win rate')} v={s.winRate} a={p.comparison.avg.winRate} r={p.comparison.rank?.winRate} n={p.comparison.rank?.n} max={100} />
            <Cmp k={tr('Follow-up tepat waktu')} v={s.fuOnTimePct} a={p.comparison.avg.fuOnTimePct} r={p.comparison.rank?.fuOnTimePct} n={p.comparison.rank?.n} max={100} />
          </div>
          <div className="up-note">{tr('● posisi user · garis abu = rata-rata cabang. Ke kanan = lebih baik.')}</div>
        </section>
      )}
    </>
  );
}

function Cmp({ k, v, a, r, n, max }: { k: string; v: number | null; a: number | null; r?: number; n?: number; max: number }) {
  const tr = useT();
  const at = (x: number | null) => `${Math.max(0, Math.min(100, ((x || 0) / max) * 100))}%`;
  return (
    <>
      <span>{k}</span>
      <div className="up-track">
        {a != null && <i className="up-avg" style={{ left: at(a) }} />}
        {v != null && <i className="up-dot" style={{ left: at(v) }} />}
      </div>
      <span className="up-r">{pc(v)}{r && n ? ` · ${r} ${tr('dari')} ${n}` : ''}</span>
    </>
  );
}

function Notes({ p }: { p: UserProfile }) {
  const tr = useT();
  return (
    <>
      <div className="up-lab up-t-ok">{tr('Kekuatan')}</div>
      {p.strengths.length ? (
        <ul className="up-ul">
          {p.strengths.map((x) => <li key={x}>{x}</li>)}
        </ul>
      ) : (
        <p className="up-note">—</p>
      )}
      <div className="up-lab up-t-bad">{tr('Perlu perhatian')}</div>
      {p.attention.length ? (
        <ul className="up-ul">
          {p.attention.map((x) => <li key={x}>{x}</li>)}
        </ul>
      ) : (
        <p className="up-note">{tr('Tidak ada catatan.')}</p>
      )}
    </>
  );
}

export function TeamTable({ rows, onOpen }: { rows: TeamRow[]; onOpen: (r: TeamRow) => void }) {
  const tr = useT();
  return (
    <div className="up-tablewrap">
      <table className="up-table">
        <thead>
          <tr>
            <th>{tr('Nama')}</th>
            <th>{tr('Role')}</th>
            <th>{tr('Cabang')}</th>
            <th style={{ width: 190 }}>{tr('Capaian / kecepatan')}</th>
            <th>{tr('Win rate')}</th>
            <th>{tr('FU tepat waktu')}</th>
            <th>{tr('Perlu perhatian')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.userId} className={r.isSelf ? 'up-self' : ''}>
              <td>
                <b>{r.name}</b> {r.isSelf && <span className="up-tag">{tr('saya')}</span>}
              </td>
              <td>{tr(ROLE_LABELS[r.role] || r.role)}{r.kind === 'bm' ? ` · ${tr('pribadi')}` : ''}</td>
              <td>{r.cabang || '—'}</td>
              <td>
                {r.kind === 'salesadmin' ? (
                  `DO → faktur ${dy(r.adminDoToFaktur)}`
                ) : (
                  <div className="up-inline">
                    <Bar v={r.targetPct} />
                    {pc(r.targetPct)}
                  </div>
                )}
              </td>
              <td>{r.kind === 'salesadmin' ? '—' : pc(r.winRate)}</td>
              <td>{r.kind === 'salesadmin' ? '—' : pc(r.fuOnTimePct)}</td>
              <td className={r.attention ? 'up-t-bad' : ''}>{r.attention || '—'}</td>
              <td>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => onOpen(r)}>
                  {tr('Lihat profil')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProfileView({ p, onOpenUser }: { p: UserProfile; onOpenUser?: (id: string) => void }) {
  const tr = useT();
  const [tab, setTab] = useState<'manajer' | 'pribadi'>('manajer');
  const role = tr(ROLE_LABELS[p.user.role] || p.user.role);
  const head = (
    <div className="up-head">
      <div className={`up-ava up-ava-${p.kind}`} aria-hidden="true">{initials(p.user.name)}</div>
      <div>
        <div className="up-name">{p.user.name}</div>
        <div className="up-meta">
          {role} · {tr('Cabang')} {p.user.cabang || '—'}
          {p.user.reg != null ? ` · Regional ${p.user.reg}` : ''} · {tr('data')} {p.months} {tr('bulan')} ({bln(p.periodes[0])}–{bln(p.periodes[p.periodes.length - 1])} {p.periodes[p.periodes.length - 1].slice(0, 4)})
        </div>
      </div>
    </div>
  );

  if (p.kind === 'salesadmin' && p.admin) {
    const a = p.admin;
    const maxM = Math.max(1, ...a.monthly.map((m) => Math.max(m.doCount, m.fakturCount)));
    const lag = (k: string, v: number | null, lim: number) => (
      <>
        <span>{k}</span>
        <div className="up-track up-track-lg">
          {v != null && <i className={`up-fill ${v <= lim * 0.8 ? 'up-ok' : v <= lim ? 'up-acc' : 'up-bad'}`} style={{ width: `${Math.min(100, (v / (lim * 2)) * 100)}%` }} />}
          <i className="up-lim" style={{ left: '50%' }} />
        </div>
        <span className="up-r">
          {dy(v)} / {String(lim).replace('.', ',')}
        </span>
      </>
    );
    return (
      <div className="up-wrap">
        {head}
        <div className="up-kpis">
          <Kpi label={tr('PO dikonfirmasi')} value={String(a.poConfirmed)} sub={`${tr('rata')} ${dy(a.poAvgDays)}`} />
          <Kpi label={tr('PO lewat 1 hari')} value={String(a.poOver1)} tone={a.poOver1 ? 'bad' : undefined} sub={tr('dari tanggal PO')} />
          <Kpi label={tr('DO dicatat')} value={String(a.doCount)} sub={`SJ → DO ${dy(a.sjToDoAvg)}`} />
          <Kpi label="DO → faktur" value={dy(a.doToFakturAvg)} sub={`${tr('cabang')} ${a.cabang}`} />
          <Kpi label={tr('Koreksi pengiriman')} value={String(a.corrections)} sub={`${pc(a.correctionPct)} ${tr('dari DO')}`} />
          <Kpi label={tr('DO belum terfaktur')} value={String(a.queue.git)} sub={a.queue.oldestGitDays != null ? `${tr('tertua')} ${a.queue.oldestGitDays} ${tr('hari')}` : ''} tone={(a.queue.oldestGitDays || 0) > 7 ? 'bad' : undefined} />
        </div>
        <div className="up-flex">
          <section className="up-card up-grow">
            <h4 className="up-h">{tr('Waktu proses per tahap vs batas')}</h4>
            <div className="up-cmp">
              {lag(tr('Tanggal PO → PO dikonfirmasi'), a.poAvgDays, 1)}
              {lag(tr('Surat jalan → DO dicatat'), a.sjToDoAvg, 1)}
              {lag('DO → faktur', a.doToFakturAvg, 2.5)}
            </div>
            <div className="up-note">{tr('Garis hitam = batas waktu. Batas DO → faktur 2,5 hari masih usulan.')}</div>
          </section>
          <section className="up-card up-side">
            <h4 className="up-h">{tr('Antrian sekarang')}</h4>
            <Row k={tr('PO belum dikonfirmasi')} v={String(a.queue.poUnconfirmed)} />
            <Row k={tr('DO terkirim belum faktur (GIT)')} v={String(a.queue.git)} />
            <Row k={tr('Faktur lewat bulan kirim')} v={String(a.fakturLate)} />
          </section>
        </div>
        <div className="up-flex">
          <section className="up-card up-grow">
            <h4 className="up-h">{tr('DO & faktur per bulan')}</h4>
            <div className="up-chart up-chart-sm" role="img" aria-label={tr('DO dan faktur per bulan')}>
              {a.monthly.map((m) => (
                <div key={m.periode} className="up-col">
                  <div className="up-colbox up-pair">
                    <i className="up-colbar" style={{ height: `${(m.doCount / maxM) * 100}%` }} title={`DO ${m.doCount}`} />
                    <i className="up-colbar up-hit" style={{ height: `${(m.fakturCount / maxM) * 100}%` }} title={`${tr('Faktur')} ${m.fakturCount}`} />
                  </div>
                  <div className="up-colk">{bln(m.periode)}</div>
                </div>
              ))}
            </div>
            <div className="up-note">■ {tr('DO dicatat')} · <span className="up-t-acc">■</span> {tr('DO difaktur')}</div>
          </section>
          <section className="up-card up-side">
            <Notes p={p} />
          </section>
        </div>
      </div>
    );
  }

  if (p.kind === 'bm' && p.manager) {
    const m = p.manager;
    return (
      <div className="up-wrap">
        {head}
        <div className="up-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'manajer'} className={tab === 'manajer' ? 'on' : ''} onClick={() => setTab('manajer')}>
            {tr('Sebagai manajer cabang')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'pribadi'} className={tab === 'pribadi' ? 'on' : ''} onClick={() => setTab('pribadi')}>
            {tr('Penjualan pribadi')}
          </button>
        </div>
        {tab === 'pribadi' ? (
          p.sales ? (
            <SalesBlock s={p.sales} p={p} />
          ) : (
            <p className="up-note">{tr('BM ini belum punya kode SE, jadi penjualan pribadinya belum bisa dihitung.')}</p>
          )
        ) : (
          <>
            <div className="up-kpis">
              <Kpi label={tr('Omzet cabang vs target')} value={rpShort(m.omzet)} bar={m.targetPct} sub={m.target ? `${pc(m.targetPct)} ${tr('dari')} ${rpShort(m.target)} · ${tr('termasuk omzet pribadi BM')}` : tr('Target cabang belum diisi')} />
              <Kpi label={tr('Win rate cabang')} value={pc(m.winRate)} />
              <Kpi label={tr('Jawab persetujuan diskon')} value={m.approvals.avgHours != null ? `${String(m.approvals.avgHours).replace('.', ',')} ${tr('jam')}` : '—'} sub={`${m.approvals.setuju} ${tr('disetujui')} · ${m.approvals.tolak} ${tr('ditolak')}`} />
              <Kpi label={tr('Masalah selesai ≤ 4 hari')} value={pc(m.issues.doneIn4Pct)} sub={`${m.issues.escalated} ${tr('tereskalasi')}`} tone={m.issues.escalated ? 'bad' : undefined} />
              <Kpi label={tr('Prospek macet > 14 hari')} value={String(m.stale.count)} sub={`${rpShort(m.stale.value)} · ${m.stale.nudged} ${tr('sudah ada follow-up baru')}`} tone={m.stale.count > m.stale.nudged ? 'bad' : undefined} />
              <Kpi label={tr('Tugas kunjungan diberikan')} value={String(m.tasksGiven.given)} sub={`${m.tasksGiven.done} ${tr('selesai')}`} />
            </div>
            {p.team && (
              <section className="up-card">
                <h4 className="up-h">{tr('Tim penjualan cabang (termasuk BM)')}</h4>
                <TeamTable rows={p.team.map((r) => ({ ...r, isSelf: r.userId === p.user.id }))} onOpen={(r) => (r.userId === p.user.id ? setTab('pribadi') : onOpenUser?.(r.userId))} />
              </section>
            )}
            <div className="up-grid3">
              <section className="up-card">
                <h4 className="up-h">{tr('Persetujuan')}</h4>
                <Row k={tr('Diskon disetujui / ditolak')} v={`${m.approvals.setuju} / ${m.approvals.tolak}`} />
                <Row k={tr('Dijawab ≤ 4 jam')} v={pc(m.approvals.under4hPct)} bar={m.approvals.under4hPct} tone="ok" />
                <Row k={tr('Lewat 1 hari')} v={String(m.approvals.late)} />
                <Row k={tr('Persetujuan masalah dijawab')} v={`${m.issueApprovals.answered} / ${m.issueApprovals.asked}`} />
              </section>
              <section className="up-card">
                <h4 className="up-h">{tr('Masalah pipeline')}</h4>
                <Row k={tr('Masalah di cabang')} v={String(m.issues.processed)} />
                <Row k={tr('Rata-rata sampai ditangani')} v={dy(m.issues.avgHandleDays)} />
                <Row k={tr('Rata-rata sampai selesai')} v={dy(m.issues.avgDoneDays)} />
                <Row k={tr('Selesai ≤ 4 hari')} v={pc(m.issues.doneIn4Pct)} bar={m.issues.doneIn4Pct} />
                <Row k={tr('Kategori terbanyak')} v={m.issues.topKategori || '—'} />
              </section>
              <section className="up-card">
                <h4 className="up-h">{tr('Pengawasan tim')}</h4>
                <Row k={tr('Rencana mingguan direview')} v={`${m.plans.reviewed} / ${m.plans.submitted}`} bar={m.plans.submitted ? (m.plans.reviewed / m.plans.submitted) * 100 : null} tone="ok" />
                <Row k={tr('Prospek macet sudah ada follow-up baru')} v={`${m.stale.nudged} / ${m.stale.count}`} bar={m.stale.count ? (m.stale.nudged / m.stale.count) * 100 : null} tone="bad" />
                <Row k={tr('Lead Marketing ditunjuk ≤ 1 hari')} v={`${m.leads.assignedSameDay} / ${m.leads.total}`} />
                <Row k={tr('Tugas kunjungan selesai')} v={`${m.tasksGiven.done} / ${m.tasksGiven.given}`} />
              </section>
            </div>
            <section className="up-card">
              <Notes p={p} />
            </section>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="up-wrap">
      {head}
      {p.sales ? <SalesBlock s={p.sales} p={p} /> : <p className="up-note">{tr('User ini belum punya kode SE, jadi data penjualannya belum bisa dihitung.')}</p>}
    </div>
  );
}
