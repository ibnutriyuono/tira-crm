'use client';

import { useRouter } from 'next/navigation';
import { canSwitchWorkspace } from '@/lib/roles';
import { useDataStore } from '@/store/useDataStore';
import { useT } from '@/store/useLangStore';

/**
 * Tombol pindah ruang kerja untuk VP: UI CRM (pipeline sales) <-> UI SCM
 * (Purchasing). Tampil di kepala setiap tampilan (menu atas, tampilan baru,
 * HP, halaman Purchasing); tidak tampil untuk role lain.
 */
export function WorkspaceSwitch({ current, variant = 'dark' }: { current: 'crm' | 'scm'; variant?: 'dark' | 'light' | 'compact' }) {
  const tr = useT();
  const router = useRouter();
  const role = useDataStore((s) => s.currentUser?.role);
  if (!canSwitchWorkspace(role)) return null;
  const go = (to: 'crm' | 'scm') => {
    if (to === current) return;
    router.push(to === 'crm' ? '/' : '/purchasing');
  };
  return (
    <div className={`ws-switch ws-${variant}`} role="group" aria-label={tr('Pindah ruang kerja')}>
      <button type="button" className={current === 'crm' ? 'on' : ''} aria-pressed={current === 'crm'} onClick={() => go('crm')} title={tr('UI CRM: pipeline penjualan, customer, penawaran')}>
        {tr('CRM')}
      </button>
      <button type="button" className={current === 'scm' ? 'on' : ''} aria-pressed={current === 'scm'} onClick={() => go('scm')} title={tr('UI SCM: Purchasing, RFQ, FUP A / B, PO Indent')}>
        {variant === 'compact' ? tr('SCM') : tr('SCM · Purchasing')}
      </button>
    </div>
  );
}
