'use client';
import { canSeeMarginPct } from '@/lib/roles';
import { scmUnits, unitOf, type CabangUnits } from '@/lib/units';

import { canSeeVendors } from '@/lib/roles';
import { isPurchasingRoleClient } from '@/lib/doc-lines';
import { useEffect } from 'react';
import { getSocket } from '@/lib/socket-client';
import { matchesBudgetTargetScope, matchesCustomerScope, matchesDocScope, matchesProspectScope, matchesSalesPlanScope, myCabangScope, myRegionCabangs } from '@/lib/client-scope';
import type { OpsRules } from '@/lib/ops-rules';
import { useDataStore } from '@/store/useDataStore';
import { useUiStore } from '@/store/useUiStore';
import type { Perms } from '@/lib/permissions';
import type { AnnualTarget, SeTarget, BudgetTarget, SalesPlan, Customer, CustomerGroup, Fupa, ItemChatMessage, Prospect, PurchasingContact, Rfq, SafeUser, Vendor, AppNotification } from '@/lib/types';
import type { PipelineIssue } from '@/lib/issues';
import { api } from '@/lib/api-client';

/**
 * Notification toasts open the document they are about. Purchasing works from
 * the standalone /purchasing page (no modals mounted), everyone else from the
 * monitor modal — setting both covers each without knowing which is rendered.
 */
export function openPurchDoc(jenis: 'RFQ' | 'FUPA', id: string) {
  useUiStore.setState({ purchDetailCtx: { jenis, id } });
  if (!isPurchasingRoleClient(useDataStore.getState().currentUser?.role)) useUiStore.getState().openModal('purchasing');
}

/** Sales owns a document by name: `requestedBy` is free text, not a user id. */
function isOwnedByCurrentUser(requestedBy: string | null): boolean {
  const me = useDataStore.getState().currentUser;
  return !!me && !!requestedBy && requestedBy.trim() === me.name.trim();
}

/**
 * Whether a pushed record is one this user is allowed to hold.
 *
 * emitCrmEvent broadcasts to one shared room, so every client receives every
 * record regardless of who it belongs to. Without this gate a Sales user in
 * one branch accumulates another branch's prospects and documents in their
 * store the moment anyone edits them — silently undoing the scoping bootstrap
 * applied on load. See lib/client-scope.ts.
 *
 * The region lookup is rebuilt per event from the store's current prospects.
 * That is deliberate: a long-lived closure would go stale as prospects arrive,
 * and these lists are small enough that recomputing costs nothing next to the
 * render the event triggers.
 */
function allowedInStore(kind: 'prospect' | 'doc' | 'salesPlan' | 'customer' | 'budgetTarget', record: Prospect | Rfq | Fupa | SalesPlan | Customer | BudgetTarget): boolean {
  const state = useDataStore.getState();
  const me = state.currentUser;
  // Before login resolves there is no scope to check against; bootstrap will
  // load the correct rows once it does, so dropping events here loses nothing.
  if (!me) return false;
  if (kind === 'prospect') return matchesProspectScope(me, record as Prospect);
  const cabangs = myRegionCabangs(me, state.prospects);
  if (kind === 'doc') return matchesDocScope(me, record as Rfq | Fupa, cabangs);
  if (kind === 'salesPlan') return matchesSalesPlanScope(me, record as SalesPlan, cabangs);
  // Customer and BudgetTarget key on cabang alone, so they resolve their own
  // branch set — which for a sales account without a cabang comes from their
  // prospects rather than from the region.
  const scope = myCabangScope(me, state.prospects);
  if (kind === 'customer') return matchesCustomerScope(me, record as Customer, scope);
  return matchesBudgetTargetScope(me, record as BudgetTarget, scope);
}

/**
 * Subscribes the shared data store to server-pushed change events so every
 * connected user's screen updates live when someone else edits data —
 * replaces the original single-file app's "everyone reads the same
 * window.storage key" model with real push updates.
 */
export function useCrmSocket() {
  useEffect(() => {
    const s = getSocket();
    const store = useDataStore.getState();

    const onProspectUpsert = (p: Prospect) => {
      // A prospect can be edited out of this user's scope (reassigned to
      // another SE or branch). Drop it from the store in that case rather than
      // keeping the last copy they were allowed to see.
      if (!allowedInStore('prospect', p)) return useDataStore.getState().removeProspect(p.id);
      useDataStore.getState().upsertProspect(p);
    };
    const onProspectDelete = ({ id }: { id: string }) => useDataStore.getState().removeProspect(id);
    const onProspectBulk = () => useDataStore.getState().refetchProspects();

    const onCustomerUpsert = (c: Customer) => {
      // A customer's cabang can be reassigned after creation — same rule as
      // prospects: drop it from the store if the edit moved it out of scope,
      // rather than keeping the last copy this user was allowed to see.
      if (!allowedInStore('customer', c)) return useDataStore.getState().removeCustomer(c.id);
      useDataStore.getState().upsertCustomer(c);
    };
    const onCustomerDelete = ({ id }: { id: string }) => useDataStore.getState().removeCustomer(id);
    const onCustomerBulk = () => useDataStore.getState().refetchCustomers();

    // Compare against the copy already in the store to spot the transitions
    // worth announcing; the update itself happens either way.
    const onRfqUpsert = (r: Rfq & { hppHidden?: boolean }) => {
      if (!allowedInStore('doc', r)) return useDataStore.getState().removeRfq(r.id);
      const prev = useDataStore.getState().rfqs.find((x) => x.id === r.id);
      // Event socket selalu tanpa HPP / margin / catatan internal; role ber-hak mengambil versi lengkap.
      if (r.hppHidden && canSeeMarginPct(useDataStore.getState().currentUser?.role)) {
        api
          .get<{ rfq: Rfq }>(`/api/rfqs/${r.id}`)
          .then((x) => useDataStore.getState().upsertRfq(x.rfq))
          .catch(() => useDataStore.getState().upsertRfq(r));
      } else useDataStore.getState().upsertRfq(r);
      if (!prev || !isOwnedByCurrentUser(r.requestedBy)) return;
      const noDoc = r.noRfq || '(tanpa nomor)';
      if (!prev.jawabanRfqDikirim && r.jawabanRfqDikirim) {
        useDataStore.getState().toast(`Purchasing menjawab RFQ ${noDoc}`, 'success', () => openPurchDoc('RFQ', r.id));
      } else if (prev.status !== 'Selesai' && r.status === 'Selesai') {
        useDataStore.getState().toast(`RFQ ${noDoc} ditandai Selesai`, 'success', () => openPurchDoc('RFQ', r.id));
      }
    };
    const onRfqDelete = ({ id }: { id: string }) => useDataStore.getState().removeRfq(id);

    const onFupaUpsert = (f: Fupa & { hppHidden?: boolean }) => {
      if (!allowedInStore('doc', f)) return useDataStore.getState().removeFupa(f.id);
      const prev = useDataStore.getState().fupas.find((x) => x.id === f.id);
      if (f.hppHidden && canSeeMarginPct(useDataStore.getState().currentUser?.role)) {
        api
          .get<{ fupa: Fupa }>(`/api/fupas/${f.id}`)
          .then((x) => useDataStore.getState().upsertFupa(x.fupa))
          .catch(() => useDataStore.getState().upsertFupa(f));
      } else useDataStore.getState().upsertFupa(f);
      if (!prev || !isOwnedByCurrentUser(f.requestedBy)) return;
      const noDoc = f.noFupa || '(tanpa nomor)';
      if (!prev.jawabanFupaDikirim && f.jawabanFupaDikirim) {
        useDataStore.getState().toast(`Purchasing menjawab FUP A ${noDoc}`, 'success', () => openPurchDoc('FUPA', f.id));
      } else if (prev.status !== 'Selesai' && f.status === 'Selesai') {
        useDataStore.getState().toast(`FUP A ${noDoc} ditandai Selesai`, 'success', () => openPurchDoc('FUPA', f.id));
      }
    };
    const onFupaDelete = ({ id }: { id: string }) => useDataStore.getState().removeFupa(id);

    // --- notifications -----------------------------------------------------
    // Only Purchasing is toasted about arrivals: admin/gm see every document
    // company-wide, which would be noise for a module they check rather than
    // live in. They still get the TopBar badge.
    const onRfqCreated = (r: Rfq) => {
      if (!allowedInStore('doc', r)) return;
      useDataStore.getState().upsertRfq(r);
      if (!isPurchasingRoleClient(useDataStore.getState().currentUser?.role)) return;
      useDataStore.getState().toast(
        `RFQ baru masuk: ${r.noRfq || '(tanpa nomor)'} dari ${r.cabang || '-'} — ${r.customer || '-'}`,
        'info',
        () => openPurchDoc('RFQ', r.id),
      );
    };
    const onFupaCreated = (f: Fupa) => {
      if (!allowedInStore('doc', f)) return;
      useDataStore.getState().upsertFupa(f);
      if (!isPurchasingRoleClient(useDataStore.getState().currentUser?.role)) return;
      useDataStore.getState().toast(
        `FUP A baru masuk: ${f.noFupa || '(tanpa nomor)'} dari ${f.cabang || '-'} — ${f.customer || '-'}`,
        'info',
        () => openPurchDoc('FUPA', f.id),
      );
    };

    // Discussion on a document: Purchasing hears about all of them, the
    // requesting Sales user only about their own — never about their own message.
    const onItemChatMessage = (m: ItemChatMessage) => {
      const me = useDataStore.getState().currentUser;
      if (!me || m.authorUsername === me.username) return;
      // ItemEntity also covers 'prospect' threads, which are not Purchasing's.
      if (m.entity !== 'rfq' && m.entity !== 'fupa') return;
      const jenis: 'RFQ' | 'FUPA' = m.entity === 'rfq' ? 'RFQ' : 'FUPA';
      const parent =
        jenis === 'RFQ'
          ? useDataStore.getState().rfqs.find((r) => r.id === m.entityId)
          : useDataStore.getState().fupas.find((f) => f.id === m.entityId);
      if (!parent) return;
      if (!isPurchasingRoleClient(me.role) && !isOwnedByCurrentUser(parent.requestedBy)) return;
      const noDoc = (jenis === 'RFQ' ? (parent as Rfq).noRfq : (parent as Fupa).noFupa) || '(tanpa nomor)';
      const text = m.text.length > 60 ? `${m.text.slice(0, 60)}…` : m.text;
      useDataStore.getState().toast(
        `Pesan baru di ${jenis === 'RFQ' ? 'RFQ' : 'FUP A'} ${noDoc} — ${m.author}: ${text}`,
        'info',
        () => openPurchDoc(jenis, m.entityId),
      );
    };


    // Kelola Role disimpan: muat ulang hak user ini, lalu data (modul yang
    // baru boleh dilihat ikut termuat, yang dicabut ikut hilang).
    const onRolesUpdated = () => {
      api
        .get<{ perms: Perms }>('/api/roles')
        .then((r) => {
          const st = useDataStore.getState();
          const before = JSON.stringify(st.perms);
          st.setPerms(r.perms);
          if (before !== JSON.stringify(r.perms)) void st.bootstrap();
        })
        .catch(() => {});
    };
    const onBudgetUpsert = (b: BudgetTarget) => {
      // Unlike Prospect/Customer, a target's (cabang, periode) pair is its
      // identity — the upsert never changes which branch it belongs to, so
      // there's no "edited out of scope" case here to remove for, only
      // "was this ever in scope" on arrival.
      if (!allowedInStore('budgetTarget', b)) return;
      useDataStore.getState().upsertBudgetTarget(b);
    };
    // Same (cabang) scope rule as a monthly target.
    const onAnnualUpsert = (a: AnnualTarget) => {
      if (!allowedInStore('budgetTarget', { ...a, periode: `${a.year}-01`, grossMarginTarget: null, grossMarginResult: null })) return;
      useDataStore.getState().upsertAnnualTarget(a);
    };
    const onSeTargetUpsert = (t: SeTarget) => {
      const st = useDataStore.getState();
      const me = st.currentUser;
      if (!me) return;
      if (me.role === 'sales') {
        if ((me.se || '').toUpperCase() !== t.se.toUpperCase()) return;
      } else if (!allowedInStore('budgetTarget', { id: t.id, cabang: t.cabang, periode: t.periode, unitUsaha: t.unitUsaha, amount: t.amount, grossMarginTarget: null, grossMarginResult: null })) return;
      st.upsertSeTargets([t]);
    };
    const onSeTargetDelete = ({ id }: { id: string }) => useDataStore.getState().removeSeTargets([id]);
    // Bulk server-side change (e.g. customer names unified): reload everything.
    const onDataRefresh = () => void useDataStore.getState().bootstrap();
    const onSalesPlanDelete = ({ id }: { id: string }) => useDataStore.getState().removeSalesPlan(id);
    const onSalesPlanUpsert = (p: SalesPlan) => {
      if (!allowedInStore('salesPlan', p)) return useDataStore.getState().removeSalesPlan(p.id);
      useDataStore.getState().upsertSalesPlan(p);
    };

    // Notifications are already targeted to one specific user at creation
    // time (see lib/notify.ts — one row per recipient), but emitCrmEvent
    // broadcasts to the single shared 'crm' room regardless, so every
    // connected client receives every notification event. The exact userId
    // match here is what actually keeps someone else's notification off
    // your screen.
    const onNotificationNew = (n: AppNotification) => {
      const me = useDataStore.getState().currentUser;
      if (!me || n.userId !== me.id) return;
      useDataStore.getState().upsertNotification(n);
    };

    const onGroupUpsert = (g: CustomerGroup) => useDataStore.getState().upsertCustomerGroup(g);
    // Masalah pipeline disiarkan ke semua; simpan hanya yang memang terlihat user ini.
    const onIssueUpsert = (i: PipelineIssue) => {
      const st = useDataStore.getState();
      const me = st.currentUser;
      if (!me) return;
      const known = st.issues.some((x) => x.id === i.id);
      const wide = me.role === 'gm' || me.role === 'vp' || me.role === 'gmops' || me.role === 'marketing' || me.role === 'admin' || me.role === 'purchasing';
      const visible = wide || (Array.isArray(i.pjIds) && i.pjIds.includes(me.id)) || (Array.isArray(i.penyetujuIds) && i.penyetujuIds.includes(me.id)) || st.prospects.some((p) => p.id === i.prospectId);
      if (known || visible) st.upsertIssue(i);
    };
    const onGroupDelete = ({ id }: { id: string }) => useDataStore.getState().removeCustomerGroup(id);
    const onGroupBulk = () => {
      api.get<{ groups: CustomerGroup[] }>('/api/customer-groups').then((r) => useDataStore.getState().setCustomerGroups(r.groups)).catch(() => {});
    };
    // Vendor list is Purchasing data: other roles ignore live vendor events.
    const vendorsAllowed = () => canSeeVendors(useDataStore.getState().currentUser?.role);
    const onVendorUpsert = (v: Vendor) => vendorsAllowed() && scmUnits(useDataStore.getState().currentUser).includes(unitOf(v.unitUsaha)) && useDataStore.getState().upsertVendor(v);
    const onVendorDelete = ({ id }: { id: string }) => useDataStore.getState().removeVendor(id);
    const onVendorBulk = () => vendorsAllowed() && useDataStore.getState().refetchVendors();

    const onUserUpsert = (u: SafeUser) => useDataStore.getState().upsertUser(u);
    const onUserDelete = ({ id }: { id: string }) => useDataStore.getState().removeUser(id);
    // Akun ini dijeda Admin: keluar sekarang juga (cookie dihapus lewat logout).
    const onUserPaused = ({ id }: { id: string }) => {
      if (useDataStore.getState().currentUser?.id !== id) return;
      fetch('/api/auth/logout', { method: 'POST' })
        .catch(() => {})
        .finally(() => window.location.replace('/login?paused=1'));
    };

    const onPurchasingContact = (c: PurchasingContact) => useDataStore.getState().setPurchasingContact(c);
    const onOpsRules = (r: OpsRules) => useDataStore.getState().setOpsRules(r);
    const onCabangUnits = (m: CabangUnits) => useDataStore.getState().setCabangUnits(m || {});
    const onDatabaseRestored = () => {
      useDataStore.getState().toast('Database dipulihkan oleh admin. Memuat ulang data...', 'info');
      store.bootstrap();
    };

    s.on('prospect:created', onProspectUpsert);
    s.on('prospect:updated', onProspectUpsert);
    s.on('prospect:deleted', onProspectDelete);
    s.on('prospect:bulk-imported', onProspectBulk);

    s.on('customer:created', onCustomerUpsert);
    s.on('customer:updated', onCustomerUpsert);
    s.on('customer:deleted', onCustomerDelete);
    s.on('customer:bulk-imported', onCustomerBulk);

    s.on('rfq:created', onRfqCreated);
    s.on('rfq:updated', onRfqUpsert);
    s.on('rfq:deleted', onRfqDelete);

    s.on('fupa:created', onFupaCreated);
    s.on('fupa:updated', onFupaUpsert);
    s.on('fupa:deleted', onFupaDelete);

    s.on('itemchat:message', onItemChatMessage);

    s.on('budget:updated', onBudgetUpsert);
    s.on('roles:updated', onRolesUpdated);
    s.on('annualTarget:updated', onAnnualUpsert);
    s.on('seTarget:updated', onSeTargetUpsert);
    s.on('seTarget:deleted', onSeTargetDelete);
    s.on('salesPlan:updated', onSalesPlanUpsert);
    s.on('salesPlan:deleted', onSalesPlanDelete);
    s.on('notification:new', onNotificationNew);
    s.on('customerGroup:updated', onGroupUpsert);
    s.on('issue:updated', onIssueUpsert);
    s.on('customerGroup:deleted', onGroupDelete);
    s.on('customerGroup:bulk', onGroupBulk);

    s.on('vendor:created', onVendorUpsert);
    s.on('vendor:updated', onVendorUpsert);
    s.on('vendor:deleted', onVendorDelete);
    s.on('data:refresh', onDataRefresh);
    s.on('vendor:bulk-imported', onVendorBulk);

    s.on('user:created', onUserUpsert);
    s.on('user:updated', onUserUpsert);
    s.on('user:deleted', onUserDelete);
    s.on('user:paused', onUserPaused);

    s.on('purchasingContact:updated', onPurchasingContact);
    s.on('opsRules:updated', onOpsRules);
    s.on('cabangUnits:updated', onCabangUnits);
    s.on('database:restored', onDatabaseRestored);

    return () => {
      s.off('prospect:created', onProspectUpsert);
      s.off('prospect:updated', onProspectUpsert);
      s.off('prospect:deleted', onProspectDelete);
      s.off('prospect:bulk-imported', onProspectBulk);
      s.off('customer:created', onCustomerUpsert);
      s.off('customer:updated', onCustomerUpsert);
      s.off('customer:deleted', onCustomerDelete);
      s.off('customer:bulk-imported', onCustomerBulk);
      s.off('fupa:created', onFupaCreated);
      s.off('fupa:updated', onFupaUpsert);
      s.off('fupa:deleted', onFupaDelete);
      s.off('budget:updated', onBudgetUpsert);
      s.off('roles:updated', onRolesUpdated);
      s.off('annualTarget:updated', onAnnualUpsert);
      s.off('seTarget:updated', onSeTargetUpsert);
      s.off('seTarget:deleted', onSeTargetDelete);
      s.off('salesPlan:updated', onSalesPlanUpsert);
      s.off('salesPlan:deleted', onSalesPlanDelete);
      s.off('notification:new', onNotificationNew);
      s.off('customerGroup:updated', onGroupUpsert);
      s.off('issue:updated', onIssueUpsert);
      s.off('customerGroup:deleted', onGroupDelete);
      s.off('customerGroup:bulk', onGroupBulk);
      s.off('vendor:created', onVendorUpsert);
      s.off('vendor:updated', onVendorUpsert);
      s.off('vendor:deleted', onVendorDelete);
      s.off('data:refresh', onDataRefresh);
      s.off('vendor:bulk-imported', onVendorBulk);
      s.off('rfq:created', onRfqCreated);
      s.off('rfq:updated', onRfqUpsert);
      s.off('rfq:deleted', onRfqDelete);
      s.off('user:created', onUserUpsert);
      s.off('user:updated', onUserUpsert);
      s.off('user:deleted', onUserDelete);
      s.off('user:paused', onUserPaused);
      s.off('itemchat:message', onItemChatMessage);
      s.off('purchasingContact:updated', onPurchasingContact);
      s.off('opsRules:updated', onOpsRules);
      s.off('cabangUnits:updated', onCabangUnits);
      s.off('database:restored', onDatabaseRestored);
    };
  }, []);
}
