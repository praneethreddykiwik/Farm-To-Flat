import React, { useCallback, useState } from 'react';
import {
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { StaffHeader } from '../../src/components/StaffHeader';
import { colors, fonts } from '../../src/theme';
import { adminApi } from '../../src/lib/adminApi';
import { useStaffRefresh } from '../../src/hooks/useStaffRefresh';
import { selectEffectiveRole } from '../../src/features/role/roleSlice';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';

const inr = (paise) => `₹${(Number(paise) / 100).toLocaleString('en-IN')}`;

// Titles and subtitles are KEYS into the string table, read in the staff member's language at
// render time.
const SECTIONS = [
  {
    key: 'orders',
    title: 'staffOrders',
    sub: 'staffConOrdersSub',
    icon: '🧾',
    href: '/staff/orders',
  },
  {
    key: 'procurement',
    title: 'staffProcurement',
    sub: 'staffConProcurementSub',
    icon: '🧺',
    href: '/staff/procurement',
  },
  {
    key: 'fulfilment',
    title: 'staffFulfilment',
    sub: 'staffConFulfilmentSub',
    icon: '🚚',
    href: '/staff/fulfilment',
  },
];

export default function StaffConsole() {
  const role = useSelector(selectEffectiveRole);
  const lang = useSelector(selectLanguage);
  const router = useRouter();
  const [m, setM] = useState(null);
  const [approvalCount, setApprovalCount] = useState(0);
  // Complaints waiting on a decision. Shown as a count on the card so an unanswered one is visible
  // from the console instead of only reaching whoever happened to catch the push.
  const [openIssues, setOpenIssues] = useState(0);
  // Everything the team was told that nobody has marked done yet (refunds, requests, complaints).
  const [openAlerts, setOpenAlerts] = useState(0);

  // Super admin AND admin can open the shopping app + the full web admin panel, and are the ones who
  // accept/reject procurement costs that broke the buffer.
  const canApprove = role.role === 'SUPER_ADMIN' || role.role === 'ADMIN';
  // Complaints are about delivered orders, so they belong to whoever already has the orders desk —
  // not the packing or buying teams.
  const canSeeIssues = !!role.sections?.includes('orders');

  const load = useCallback(() => {
    // Both together, so pull-to-refresh only stops once the slower of the two has landed.
    return Promise.all([
      adminApi
        .metrics()
        .then(setM)
        .catch(() => {}),
      canApprove
        ? adminApi
            .procurementApprovals()
            .then((d) => setApprovalCount(d.count || 0))
            .catch(() => {})
        : null,
      canApprove
        ? adminApi
            .alerts('?status=open')
            .then((d) => setOpenAlerts(d.openCount || 0))
            // An older API has no /admin/alerts: the card shows no count instead of failing.
            .catch(() => {})
        : null,
      canSeeIssues
        ? adminApi
            .issues('?status=OPEN')
            .then((d) => setOpenIssues(d.openCount || 0))
            // An older API has no /admin/issues; the card simply shows no count rather than the
            // console failing to load around it.
            .catch(() => {})
        : null,
    ]);
  }, [canApprove, canSeeIssues]);
  const { refreshing, onRefresh } = useStaffRefresh(load);

  // Super admin AND admin can open the shopping app + the full web admin panel.
  const canShop = role.role === 'SUPER_ADMIN' || role.role === 'ADMIN';
  // The Market Desk — set today's cost/price and flip stock — is for the admins who own pricing.
  const canMarket = role.role === 'SUPER_ADMIN' || role.role === 'ADMIN';
  const cards = SECTIONS.filter((s) => role.sections?.includes(s.key));

  return (
    <View style={styles.root}>
      <StaffHeader
        title={t('operationsConsole', lang)}
        subtitle={t('staffConSub', lang)}
        roleLabel={role.label || t('staffRoleAdmin', lang)}
      />
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.leaf} />
        }
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        {m ? (
          <View style={styles.kpis}>
            <Kpi value={String(m.today.orders)} label={t('staffConKpiOrders', lang)} />
            <Kpi big value={inr(m.today.revenuePaise)} label={t('staffConKpiRevenue', lang)} />
            <Kpi value={`${m.catalog.active}`} label={t('staffConKpiProducts', lang)} />
          </View>
        ) : null}

        <Text style={styles.sectionLabel}>{t('staffConTools', lang)}</Text>
        {cards.map((s) => (
          <Pressable key={s.key} style={styles.card} onPress={() => router.push(s.href)}>
            <Text style={styles.cardIcon}>{s.icon}</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{t(s.title, lang)}</Text>
              <Text style={styles.cardSub}>{t(s.sub, lang)}</Text>
            </View>
            <Text style={styles.chev}>›</Text>
          </Pressable>
        ))}

        {canMarket ? (
          <Pressable
            style={[styles.card, styles.cardMarket]}
            onPress={() => router.push('/staff/market')}
          >
            <Text style={styles.cardIcon}>🏷️</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{t('staffMktTitle', lang)}</Text>
              <Text style={styles.cardSub}>{t('staffMktSub', lang)}</Text>
            </View>
            <Text style={styles.chev}>›</Text>
          </Pressable>
        ) : null}

        {canMarket ? (
          <Pressable
            style={[styles.card, styles.cardMarket]}
            onPress={() => router.push('/staff/market-trend')}
          >
            <Text style={styles.cardIcon}>📈</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{t('staffMarketTrend', lang)}</Text>
              <Text style={styles.cardSub}>{t('staffTrendSub', lang)}</Text>
            </View>
            <Text style={styles.chev}>›</Text>
          </Pressable>
        ) : null}

        {canApprove ? (
          <Pressable
            style={[styles.card, openAlerts > 0 && styles.cardAlert]}
            onPress={() => router.push('/staff/alerts')}
          >
            <Text style={styles.cardIcon}>🔔</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>Alerts</Text>
              <Text style={styles.cardSub}>
                {openAlerts > 0
                  ? `${openAlerts} need${openAlerts > 1 ? '' : 's'} someone to look`
                  : 'Refunds, requests and complaints you were told about'}
              </Text>
            </View>
            {openAlerts > 0 ? (
              <View style={styles.countPill}>
                <Text style={styles.countPillText}>{openAlerts}</Text>
              </View>
            ) : (
              <Text style={styles.chev}>›</Text>
            )}
          </Pressable>
        ) : null}

        {canApprove ? (
          <Pressable
            style={[styles.card, approvalCount > 0 && styles.cardAlert]}
            onPress={() => router.push('/staff/approvals')}
          >
            <Text style={styles.cardIcon}>⚖️</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{t('staffCostApprovals', lang)}</Text>
              <Text style={styles.cardSub}>
                {approvalCount > 0
                  ? t(approvalCount > 1 ? 'staffConApprovalsMany' : 'staffConApprovalsOne', lang, {
                      n: approvalCount,
                    })
                  : t('staffConApprovalsSub', lang)}
              </Text>
            </View>
            {approvalCount > 0 ? (
              <View style={styles.countPill}>
                <Text style={styles.countPillText}>{approvalCount}</Text>
              </View>
            ) : (
              <Text style={styles.chev}>›</Text>
            )}
          </Pressable>
        ) : null}

        {canSeeIssues ? (
          <Pressable
            style={[styles.card, openIssues > 0 && styles.cardAlert]}
            onPress={() => router.push('/staff/complaints')}
          >
            <Text style={styles.cardIcon}>📮</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{t('staffComplaints', lang)}</Text>
              <Text style={styles.cardSub}>
                {openIssues > 0
                  ? t(openIssues > 1 ? 'staffConComplaintsMany' : 'staffConComplaintsOne', lang, {
                      n: openIssues,
                    })
                  : t('staffConComplaintsSub', lang)}
              </Text>
            </View>
            {openIssues > 0 ? (
              <View style={styles.countPill}>
                <Text style={styles.countPillText}>{openIssues}</Text>
              </View>
            ) : (
              <Text style={styles.chev}>›</Text>
            )}
          </Pressable>
        ) : null}

        {canShop ? (
          <>
            <Text style={styles.sectionLabel}>{t('staffConShortcuts', lang)}</Text>
            <Pressable
              style={[styles.card, styles.cardAccent]}
              onPress={() => router.replace('/(tabs)')}
            >
              <Text style={styles.cardIcon}>🛒</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>{t('staffConShop', lang)}</Text>
                <Text style={styles.cardSub}>{t('staffConShopSub', lang)}</Text>
              </View>
              <Text style={styles.chev}>›</Text>
            </Pressable>
            <Pressable
              style={styles.card}
              onPress={() => Linking.openURL('https://fooducia.health').catch(() => {})}
            >
              <Text style={styles.cardIcon}>🖥️</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>{t('staffConPanel', lang)}</Text>
                <Text style={styles.cardSub}>{t('staffConPanelSub', lang)}</Text>
              </View>
              <Text style={styles.chev}>›</Text>
            </Pressable>
          </>
        ) : null}

        <View style={styles.noteBox}>
          <Text style={styles.note}>
            {t('staffConNote', lang, {
              role: role.label?.toLowerCase() ?? '',
              ai: role.aiAccess ? t('staffConNoteAi', lang) : '',
            })}
          </Text>
        </View>
        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

/** @param {{ value: any, label: string, big?: boolean }} props */
function Kpi({ value, label, big }) {
  return (
    <View style={[styles.kpi, big && { flex: 1.3 }]}>
      <Text style={[styles.kpiValue, big && { color: colors.leafDeep }]}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  scroll: { paddingHorizontal: 20, paddingTop: 8 },
  kpis: { flexDirection: 'row', gap: 10, marginBottom: 18 },
  kpi: {
    flex: 1,
    backgroundColor: colors.white,
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  kpiValue: {
    fontFamily: fonts.display,
    fontSize: 22,
    lineHeight: 26,
    color: colors.ink,
    letterSpacing: -0.5,
  },
  kpiLabel: { fontFamily: fonts.body, fontSize: 11.5, color: colors.ink3, marginTop: 4 },
  sectionLabel: {
    fontFamily: fonts.bodySemi,
    fontSize: 11,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: colors.ink3,
    marginBottom: 10,
    marginTop: 6,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.white,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: 12,
  },
  cardAccent: { borderColor: colors.leafSoft, backgroundColor: '#f6fbf6' },
  cardMarket: { borderColor: colors.leafSoft, backgroundColor: '#f1faf2' },
  cardAlert: { borderColor: '#e3b7ae', backgroundColor: '#fdf4f1' },
  countPill: {
    minWidth: 26,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#c0392b',
    alignItems: 'center',
  },
  countPillText: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.white },
  cardIcon: { fontSize: 26 },
  cardTitle: { fontFamily: fonts.bodySemi, fontSize: 15.5, color: colors.ink },
  cardSub: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  chev: { fontFamily: fonts.display, fontSize: 24, lineHeight: 28, color: colors.ink3 },
  noteBox: { backgroundColor: 'rgba(14,27,20,0.04)', borderRadius: 14, padding: 14, marginTop: 8 },
  note: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink2, lineHeight: 18 },
});
