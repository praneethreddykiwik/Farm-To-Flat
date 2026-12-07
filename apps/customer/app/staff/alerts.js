import React, { useCallback, useRef, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StaffHeader } from '../../src/components/StaffHeader';
import { colors, fonts } from '../../src/theme';
import { adminApi } from '../../src/lib/adminApi';
import { useStaffRefresh } from '../../src/hooks/useStaffRefresh';

/**
 * Everything the operators were told, in one list (3 Dec 2026).
 *
 * An alert used to be a push and nothing else. Tap it and — for "Refund needs a human" — a blank
 * page opened; dismiss it and it was gone, with nowhere to read it again. Each card here is one
 * problem. A refund that keeps failing is one card that updates, with Razorpay's own reason, what
 * to do about it, a button to try again now, and a button to say it has been dealt with.
 */
const KIND = {
  REFUND_FAILED: { label: 'Refund', href: '/staff/orders', open: 'Open orders' },
  CANCEL_REQUEST: { label: 'Cancellation request', href: '/staff/orders', open: 'Open orders' },
  ORDER_ISSUE: { label: 'Complaint', href: '/staff/complaints', open: 'Open complaints' },
  SUPPORT_TICKET: { label: 'Support request', href: null, open: null },
  PROCUREMENT_BUFFER: { label: 'Buying cost', href: '/staff/approvals', open: 'Open approvals' },
};

const when = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
      });
};
const rupees = (paise) => {
  const n = Number(paise || 0) / 100;
  return `₹${n.toLocaleString('en-IN', Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export default function StaffAlerts() {
  const router = useRouter();
  // The alert that was tapped on the lock screen, if that is how this screen was opened.
  const { alert: focusId } = useLocalSearchParams();
  const [tab, setTab] = useState('open');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const lookedInDone = useRef(false);

  const load = useCallback(() => {
    setError(null);
    return adminApi
      .alerts(`?status=${tab}`)
      .then((d) => {
        setData(d);
        // The tapped alert may already be dealt with: look for it under Done, once.
        if (focusId && tab === 'open' && !lookedInDone.current) {
          lookedInDone.current = true;
          if (!(d.alerts || []).some((a) => a.id === focusId)) setTab('done');
        }
      })
      .catch((e) => setError(e?.message || 'Could not load the alerts'));
  }, [tab, focusId]);
  const { refreshing, onRefresh } = useStaffRefresh(load);

  const markDone = (a) =>
    Alert.alert(
      'Mark as done?',
      'Use this once it has been dealt with. It moves to the Done list.',
      [
        { text: 'Not yet', style: 'cancel' },
        {
          text: 'Mark done',
          onPress: async () => {
            setBusy(a.id);
            try {
              await adminApi.alertDone(a.id);
              setNotice('Marked as done.');
              await load();
            } catch (e) {
              setNotice(e?.message || 'Could not save that.');
            } finally {
              setBusy(null);
            }
          },
        },
      ],
    );

  const retry = async (a) => {
    setBusy(a.id);
    setNotice(null);
    try {
      const { result } = await adminApi.alertRetryRefund(a.id);
      setNotice(
        result.ok
          ? result.code === 'ALREADY_REFUNDED'
            ? 'Razorpay shows this is already refunded.'
            : `Refunded ${rupees(result.refundedPaise)}.`
          : `Still not refunded. ${result.reason || 'Razorpay refused.'}`,
      );
      await load();
    } catch (e) {
      setNotice(e?.message || 'Could not try the refund.');
    } finally {
      setBusy(null);
    }
  };

  const all = data?.alerts ?? [];
  // The tapped alert first, marked, so it is the first thing read.
  const rows = focusId
    ? [...all.filter((a) => a.id === focusId), ...all.filter((a) => a.id !== focusId)]
    : all;
  return (
    <View style={styles.root}>
      <StaffHeader
        title="Alerts"
        subtitle="What needs someone to look"
        tabs={[
          { key: 'console', label: 'Console', href: '/staff/console' },
          { key: 'alerts', label: 'Alerts', href: '/staff/alerts' },
        ]}
        active="alerts"
      />
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.leaf} />
        }
      >
        <View style={styles.filters}>
          {[
            ['open', `To do${data ? ` ${data.openCount}` : ''}`],
            ['done', `Done${data ? ` ${data.doneCount}` : ''}`],
          ].map(([k, label]) => (
            <Pressable
              key={k}
              onPress={() => setTab(k)}
              style={[styles.chip, tab === k && styles.chipOn]}
            >
              <Text style={[styles.chipText, tab === k && styles.chipTextOn]}>{label}</Text>
            </Pressable>
          ))}
        </View>

        {notice ? <Text style={styles.notice}>{notice}</Text> : null}

        {error ? (
          <View style={styles.card}>
            <Text style={styles.body}>{error}</Text>
            <Pressable style={styles.btn} onPress={load}>
              <Text style={styles.btnText}>Try again</Text>
            </Pressable>
          </View>
        ) : !data ? (
          <Text style={styles.empty}>Loading…</Text>
        ) : rows.length === 0 ? (
          <Text style={styles.empty}>
            {tab === 'open' ? 'Nothing needs you right now.' : 'Nothing has been marked done yet.'}
          </Text>
        ) : (
          rows.map((a) => {
            const kind = KIND[a.type] || { label: 'Alert', href: null, open: null };
            const r = a.refund;
            const canRetry = a.status === 'OPEN' && a.type === 'REFUND_FAILED' && r && !r.resolved;
            return (
              <View
                key={a.id}
                style={[
                  styles.card,
                  a.status === 'OPEN' && styles.cardOpen,
                  a.id === focusId && styles.cardFocus,
                ]}
              >
                {a.id === focusId ? (
                  <Text style={styles.focusTag}>The alert you opened</Text>
                ) : null}
                <Text style={styles.meta}>
                  {kind.label} · {when(a.updatedAt)}
                  {a.count > 1 ? ` · told ${a.count} times` : ''}
                </Text>
                <Text style={styles.title}>{a.title}</Text>
                <Text style={styles.body}>{a.body}</Text>
                {r ? (
                  <View style={styles.detail}>
                    <Text style={styles.detailText}>
                      <Text style={styles.detailLabel}>Why: </Text>
                      {r.reason || 'Razorpay gave no reason.'}
                    </Text>
                    {r.advice ? (
                      <Text style={styles.detailText}>
                        <Text style={styles.detailLabel}>What to do: </Text>
                        {r.advice}
                      </Text>
                    ) : null}
                    {r.orderTotalPaise ? (
                      <View style={styles.money}>
                        <Text style={styles.detailLabel}>The money</Text>
                        <Text style={styles.detailText}>
                          Order total {rupees(r.orderTotalPaise)}
                          {Number(r.paidFromWalletPaise) > 0
                            ? ` = ${rupees(r.paidFromWalletPaise)} from wallet (returned to the wallet when it was cancelled) + card/UPI`
                            : ''}
                        </Text>
                        {(r.orderPayments || []).map((p) => (
                          <Text key={p.id} style={styles.detailText}>
                            {p.kind === 'ITEMS_ADDED_LATER' ? 'Items added later' : 'Order payment'}
                            : {rupees(p.amountPaise)} through Razorpay
                            {Number(p.refundedPaise) > 0
                              ? ` · ${rupees(p.refundedPaise)} refunded`
                              : ' · not refunded'}
                            {p.id === r.paymentId ? '  ← this alert' : ''}
                          </Text>
                        ))}
                        <Text style={styles.detailText}>
                          Still to refund on this payment: {rupees(r.amountPaise)}
                        </Text>
                        {r.razorpayPaymentId ? (
                          <Text selectable style={styles.payId}>
                            Razorpay payment id: {r.razorpayPaymentId}
                          </Text>
                        ) : null}
                        {r.gatewayCanRead === false ? (
                          <Text style={styles.detailText}>
                            This server uses {r.keyMode} keys and they cannot open this payment.
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                    <Text style={styles.meta}>
                      Tried {r.attempts} of {r.maxAttempts} times
                      {r.resolved
                        ? ' · refunded'
                        : r.stopped
                          ? ' · no more automatic tries'
                          : r.nextRetryAt
                            ? ` · next ${when(r.nextRetryAt)}`
                            : ''}
                    </Text>
                  </View>
                ) : null}
                {a.status !== 'OPEN' ? (
                  <Text style={styles.meta}>
                    Done {when(a.doneAt)}
                    {a.doneBy ? ` by ${a.doneBy}` : ''}
                    {a.doneNote ? ` — ${a.doneNote}` : ''}
                  </Text>
                ) : (
                  <View style={styles.actions}>
                    {kind.href ? (
                      <Pressable
                        style={styles.btnGhost}
                        onPress={() => router.push(/** @type {any} */ (kind.href))}
                      >
                        <Text style={styles.btnGhostText}>{kind.open}</Text>
                      </Pressable>
                    ) : null}
                    {canRetry ? (
                      <Pressable
                        style={styles.btnGhost}
                        disabled={busy === a.id}
                        onPress={() => retry(a)}
                      >
                        <Text style={styles.btnGhostText}>
                          {busy === a.id ? 'Trying…' : 'Retry refund now'}
                        </Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      style={styles.btn}
                      disabled={busy === a.id}
                      onPress={() => markDone(a)}
                    >
                      <Text style={styles.btnText}>Mark done</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            );
          })
        )}
        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  scroll: { paddingHorizontal: 16, paddingBottom: 20 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12, marginBottom: 12 },
  chip: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.08)',
  },
  chipOn: { backgroundColor: colors.leafDeep, borderColor: colors.leafDeep },
  chipText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.ink },
  chipTextOn: { color: colors.white },
  notice: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.ink,
    backgroundColor: colors.white,
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  empty: {
    fontFamily: fonts.body,
    fontSize: 15,
    color: colors.ink3,
    textAlign: 'center',
    marginTop: 40,
  },
  card: {
    backgroundColor: colors.white,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.06)',
  },
  cardOpen: { borderColor: '#e3b7ae' },
  cardFocus: { borderColor: colors.leafDeep, borderWidth: 2 },
  focusTag: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    color: colors.leafDeep,
    marginBottom: 4,
  },
  money: { marginTop: 6, gap: 3 },
  payId: { fontFamily: fonts.mono, fontSize: 12.5, color: colors.ink, marginTop: 2 },
  meta: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  title: { fontFamily: fonts.bodySemi, fontSize: 16, color: colors.ink, marginTop: 6 },
  body: { fontFamily: fonts.body, fontSize: 14.5, lineHeight: 21, color: colors.ink, marginTop: 4 },
  detail: {
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(14,27,20,0.04)',
    gap: 4,
  },
  detailText: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, color: colors.ink },
  detailLabel: { fontFamily: fonts.bodySemi },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  btn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.leafDeep,
    alignSelf: 'flex-start',
    marginTop: 0,
  },
  btnText: { fontFamily: fonts.bodySemi, fontSize: 13.5, color: colors.white },
  btnGhost: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.15)',
  },
  btnGhostText: { fontFamily: fonts.bodySemi, fontSize: 13.5, color: colors.ink },
});
