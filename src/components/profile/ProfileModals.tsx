'use client';

import { useEffect, useState } from 'react';
import { Modal } from '../Modal';
import { api } from '@/lib/api-client';
import { PROFILE_MONTHS, type TeamPerf, type UserProfile } from '@/lib/user-profile';
import { isGmLevel } from '@/lib/roles';
import { useDataStore } from '@/store/useDataStore';
import { useUiStore } from '@/store/useUiStore';
import { useT } from '@/store/useLangStore';
import { ProfileView, TeamTable } from './ProfileView';

function Periode({ months, onChange }: { months: number; onChange: (m: number) => void }) {
  const tr = useT();
  return (
    <div className="up-pills" role="group" aria-label={tr('Periode')}>
      {PROFILE_MONTHS.map((m) => (
        <button key={m} type="button" className={m === months ? 'on' : ''} aria-pressed={m === months} onClick={() => onChange(m)}>
          {m === 1 ? tr('Bulan ini') : `${m} ${tr('bulan')}`}
        </button>
      ))}
    </div>
  );
}

/** Profil User: Profil Saya (userProfileId null) atau profil bawahan. */
export function UserProfileModal() {
  const tr = useT();
  const modal = useUiStore((s) => s.modal);
  const id = useUiStore((s) => s.userProfileId);
  const ret = useUiStore((s) => s.userProfileReturn);
  const prev = useUiStore((s) => s.userProfilePrev);
  const [months, setMonths] = useState(6);
  const [data, setData] = useState<UserProfile | null>(null);
  const [err, setErr] = useState('');
  const show = modal === 'userProfile';
  useEffect(() => {
    if (!show) return;
    let alive = true;
    setErr('');
    setData(null);
    api
      .get<UserProfile>(`/api/user-profiles/${id || 'me'}?months=${months}`)
      .then((r) => alive && setData(r))
      .catch((e: Error) => alive && setErr(e.message || 'Gagal memuat profil.'));
    return () => {
      alive = false;
    };
  }, [show, id, months]);
  const close = () => {
    if (prev.length) {
      useUiStore.setState({ userProfileId: prev[prev.length - 1], userProfilePrev: prev.slice(0, -1) });
      return;
    }
    useUiStore.setState({ userProfileId: null, userProfileReturn: null, userProfilePrev: [] });
    if (ret) useUiStore.getState().openModal(ret);
    else useUiStore.getState().closeModal();
  };
  const title = data ? (data.isSelf ? tr('Profil Saya') : `${tr('Profil')} · ${data.user.name}`) : id ? tr('Profil') : tr('Profil Saya');
  return (
    <Modal
      show={show}
      onClose={close}
      title={title}
      xwide
      footer={
        <>
          <button
            type="button"
            className="btn btn-outline"
            disabled={!data}
            onClick={() => {
              document.body.classList.add('up-printing');
              window.print();
              setTimeout(() => document.body.classList.remove('up-printing'), 500);
            }}
          >
            {tr('Cetak profil')}
          </button>
          <button type="button" className="btn btn-outline" onClick={close}>
            {ret || prev.length ? tr('← Kembali') : tr('Tutup')}
          </button>
        </>
      }
    >
      <div className="up-toolbar">
        <Periode months={months} onChange={setMonths} />
        {data && <span className="up-note">{tr('Dihitung dari data CRM saat dibuka. HPP dan margin tidak dipakai.')}</span>}
      </div>
      {err ? <p className="up-t-bad">{err}</p> : data ? <div className="up-print"><ProfileView p={data} onOpenUser={(uid) => useUiStore.setState({ userProfileId: uid, userProfilePrev: [...prev, id] })} /></div> : <p className="up-note">{tr('Memuat profil…')}</p>}
    </Modal>
  );
}

/** Kinerja Tim: daftar orang dalam cakupan atasan. */
export function TeamPerfModal() {
  const tr = useT();
  const modal = useUiStore((s) => s.modal);
  const me = useDataStore((s) => s.currentUser);
  const [months, setMonths] = useState(6);
  const [cabang, setCabang] = useState('');
  const [role, setRole] = useState<'all' | 'seller' | 'salesadmin'>('all');
  const [data, setData] = useState<TeamPerf | null>(null);
  const [err, setErr] = useState('');
  const show = modal === 'teamPerf';
  useEffect(() => {
    if (!show) return;
    let alive = true;
    setErr('');
    api
      .get<TeamPerf>(`/api/user-profiles?months=${months}${cabang ? `&cabang=${encodeURIComponent(cabang)}` : ''}`)
      .then((r) => alive && setData(r))
      .catch((e: Error) => alive && setErr(e.message || 'Gagal memuat data.'));
    return () => {
      alive = false;
    };
  }, [show, months, cabang]);
  const close = () => useUiStore.getState().closeModal();
  const rows = (data?.rows || []).filter((r) => role === 'all' || (role === 'salesadmin' ? r.kind === 'salesadmin' : r.kind !== 'salesadmin'));
  const wide = isGmLevel(me?.role) || me?.role === 'admin';
  const s = data?.summary;
  return (
    <Modal show={show} onClose={close} title={tr('Kinerja Tim')} xwide footer={<button type="button" className="btn btn-outline" onClick={close}>{tr('Tutup')}</button>}>
      <div className="up-toolbar">
        <div className="up-pills" role="group" aria-label={tr('Role')}>
          {(
            [
              ['all', tr('Semua')],
              ['seller', tr('Sales & BM')],
              ['salesadmin', tr('Admin Sales')],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" className={role === k ? 'on' : ''} aria-pressed={role === k} onClick={() => setRole(k)}>
              {l}
            </button>
          ))}
        </div>
        <Periode months={months} onChange={setMonths} />
        {wide && (
          <label className="up-note">
            {tr('Cabang')}{' '}
            <select value={cabang} onChange={(e) => setCabang(e.target.value)}>
              <option value="">{tr('Semua cabang')}</option>
              {(data?.cabangs || []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {err && <p className="up-t-bad">{err}</p>}
      {!data && !err && <p className="up-note">{tr('Memuat…')}</p>}
      {data && s && (
        <div className="up-wrap">
          <div className="up-note">{data.scopeLabel}</div>
          <div className="up-kpis up-kpis4">
            <div className="up-card up-kpi"><div className="up-lab">{tr('Capaian target')}</div><div className="up-big">{s.cabangTargetPct == null ? '—' : `${String(s.cabangTargetPct).replace('.', ',')}%`}</div></div>
            <div className="up-card up-kpi"><div className="up-lab">{tr('Di atas target')}</div><div className="up-big">{s.aboveTarget} / {s.salesCount}</div></div>
            <div className="up-card up-kpi"><div className="up-lab">{tr('Perlu perhatian')}</div><div className={`up-big${s.attention ? ' up-t-bad' : ''}`}>{s.attention} {tr('orang')}</div></div>
            <div className="up-card up-kpi"><div className="up-lab">{tr('Prospek macet > 14 hari')}</div><div className="up-big">{s.stale.count}</div></div>
          </div>
          <TeamTable rows={rows} onOpen={(r) => useUiStore.setState({ modal: 'userProfile', userProfileId: r.isSelf ? null : r.userId, userProfileReturn: 'teamPerf', userProfilePrev: [] })} />
          <div className="up-note">{tr('Klik Lihat profil untuk rincian. Sales dan Admin Sales membuka rapornya sendiri lewat Profil Saya.')}</div>
        </div>
      )}
    </Modal>
  );
}
