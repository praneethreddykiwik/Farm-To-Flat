import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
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
import { useStaffRefresh } from '../../src/hooks/useStaffRefresh';
import { selectEffectiveRole } from '../../src/features/role/roleSlice';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';

/**
 * The microgreens grower's screen (M15–M18). One surface, four views:
 *   Today      — the morning summary, new subscriptions, and what to sow today (with the noon
 *                deadline, R23). The grower marks a box Sown or reports a problem here.
 *   Harvest    — what to harvest & pack for tomorrow's delivery (with the 9 PM deadline, R23). Marks
 *                Harvested / Handed over.
 *   Deliveries — the next 14 days by date (read-only calendar).
 *   Labels     — label data for tomorrow's boxes (M18): pack, size, grams, harvest + use-by, code.
 *
 * No household name, number, address, payment or price is ever shown (R29). Two owner-blocked gaps
 * are marked honestly, never guessed: the grams of each green per size (R18), and the Ultimate box's
 * weekly rotation (R19). The whole screen only opens for a number an admin gave the Grower role; the
 * route guard (app/_layout.js) sends everyone else elsewhere, so this file never renders for them.
 */

const VIEWS = ['today', 'harvest', 'deliveries', 'labels'];
const TAB_KEY = {
  today: 'subGrowerTabToday',
  harvest: 'subGrowerTabHarvest',
  deliveries: 'subGrowerTabDeliveries',
  labels: 'subGrowerTabLabels',
};

// The next step the grower can mark from a given box stage (spec: Sown → Harvested → Handed over).
const NEXT = {
  Scheduled: { stage: 'Sown', key: 'subGrowerMarkSown' },
  Sown: { stage: 'Harvested', key: 'subGrowerMarkHarvested' },
  Harvested: { stage: 'HandedOver', key: 'subGrowerMarkHandedOver' },
};

export default function GrowerScreen() {
  const dispatch = useDispatch();
  const role = useSelector(selectEffectiveRole);
  const lang = useSelector(selectLanguage);
  const [view, setView] = useState('today');
  const [home, setHome] = useState(null);
  const [sowing, setSowing] = useState(null);
  const [harvest, setHarvest] = useState(null);
  const [deliveries, setDeliveries] = useState(null);
  const [labels, setLabels] = useState(null);
  const [error, setError] = useState(false);
  const [busyBox, setBusyBox] = useState(null); // boxId currently being updated
  const [problemFor, setProblemFor] = useState(null); // { subId, boxId } | null
  const [problemNote, setProblemNote] = useState('');

  const load = useCallback(async () => {
    setError(false);
    try {
      // Home is always useful (summary + new subscriptions); the active view's list alongside it.
      const tasks = [adminApi.grower.home().then(setHome)];
      if (view === 'today') tasks.push(adminApi.grower.sowing().then(setSowing));
      else if (view === 'harvest') tasks.push(adminApi.grower.harvest().then(setHarvest));
      else if (view === 'deliveries') tasks.push(adminApi.grower.deliveries().then(setDeliveries));
      else if (view === 'labels') tasks.push(adminApi.grower.labels().then(setLabels));
      await Promise.all(tasks);
    } catch {
      setError(true);
    }
  }, [view]);

  const { refreshing, onRefresh } = useStaffRefresh(load);

  const markStage = useCallback(
    async (subId, boxId, stage) => {
      setBusyBox(boxId);
      try {
        await adminApi.grower.markStage(subId, boxId, stage);
        dispatch(showToast({ title: t('subGrowerMarkedToast', lang), tone: 'success' }));
        await load();
      } catch {
        dispatch(showToast({ title: t('subGrowerActionFailed', lang), tone: 'error' }));
      } finally {
        setBusyBox(null);
      }
    },
    [dispatch, lang, load],
  );

  const sendProblem = useCallback(async () => {
    if (!problemFor) return;
    const { subId, boxId } = problemFor;
    setBusyBox(boxId);
    try {
      await adminApi.grower.reportProblem(subId, boxId, problemNote.trim() || undefined);
      dispatch(showToast({ title: t('subGrowerProblemSent', lang), tone: 'success' }));
      setProblemFor(null);
      setProblemNote('');
      await load();
    } catch {
      dispatch(showToast({ title: t('subGrowerActionFailed', lang), tone: 'error' }));
    } finally {
      setBusyBox(null);
    }
  }, [dispatch, problemFor, problemNote, lang, load]);

  const tabs = useMemo(
    () => VIEWS.map((v) => ({ key: v, label: t(TAB_KEY[v], lang) })),
    [lang],
  );

  const summaryText =
    home &&
    t('subGrowerSummary', lang, {
      sow: home.summary?.sowToday ?? 0,
      harvest: home.summary?.harvestTonight ?? 0,
    });

  return (
    <View style={styles.screen}>
      <StaffHeader
        title={t('subGrowerHeaderTitle', lang)}
        subtitle={t('subGrowerHeaderSubtitle', lang)}
        roleLabel={role.label || t('subGrowerHeaderTitle', lang)}
      />
      {/* Segmented view switcher (local state, not routing — this is one screen). */}
      <View style={styles.segment}>
        {tabs.map((tab) => {
          const on = tab.key === view;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setView(tab.key)}
              style={[styles.seg, on && styles.segOn]}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
            >
              <Text style={[styles.segText, on && styles.segTextOn]}>{tab.label}</Text>
            </Pressable>
          );
        })}
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {summaryText ? <Text style={styles.summary}>{summaryText}</Text> : null}

        {error ? <Text style={styles.empty}>{t('subGrowerLoadFailed', lang)}</Text> : null}

        {view === 'today' ? (
          <>
            {/* New subscriptions (M15 / acceptance #7) */}
            <Text style={styles.h2}>{t('subGrowerNewHeading', lang)}</Text>
            {home?.newSubscriptions?.length ? (
              home.newSubscriptions.map((s) => (
                <View key={s.subscriptionId} style={styles.card}>
                  <Text style={styles.cardTitle}>
                    {s.packName} · {s.sizeLabel}
                  </Text>
                  <Text style={styles.cardSub}>
                    {t('subGrowerSowAndDeliver', lang, { sow: s.sowDate, deliver: s.deliveryDate })}
                  </Text>
                  <Greens row={s} lang={lang} />
                </View>
              ))
            ) : (
              <Text style={styles.empty}>{t('subGrowerNewEmpty', lang)}</Text>
            )}

            {/* To sow today (M16) */}
            <Text style={styles.h2}>{t('subGrowerSowHeading', lang)}</Text>
            <DeadlineLine kind="sow" data={sowing} lang={lang} />
            {sowing?.rows?.length ? (
              sowing.rows.map((r) => (
                <BoxCard
                  key={r.boxId}
                  row={r}
                  lang={lang}
                  busy={busyBox === r.boxId}
                  onMark={markStage}
                  onProblem={() => setProblemFor({ subId: r.subscriptionId, boxId: r.boxId })}
                />
              ))
            ) : (
              <Text style={styles.empty}>{t('subGrowerEmptySow', lang)}</Text>
            )}
          </>
        ) : null}

        {view === 'harvest' ? (
          <>
            <Text style={styles.h2}>{t('subGrowerHarvestHeading', lang)}</Text>
            <DeadlineLine kind="harvest" data={harvest} lang={lang} />
            {harvest?.rows?.length ? (
              harvest.rows.map((r) => (
                <BoxCard
                  key={r.boxId}
                  row={r}
                  lang={lang}
                  busy={busyBox === r.boxId}
                  onMark={markStage}
                  onProblem={() => setProblemFor({ subId: r.subscriptionId, boxId: r.boxId })}
                />
              ))
            ) : (
              <Text style={styles.empty}>{t('subGrowerEmptyHarvest', lang)}</Text>
            )}
          </>
        ) : null}

        {view === 'deliveries' ? (
          <>
            <Text style={styles.h2}>{t('subGrowerDeliveriesHeading', lang)}</Text>
            {deliveries?.rows?.length ? (
              deliveries.rows.map((r) => (
                <View key={r.boxId} style={styles.card}>
                  <View style={styles.rowTop}>
                    <Text style={styles.cardTitle}>
                      {r.packName} · {r.sizeLabel}
                    </Text>
                    <Text style={styles.stagePill}>{r.stageLabel || r.stage}</Text>
                  </View>
                  <Text style={styles.cardSub}>
                    {t('subGrowerDeliver', lang, { date: r.deliveryDate })}
                    {'  ·  '}
                    {t('subGrowerCommunity', lang, { community: r.community || '—' })}
                  </Text>
                </View>
              ))
            ) : (
              <Text style={styles.empty}>{t('subGrowerEmptyDeliveries', lang)}</Text>
            )}
          </>
        ) : null}

        {view === 'labels' ? (
          <>
            <Text style={styles.h2}>{t('subGrowerLabelsHeading', lang)}</Text>
            {labels?.rows?.length ? (
              labels.rows.map((l, i) => (
                <View key={`${l.orderCode || 'box'}-${i}`} style={styles.card}>
                  <Text style={styles.cardTitle}>
                    {l.packName} · {l.sizeLabel}
                  </Text>
                  <Text style={styles.cardSub}>
                    {t('subGrowerGrams', lang, { grams: l.gramsTotal ?? '—' })}
                    {'  ·  '}
                    {t('subGrowerCode', lang, { code: l.orderCode || '—' })}
                  </Text>
                  <Text style={styles.cardSub}>
                    {t('subGrowerHarvestOn', lang, { date: l.harvestDate })}
                    {'  ·  '}
                    {t('subGrowerUseBy', lang, { date: l.useBy })}
                  </Text>
                  <Text style={styles.cardSub}>
                    {t('subGrowerCommunity', lang, { community: l.community || '—' })}
                  </Text>
                </View>
              ))
            ) : (
              <Text style={styles.empty}>{t('subGrowerEmptyLabels', lang)}</Text>
            )}
          </>
        ) : null}

        {!home && !error ? <ActivityIndicator color={colors.leaf} style={{ marginTop: 24 }} /> : null}
      </ScrollView>

      {/* Report-a-problem composer (R24). Admin decides move or refund; this only flags it. */}
      {problemFor ? (
        <View style={styles.modalWrap}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>{t('subGrowerProblemTitle', lang)}</Text>
            <Text style={styles.modalBody}>{t('subGrowerProblemBody', lang)}</Text>
            <TextInput
              style={styles.input}
              value={problemNote}
              onChangeText={setProblemNote}
              placeholder={t('subGrowerProblemPlaceholder', lang)}
              placeholderTextColor={colors.ink3}
              multiline
            />
            <View style={styles.modalBtns}>
              <Pressable
                onPress={() => {
                  setProblemFor(null);
                  setProblemNote('');
                }}
                style={[styles.btn, styles.btnGhost]}
              >
                <Text style={styles.btnGhostText}>{t('subGrowerProblemCancel', lang)}</Text>
              </Pressable>
              <Pressable onPress={sendProblem} style={[styles.btn, styles.btnPrimary]}>
                <Text style={styles.btnPrimaryText}>{t('subGrowerProblemSend', lang)}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** The deadline / overdue line above a sow or harvest list (R23). */
function DeadlineLine({ kind, data, lang }) {
  if (!data) return null;
  const text =
    kind === 'sow'
      ? t('subGrowerSowBy', lang, { time: data.deadline })
      : t('subGrowerHarvestBy', lang, { time: data.deadline, date: data.dueDate });
  return (
    <View style={styles.deadlineRow}>
      <Text style={styles.deadline}>{text}</Text>
      {data.overdue ? <Text style={styles.overdue}>{t('subGrowerOverdue', lang)}</Text> : null}
    </View>
  );
}

/** A box card with its pack, size, greens, gaps and the one action the grower can take. */
function BoxCard({ row, lang, busy, onMark, onProblem }) {
  const next = NEXT[row.stage];
  return (
    <View style={[styles.card, row.overdue && styles.cardOverdue]}>
      <View style={styles.rowTop}>
        <Text style={styles.cardTitle}>
          {row.packName} · {row.sizeLabel || row.sizeKey}
        </Text>
        <Text style={styles.cardSub}>{t('subGrowerBox', lang, { n: row.boxNumber })}</Text>
      </View>
      <Text style={styles.cardSub}>
        {t('subGrowerGrams', lang, { grams: row.gramsTotal ?? '—' })}
        {'  ·  '}
        {t('subGrowerCommunity', lang, { community: row.community || '—' })}
        {row.orderCode ? `  ·  ${t('subGrowerCode', lang, { code: row.orderCode })}` : ''}
      </Text>
      <Greens row={row} lang={lang} />
      <View style={styles.actions}>
        {next ? (
          <Pressable
            disabled={busy}
            onPress={() => onMark(row.subscriptionId, row.boxId, next.stage)}
            style={[styles.btn, styles.btnPrimary, busy && styles.btnDisabled]}
          >
            <Text style={styles.btnPrimaryText}>{t(next.key, lang)}</Text>
          </Pressable>
        ) : null}
        <Pressable disabled={busy} onPress={onProblem} style={[styles.btn, styles.btnGhost]}>
          <Text style={styles.btnGhostText}>{t('subGrowerReportProblem', lang)}</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** The pack's greens, with the two owner-blocked gaps marked honestly (R18 grams, R19 rotation). */
function Greens({ row, lang }) {
  if (!row.greens?.length) return null;
  return (
    <View style={styles.greens}>
      <Text style={styles.greensLabel}>
        {t('subGrowerGreens', lang)}: {row.greens.map((g) => g.name).join(', ')}
      </Text>
      <Text style={styles.gap}>{t('subGrowerGramsGap', lang)}</Text>
      {row.rotating && row.rotationConfigured === false ? (
        <Text style={styles.gap}>{t('subGrowerRotationGap', lang)}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  segment: {
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 8,
    backgroundColor: colors.canvas,
  },
  seg: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.hairline,
    alignItems: 'center',
  },
  segOn: { backgroundColor: colors.leafDeep, borderColor: colors.leafDeep },
  segText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.ink2 },
  segTextOn: { color: colors.white },
  body: { paddingHorizontal: 20, paddingBottom: 48, gap: 10 },
  summary: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14.5,
    color: colors.leafDeep,
    backgroundColor: colors.leafSoft,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    overflow: 'hidden',
  },
  h2: {
    fontFamily: fonts.bodySemi,
    fontSize: 15,
    color: colors.ink,
    marginTop: 10,
    marginBottom: 2,
  },
  deadlineRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
  deadline: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.ink3 },
  overdue: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    color: colors.tomato,
    backgroundColor: colors.tomatoSoft,
    borderRadius: 999,
    paddingVertical: 2,
    paddingHorizontal: 8,
    overflow: 'hidden',
  },
  card: {
    backgroundColor: colors.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    gap: 4,
  },
  cardOverdue: { borderColor: colors.amber },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardTitle: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.ink, flexShrink: 1 },
  cardSub: { fontFamily: fonts.body, fontSize: 13, color: colors.ink2 },
  stagePill: {
    fontFamily: fonts.bodyMedium,
    fontSize: 11.5,
    color: colors.leafDeep,
    backgroundColor: colors.leafSoft,
    borderRadius: 999,
    paddingVertical: 3,
    paddingHorizontal: 9,
    overflow: 'hidden',
  },
  greens: { marginTop: 4, gap: 2 },
  greensLabel: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink2 },
  gap: { fontFamily: fonts.body, fontSize: 11.5, color: colors.amber, fontStyle: 'italic' },
  empty: { fontFamily: fonts.body, fontSize: 13.5, color: colors.ink3, paddingVertical: 8 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  btn: { paddingVertical: 9, paddingHorizontal: 14, borderRadius: 999 },
  btnPrimary: { backgroundColor: colors.leafDeep },
  btnPrimaryText: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.white },
  btnGhost: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.hairline },
  btnGhostText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.ink2 },
  btnDisabled: { opacity: 0.5 },
  modalWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.scrim,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modal: { backgroundColor: colors.white, borderRadius: 20, padding: 18, width: '100%', gap: 10 },
  modalTitle: { fontFamily: fonts.bodySemi, fontSize: 17, color: colors.ink },
  modalBody: { fontFamily: fonts.body, fontSize: 13.5, color: colors.ink2 },
  input: {
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: 12,
    padding: 12,
    minHeight: 72,
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.ink,
    textAlignVertical: 'top',
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
});
