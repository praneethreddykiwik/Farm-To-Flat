import React, { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  RefreshControl,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { StaffHeader } from '../../src/components/StaffHeader';
import { colors, fonts } from '../../src/theme';
import { adminApi } from '../../src/lib/adminApi';
import { todayISO } from '../../src/lib/dates';
import { useStaffRefresh } from '../../src/hooks/useStaffRefresh';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { canShareFiles, downloadAndShare } from '../../src/lib/downloadFile';
import { selectEffectiveRole } from '../../src/features/role/roleSlice';
import { selectAccessToken } from '../../src/features/auth/authSlice';
import { t } from '../../src/lib/i18n';

const inr = (paise) => `₹${(Number(paise) / 100).toLocaleString('en-IN')}`;
const UNIT = { KG: 'kg', BUNCH: 'bunch', PIECE: 'pc', DOZEN: 'dz', PACK: 'pack' };
// The unit word is read in the staff member's language; UNIT still decides which units are known.
const qty = (q, u, lang) =>
  `${Number(q).toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${
    UNIT[u] ? t(`staffUnit_${u}`, lang) : ''
  }`;
const LANGS = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिंदी' },
  { code: 'te', label: 'తెలుగు' },
];

// How each cost-approval state looks. null = the buyer hasn't entered a price yet. `label` is a KEY
// into the string table, read in the staff member's language at render time.
const STATUS = {
  AUTO_APPROVED: {
    label: 'staffProcStatus_AUTO_APPROVED',
    bg: colors.leafSoft,
    fg: colors.leafDeep,
  },
  NEEDS_APPROVAL: { label: 'staffProcStatus_NEEDS_APPROVAL', bg: '#f6ecd4', fg: '#8a5a12' },
  APPROVED: { label: 'staffProcStatus_APPROVED', bg: colors.leafSoft, fg: colors.leafDeep },
  REJECTED: { label: 'staffProcStatus_REJECTED', bg: '#f7dcd6', fg: '#8a2f22' },
};

export default function StaffProcurement() {
  const role = useSelector(selectEffectiveRole);
  const lang = useSelector(selectLanguage);
  const accessToken = useSelector(selectAccessToken);
  const dispatch = useDispatch();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  // Whether this binary can write and share a file at all.
  const canShare = useMemo(() => canShareFiles(), []);

  const load = useCallback(() => {
    setError(null);
    return adminApi
      .procurement()
      .then(setData)
      .catch((e) => setError(e.message || t('staffCouldNotLoad', lang)));
  }, [lang]);
  const { refreshing, onRefresh } = useStaffRefresh(load);

  async function download(lang) {
    // A real .xlsx handed to the share sheet, not text pasted into a message — the person in the
    // market needs a file they can open, and the CSV arrived as a wall of commas.
    try {
      const qs = lang === 'en' ? '' : `?lang=${lang}`;
      // todayISO(), not toISOString() — the latter is UTC, so a buyer downloading the list at
      // 2am IST (which is when the buying day actually starts) got a file named yesterday.
      const day = todayISO();
      const { shared, reason } = await downloadAndShare({
        url: adminApi.procurementXlsxUrl(qs),
        filename: `f2f-purchase-list-${lang}-${day}.xlsx`,
        token: accessToken,
        dialogTitle: t('staffProcShareTitle', lang),
      });
      if (!shared && reason) dispatch(showToast({ title: reason, tone: 'neutral' }));
    } catch (e) {
      dispatch(
        showToast({ title: e?.message || t('staffProcDownloadFailed', lang), tone: 'error' }),
      );
    }
  }

  // Update one line in place after its price is submitted, so the list doesn't flash a full reload.
  const patchLine = useCallback((productId, record) => {
    setData((d) => {
      if (!d) return d;
      const byCategory = d.byCategory.map((g) => ({
        ...g,
        items: g.items.map((it) =>
          it.productId === productId
            ? {
                ...it,
                actualCostPaise: String(record.actualCostPaise),
                variancePct: record.variancePct,
                approvalStatus: record.status,
              }
            : it,
        ),
      }));
      const needsApprovalCount = byCategory
        .flatMap((g) => g.items)
        .filter((it) => it.approvalStatus === 'NEEDS_APPROVAL').length;
      return { ...d, byCategory, needsApprovalCount };
    });
  }, []);

  const buffer = data?.settings?.costBufferPct;
  const autoOn = data?.settings?.autoApprove;
  // Admin / super admin can approve on the spot; procurement staff can only submit (the admin decides).
  const canApprove = role.role === 'SUPER_ADMIN' || role.role === 'ADMIN';

  return (
    <View style={styles.root}>
      <StaffHeader
        title={t('staffProcurement', lang)}
        subtitle={t('staffProcSub', lang)}
        roleLabel={role.label || t('staffProcurement', lang)}
        tabs={[
          { key: 'procurement', label: t('staffTabBuyList', lang), href: '/staff/procurement' },
          { key: 'notes', label: t('staffTabNotes', lang), href: '/staff/notes' },
        ]}
        active="procurement"
      />
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.leaf} />
        }
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {error ? (
          <Empty text={error} onRetry={load} />
        ) : !data ? (
          <Text style={styles.muted}>{t('staffLoading', lang)}</Text>
        ) : (
          <>
            <View style={styles.kpis}>
              <Kpi
                big
                value={inr(data.totalProcureCostPaise)}
                label={t('staffProcKpiToProcure', lang)}
              />
              <Kpi value={String(data.skuCount)} label={t('staffProcKpiProducts', lang)} />
              <Kpi value={String(data.orderCount)} label={t('staffProcKpiOpenOrders', lang)} />
            </View>

            {buffer != null ? (
              <View style={styles.bufferNote}>
                <Text style={styles.bufferNoteText}>
                  {autoOn
                    ? t('staffProcBufferAuto', lang, { buffer })
                    : t('staffProcBufferManual', lang)}
                </Text>
                {data.needsApprovalCount > 0 ? (
                  <Text style={styles.bufferPending}>
                    {t('staffProcWaitingAdmin', lang, { n: data.needsApprovalCount })}
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View style={styles.dlCard}>
              <Text style={styles.dlTitle}>{t('staffProcDownload', lang)}</Text>
              <View style={styles.dlRow}>
                {LANGS.map((l) => (
                  <Pressable
                    key={l.code}
                    style={[styles.dlBtn, !canShare && styles.dlBtnOff]}
                    disabled={!canShare}
                    onPress={() => download(l.code)}
                  >
                    <Text style={[styles.dlBtnText, !canShare && styles.dlBtnTextOff]}>
                      ⬇ {l.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {/* Saving a file needs native code that an over-the-air update cannot add, so on an
                  older binary these can never work. Say so on the card instead of leaving three
                  live-looking buttons that only ever answer with an error. */}
              {!canShare ? (
                <Text style={styles.dlNote}>{t('staffProcUpdateApp', lang)}</Text>
              ) : null}
            </View>

            {data.byCategory.map((g) => (
              <View key={g.categoryId} style={styles.group}>
                <View style={styles.groupHead}>
                  <Text style={styles.groupName} numberOfLines={1}>
                    {g.name}
                  </Text>
                  <Text style={styles.groupSub}>
                    {g.items.length} · {inr(g.subtotalPaise)}
                  </Text>
                </View>
                {g.items.map((it) => (
                  <ProcureItem
                    key={it.productId}
                    item={it}
                    onSubmitted={patchLine}
                    canApprove={canApprove}
                    buffer={buffer}
                  />
                ))}
              </View>
            ))}
            <View style={{ height: 60 }} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

function ProcureItem({ item, onSubmitted, canApprove, buffer }) {
  const dispatch = useDispatch();
  const lang = useSelector(selectLanguage);
  const [paid, setPaid] = useState(
    item.actualCostPaise != null ? String(Number(item.actualCostPaise) / 100) : '',
  );
  const [busy, setBusy] = useState(false);
  const st = STATUS[item.approvalStatus];

  // Admin taps Accept/Reject in the popup → decide the buy right here and update the line.
  async function decide(decision) {
    setBusy(true);
    try {
      const { record } = await adminApi.procurementApprove(item.productId, decision);
      onSubmitted(item.productId, record);
      dispatch(
        showToast({
          title: t(decision === 'APPROVE' ? 'staffCostAccepted' : 'staffCostRejected', lang),
        }),
      );
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('staffProcUpdateFailed', lang), tone: 'error' }));
    } finally {
      setBusy(false);
    }
  }

  // A saved price that broke the buffer (NEEDS_APPROVAL) doesn't just sit as "Awaiting admin" — it
  // pops an Accept/Reject dialog immediately. The admin decides on the spot; procurement staff (who
  // can't approve) just see it's been sent to the admin.
  function promptDecision(record) {
    const v = record.variancePct;
    const exceeded = v != null && buffer != null && Math.abs(v) > Number(buffer);
    // One whole sentence per case (no variance / over / under), so each language can put the
    // amounts and the percentage where they belong. The amounts themselves are unchanged.
    const line = t(
      v == null ? 'staffProcLine' : v >= 0 ? 'staffProcLineOver' : 'staffProcLineUnder',
      lang,
      {
        name: item.name,
        paid: inr(record.actualCostPaise),
        est: inr(record.estCostPaise ?? item.procureCostPaise),
        pct: v == null ? '' : Math.abs(v).toFixed(1),
      },
    );
    if (canApprove) {
      Alert.alert(
        exceeded ? t('staffProcOverBufferTitle', lang) : t('staffProcApproveTitle', lang),
        `${line}${
          exceeded ? ` ${t('staffProcBeyond', lang, { buffer })}` : ''
        }\n\n${t('staffProcAcceptOrReject', lang)}`,
        [
          { text: t('staffReject', lang), style: 'destructive', onPress: () => decide('REJECT') },
          { text: t('staffAccept', lang), onPress: () => decide('APPROVE') },
        ],
      );
    } else {
      Alert.alert(
        t('staffProcSentTitle', lang),
        `${line} ${t('staffProcSentBody', lang, { buffer })}`,
        [{ text: t('deleteOk', lang) }],
      );
    }
  }

  async function save() {
    const rupees = parseFloat(paid);
    if (!Number.isFinite(rupees) || rupees < 0) return;
    setBusy(true);
    try {
      const { record } = await adminApi.submitProcurementCost(
        item.productId,
        Math.round(rupees * 100),
      );
      onSubmitted(item.productId, record);
      if (record.status === 'NEEDS_APPROVAL') promptDecision(record);
    } catch (e) {
      // keep the entered value so they can retry, and tell them it failed
      dispatch(
        showToast({ title: e?.message || t('staffProcSavePriceFailed', lang), tone: 'error' }),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.item}>
      <View style={styles.itemTop}>
        <View style={{ flex: 1 }}>
          <Text style={styles.itemName}>{item.name}</Text>
          <Text style={styles.itemSub}>
            {item.farm} ·{' '}
            {t(item.orders > 1 ? 'staffOrderCountMany' : 'staffOrderCountOne', lang, {
              n: item.orders ?? '',
            })}
          </Text>
        </View>
        <View style={styles.qtyCol}>
          <Text style={styles.procure}>
            {t('staffProcBuy', lang, { qty: qty(item.procureQty, item.unit, lang) })}
          </Text>
          <Text style={styles.estCost}>
            {t('staffProcEst', lang, { amount: inr(item.procureCostPaise) })}
          </Text>
        </View>
      </View>

      <View style={styles.payRow}>
        <View style={styles.inputWrap}>
          <Text style={styles.rupee}>₹</Text>
          <TextInput
            style={styles.input}
            value={paid}
            onChangeText={setPaid}
            placeholder={t('staffProcPaidPlaceholder', lang)}
            placeholderTextColor={colors.ink3}
            keyboardType="decimal-pad"
            returnKeyType="done"
            onSubmitEditing={save}
          />
        </View>
        <Pressable
          style={[styles.saveBtn, busy && { opacity: 0.5 }]}
          disabled={busy}
          onPress={save}
        >
          <Text style={styles.saveText}>{busy ? '…' : t('staffSave', lang)}</Text>
        </Pressable>
      </View>

      {st ? (
        <View style={styles.statusRow}>
          <View style={[styles.statusBadge, { backgroundColor: st.bg }]}>
            <Text style={[styles.statusText, { color: st.fg }]}>{t(st.label, lang)}</Text>
          </View>
          {item.variancePct != null ? (
            <Text style={styles.variance}>
              {t('staffProcVsEstimate', lang, {
                pct: `${item.variancePct > 0 ? '+' : ''}${item.variancePct}`,
              })}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** @param {{ value: any, label: string, big?: boolean }} props */
function Kpi({ value, label, big }) {
  return (
    <View style={[styles.kpi, big && styles.kpiBig]}>
      {/* A big rupee total (₹2,554.43) overflows this card's width and wraps mid-number; shrink to
          fit on one line instead, so the figure stays readable at a glance. */}
      <Text
        style={[styles.kpiValue, big && { color: colors.leafDeep }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
      >
        {value}
      </Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}
function Empty({ text, onRetry }) {
  const lang = useSelector(selectLanguage);
  return (
    <View style={styles.emptyBox}>
      <Text style={styles.muted}>{text}</Text>
      <Pressable onPress={onRetry} style={styles.retry}>
        <Text style={styles.retryText}>{t('tryAgain', lang)}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  scroll: { paddingHorizontal: 20, paddingTop: 8 },
  muted: { fontFamily: fonts.body, color: colors.ink3, fontSize: 14, paddingVertical: 20 },
  kpis: { flexDirection: 'row', gap: 10, marginBottom: 14 },
  kpi: {
    flex: 1,
    backgroundColor: colors.white,
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  kpiBig: { flex: 1.3 },
  kpiValue: {
    fontFamily: fonts.display,
    fontSize: 22,
    lineHeight: 26,
    color: colors.ink,
    letterSpacing: -0.5,
  },
  kpiLabel: { fontFamily: fonts.body, fontSize: 11.5, color: colors.ink3, marginTop: 4 },
  bufferNote: {
    backgroundColor: 'rgba(14,27,20,0.04)',
    borderRadius: 14,
    padding: 14,
    marginBottom: 16,
  },
  bufferNoteText: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink2, lineHeight: 18 },
  bufferPending: { fontFamily: fonts.bodySemi, fontSize: 12.5, color: '#8a5a12', marginTop: 6 },
  dlCard: {
    backgroundColor: colors.white,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: 18,
  },
  dlTitle: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink, marginBottom: 12 },
  dlRow: { flexDirection: 'row', gap: 8 },
  dlBtn: {
    flex: 1,
    backgroundColor: colors.sprout,
    borderRadius: 999,
    paddingVertical: 11,
    alignItems: 'center',
  },
  dlBtnText: { fontFamily: fonts.bodySemi, fontSize: 13.5, color: colors.night },
  dlBtnOff: { opacity: 0.45 },
  dlBtnTextOff: { color: colors.ink2 },
  dlNote: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink3, marginTop: 10 },
  group: {
    backgroundColor: colors.white,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: 14,
    overflow: 'hidden',
  },
  groupHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
  },
  groupName: { flex: 1, fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  groupSub: {
    flexShrink: 0,
    marginLeft: 8,
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.ink3,
  },
  item: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  itemTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  itemName: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  itemSub: { fontFamily: fonts.body, fontSize: 11.5, color: colors.ink3, marginTop: 1 },
  qtyCol: { alignItems: 'flex-end' },
  procure: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  estCost: { fontFamily: fonts.body, fontSize: 11.5, color: colors.ink3, marginTop: 1 },
  payRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  inputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.canvas,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 12,
  },
  rupee: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.ink3 },
  input: {
    flex: 1,
    fontFamily: fonts.bodyMedium,
    fontSize: 15,
    color: colors.ink,
    paddingVertical: 10,
    paddingLeft: 6,
  },
  saveBtn: {
    backgroundColor: colors.leaf,
    borderRadius: 10,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  saveText: { fontFamily: fonts.bodySemi, fontSize: 13.5, color: colors.white },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 9 },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  statusText: { fontFamily: fonts.bodySemi, fontSize: 11.5 },
  variance: { fontFamily: fonts.body, fontSize: 11.5, color: colors.ink3 },
  emptyBox: { alignItems: 'center', paddingVertical: 40, gap: 12 },
  retry: {
    backgroundColor: colors.white,
    borderRadius: 999,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  retryText: { fontFamily: fonts.bodyMedium, color: colors.ink, fontSize: 13 },
});
