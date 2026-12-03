'use client';

import { useMemo, useState } from 'react';
import { Modal } from '../Modal';
import { NotifSettingsPanel } from '../NotifSettingsPanel';
import { IconBag, IconCalendar, IconChat, IconCheck, IconFlag, IconMail, IconRfq, IconTarget, IconTrash } from '../icons';
import { api } from '@/lib/api-client';
import { openPurchDoc } from '@/hooks/useCrmSocket';
import { useDataStore } from '@/store/useDataStore';
import { useUiStore } from '@/store/useUiStore';
import type { AppNotification, NotificationType } from '@/lib/types';

import { useT } from '@/store/useLangStore';
const NOTIF_META: Record<NotificationType, { icon: () => React.JSX.Element; color: string }> = {
  rfq_new: { icon: IconRfq, color: 'steel' },
  fupa_new: { icon: IconBag, color: 'steel' },
  fupa_submitted: { icon: IconBag, color: 'amber' },
  rfq_answered: { icon: IconCheck, color: 'green' },
  fupa_answered: { icon: IconCheck, color: 'green' },
  rfq_done: { icon: IconCheck, color: 'green' },
  fupa_done: { icon: IconCheck, color: 'green' },
  rfq_chat: { icon: IconChat, color: 'amber' },
  fupa_chat: { icon: IconChat, color: 'amber' },
  fupb_chat: { icon: IconChat, color: 'amber' },
  rfq_cancelled: { icon: IconTrash, color: 'rust' },
  fupa_cancelled: { icon: IconTrash, color: 'rust' },
  trip_submitted: { icon: IconCalendar, color: 'amber' },
  trip_approved: { icon: IconCheck, color: 'green' },
  trip_rejected: { icon: IconTrash, color: 'rust' },
  trip_scheduled: { icon: IconCalendar, color: 'steel' },
  trip_cancelled: { icon: IconTrash, color: 'rust' },
  kam_cross_branch: { icon: IconCalendar, color: 'amber' },
  target_allocate: { icon: IconTarget, color: 'rust' },
  target_assigned: { icon: IconTarget, color: 'green' },
  admin_task: { icon: IconCheck, color: 'amber' },
  prospect_chat: { icon: IconChat, color: 'amber' },
  followup_due: { icon: IconCalendar, color: 'steel' },
  followup_overdue: { icon: IconCalendar, color: 'rust' },
  issue_proposed: { icon: IconFlag, color: 'violet' },
  issue_new: { icon: IconFlag, color: 'rust' },
  issue_update: { icon: IconCheck, color: 'steel' },
  issue_escalated: { icon: IconFlag, color: 'rust' },
  issue_approval: { icon: IconCheck, color: 'violet' },
  announcement: { icon: IconMail, color: 'amber' },
  po_eta: { icon: IconCalendar, color: 'amber' },
  po_arrived: { icon: IconBag, color: 'green' },
  visit_assigned: { icon: IconFlag, color: 'steel' },
  visit_update: { icon: IconCheck, color: 'green' },
  visit_plan: { icon: IconCalendar, color: 'violet' },
  ops_escalated: { icon: IconFlag, color: 'rust' },
  margin_request: { icon: IconFlag, color: 'violet' },
  margin_decided: { icon: IconFlag, color: 'green' },
  kontrak_request: { icon: IconFlag, color: 'violet' },
  kontrak_decided: { icon: IconFlag, color: 'green' },
  kontrak_reminder: { icon: IconFlag, color: 'amber' },
  handover: { icon: IconFlag, color: 'violet' },
  fupb_new: { icon: IconBag, color: 'steel' },
  fupb_status: { icon: IconFlag, color: 'amber' },
  prospect_duplicate: { icon: IconFlag, color: 'amber' },
  lead_new: { icon: IconFlag, color: 'violet' },
  lead_update: { icon: IconFlag, color: 'steel' },
  lead_overdue: { icon: IconFlag, color: 'rust' },
  faktur_mismatch: { icon: IconFlag, color: 'rust' },
};

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (diffSec < 60) return 'Baru saja';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} menit lalu`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} jam lalu`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} hari lalu`;
  return new Date(iso).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

/**
 * Buka dokumen sebuah notifikasi (dipakai daftar Notifikasi dan link
 * "Buka di CRM" dari email, lihat useNotifDeepLink) — tandai dibaca dulu.
 */
export function openNotification(n: AppNotification) {
  if (!n.readAt) {
    useDataStore.getState().markNotificationRead(n.id);
    api.patch(`/api/notifications/${n.id}`, {}).catch(() => {});
  }
  // Pengumuman dari Admin / GM: cukup ditandai dibaca, isinya sudah tampil di daftar.
  if (n.entity === 'announcement') return;
  if (n.entity === 'salesDashboard') {
    useUiStore.getState().openModal('fakturCheck');
    return;
  }
  if (n.entity === 'fupb') {
    useUiStore.setState({ fupbCtx: { id: n.entityId, view: 'detail' } });
    useUiStore.getState().openModal('fupb');
    return;
  }
  if (n.entity === 'handover') {
    useUiStore.setState({ handoverCtx: { id: n.entityId, view: 'detail' } });
    useUiStore.getState().openModal('handover');
    return;
  }
  if (n.entity === 'kontrak') {
    useUiStore.setState({ kontrakCtx: { id: n.entityId, view: 'detail' } });
    useUiStore.getState().openModal('kontrak');
    return;
  }
  if (n.type === 'margin_request') {
    // VP: daftar persetujuan margin di Ruang Pimpinan.
    useUiStore.getState().openModal('leadDesk');
    return;
  }
  if (n.type === 'margin_decided' && n.entity === 'fupa') {
    useUiStore.setState({ fupaCtx: { fupaId: n.entityId, sourceRfqId: null, prospectId: null } });
    useUiStore.getState().openModal('fupa');
    return;
  }
  if (n.type === 'margin_decided') {
    useUiStore.setState({ quotationProspectId: n.entityId });
    useUiStore.getState().openModal('quotation');
    return;
  }
  if (n.entity === 'prospect' && (n.type === 'po_eta' || n.type === 'po_arrived')) {
    const role = useDataStore.getState().currentUser?.role;
    // Purchasing (dan pimpinan Operation di ruang kerja Purchasing) membuka tab PO Indent; role lain Status Item prospek itu.
    const inPurch = typeof window !== 'undefined' && window.location.pathname.startsWith('/purchasing');
    if (role === 'purchasing' || role === 'purchasing05' || inPurch) useUiStore.setState({ purchTabFocus: 'indent' });
    else useUiStore.setState({ itemFlowCtx: { prospectId: n.entityId }, modal: 'itemFlow' });
    return;
  }
  if (n.entity === 'visitTask' || n.entity === 'visitPlan') {
    useUiStore.setState({ visitFocus: { kind: n.entity === 'visitTask' ? 'task' : 'plan', id: n.entityId } });
    useUiStore.getState().openModal('visitTasks');
    return;
  }
  if (n.entity === 'prospect') {
    useUiStore.setState({ editProspectId: n.entityId });
    useUiStore.getState().openModal('prospectForm');
    return;
  }
  if (n.entity === 'issue') {
    // Masalah pipeline: Purchasing membuka tab ⚑ Masalah di halamannya, role lain papan Masalah Pipeline.
    useUiStore.setState({ issueFocus: { id: n.entityId } });
    const role = useDataStore.getState().currentUser?.role;
    if (role !== 'purchasing' && role !== 'purchasing05') useUiStore.getState().openModal('pipelineIssues');
    return;
  }
  if (n.entity === 'activity') {
    // Rencana follow-up: buka Aktivitas Harian di tanggal rencana itu.
    useUiStore.setState({ activityFocus: { id: n.entityId } });
    useUiStore.getState().openModal('salesActivity');
    return;
  }
  if (n.entity === 'target') {
    useUiStore.getState().openModal('forecast');
    return;
  }
  if (n.entity === 'visitTrip') {
    useUiStore.setState({ visitTripOpenId: n.entityId });
    useUiStore.getState().openModal('visitTrip');
    return;
  }
  // openPurchDoc already branches per role: purchasing goes straight to
  // their dedicated page's inline detail, everyone else gets the
  // Purchasing modal opened for them — same helper the toast onClick
  // handlers use, so this must not duplicate that logic here.
  openPurchDoc(n.entity === 'rfq' ? 'RFQ' : 'FUPA', n.entityId);
}

/**
 * The persistent counterpart to the toasts fired in useCrmSocket.ts — those
 * disappear after a few seconds and only reach someone who's online at that
 * exact moment. Every notification row created server-side (see
 * lib/notify.ts) lands here too, so it's still findable later. Clicking a
 * row reuses openPurchDoc, the exact same navigation the toasts already use,
 * so both paths always land on the same screen.
 */
export function NotificationsModal() {
  const tr = useT();
  const show = useUiStore((s) => s.modal === 'notifications');
  const closeModal = useUiStore((s) => s.closeModal);
  const toast = useDataStore((s) => s.toast);

  const notifications = useDataStore((s) => s.notifications);
  const markAllNotificationsRead = useDataStore((s) => s.markAllNotificationsRead);

  const [filter, setFilter] = useState<'semua' | 'belum'>('semua');
  const [pengaturan, setPengaturan] = useState(false);
  const [busy, setBusy] = useState(false);

  const list = useMemo(() => (filter === 'belum' ? notifications.filter((n) => !n.readAt) : notifications), [notifications, filter]);
  const unreadCount = useMemo(() => notifications.filter((n) => !n.readAt).length, [notifications]);

  function onRowClick(n: AppNotification) {
    closeModal();
    openNotification(n);
  }

  async function onMarkAllRead() {
    if (unreadCount === 0) return;
    setBusy(true);
    markAllNotificationsRead();
    try {
      await api.patch('/api/notifications', { markAllRead: true });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menandai semua dibaca', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      show={show}
      onClose={closeModal}
      title={pengaturan ? tr("Pengaturan Notifikasi") : tr("Notifikasi")}
      wide2
      footer={
        <button type="button" className="btn btn-outline" onClick={closeModal}>
          {tr("Tutup")}
        </button>
      }
    >
      {pengaturan ? (
        <>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setPengaturan(false)} style={{ marginBottom: 10 }}>
            {tr("← Kembali ke daftar")}
          </button>
          <NotifSettingsPanel />
        </>
      ) : (
      <>
      <div className="toolbar-row" style={{ marginBottom: 10 }}>
        <div className="view-toggle">
          <button type="button" className={filter === 'semua' ? 'active' : ''} onClick={() => setFilter('semua')}>
            {tr("Semua")}
          </button>
          <button type="button" className={filter === 'belum' ? 'active' : ''} onClick={() => setFilter('belum')}>
            {tr("Belum Dibaca")} {unreadCount > 0 && `(${unreadCount})`}
          </button>
        </div>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || unreadCount === 0} onClick={onMarkAllRead} style={{ marginLeft: 'auto' }}>
          {tr("Tandai Semua Dibaca")}
        </button>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setPengaturan(true)} title={tr("Atur notifikasi email")}>
          {tr("⚙ Pengaturan email")}
        </button>
      </div>

      {list.length === 0 ? (
        <div className="empty-state">
          <h3>{filter === 'belum' ? tr("Tidak ada notifikasi belum dibaca") : tr("Belum ada notifikasi")}</h3>
          <p>{tr("Notifikasi RFQ/FUP A baru, jawaban Purchasing, diskusi, pembatalan, dan Perjalanan Dinas akan muncul di sini.")}</p>
        </div>
      ) : (
        <div className="notif-list">
          {list.map((n) => {
            const meta = NOTIF_META[n.type];
            const Icon = meta?.icon ?? IconRfq;
            const unread = !n.readAt;
            return (
              <div key={n.id} className={`notif-row${unread ? ' unread' : ''}`} onClick={() => onRowClick(n)}>
                <span className={`notif-icon ${meta?.color ?? 'steel'}`}>
                  <Icon />
                </span>
                <div className="notif-body">
                  <div className="notif-title">{n.title}</div>
                  <div className="notif-message">{n.message}</div>
                  <div className="notif-time">{timeAgo(n.createdAt)}</div>
                </div>
                {unread && <span className="notif-dot" title={tr("Belum dibaca")} />}
              </div>
            );
          })}
        </div>
      )}
      </>
      )}
    </Modal>
  );
}
