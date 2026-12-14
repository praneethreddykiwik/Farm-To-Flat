import React, { useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { goBack } from '../src/lib/goBack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, CalendarClock, Gift, Lock, Trophy, UserPlus } from 'lucide-react-native';
import { Ambient, Button, Display, Glass, Label, Pressy, Skeleton, Small, Text } from '../src/ui';
import { CommunityTowers } from '../src/components/CommunityTowers';
import { LeaderboardOptIn } from '../src/components/LeaderboardOptIn';
import { useGetLeaderboardCompareQuery, useGetLeaderboardQuery } from '../src/api/api';
import { selectLanguage, selectReducedMotion } from '../src/features/ui/uiSlice';
import {
  clamp01,
  monthEndText,
  nextStepText,
  pct,
  rowName,
  scoreText,
} from '../src/lib/leaderboard';
import { t } from '../src/lib/i18n';
import { track } from '../src/lib/tracking';
import { colors, fonts, radius } from '../src/theme';

/**
 * The community leaderboard (WP-17; Leaderboard Strategy v4).
 *
 * Locked (below the threshold): the town picture charging up to "18 of 30 households", what opens
 * and when, an invite button, and the opt-in so names are ready on opening day.
 * Open: the towers filling with this month's orders, the two boards (Most orders, Top inviters —
 * this month and all time), the household's own place and the one step that moves it up, last
 * month's winners once approved, and the communities compared.
 *
 * Other households appear only by the name they chose, or as "a neighbour in Tower C". Flat
 * numbers never. That is the server's promise (routes/leaderboard.js); this screen only shows it.
 */
export default function Leaderboard() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lang = useSelector(selectLanguage);
  const reduced = useSelector(selectReducedMotion);
  const q = useGetLeaderboardQuery(undefined, { refetchOnMountOrArgChange: true });
  const data = q.data;
  const showCompare = !!data?.community && data?.features?.compare !== false;
  const cmp = useGetLeaderboardCompareQuery(undefined, { skip: !showCompare });
  const [board, setBoard] = useState(/** @type {'orders'|'invites'} */ ('orders'));
  const [period, setPeriod] = useState(/** @type {'month'|'all'} */ ('month'));
  const [tower, setTower] = useState(/** @type {number|null} */ (null));
  const [other, setOther] = useState(/** @type {number|null} */ (null));

  const unlocked = !!data?.status?.unlocked;
  const view = unlocked ? data?.boards?.[board]?.[period] : null;

  // leaderboard_viewed (board, own rank) — once per board/period the household actually looks at.
  useEffect(() => {
    if (!unlocked || !view) return;
    track('leaderboard_viewed', { board, period, own_rank: view.me?.rank ?? null });
  }, [unlocked, board, period, view]);

  const towers = useMemo(() => data?.towers || [], [data]);
  const lockedFill = data?.status ? clamp01(data.status.households / data.status.unlockAt) : 0;
  const towerItems = useMemo(
    () =>
      towers.map((tw) => ({
        key: tw.block,
        label: tw.block,
        fill: unlocked ? tw.fill : lockedFill,
      })),
    [towers, unlocked, lockedFill],
  );
  const communities = useMemo(() => cmp.data?.communities || [], [cmp.data]);
  const compareItems = useMemo(
    () => communities.map((c) => ({ key: c.id, label: c.name, fill: c.fill, mine: c.isMine })),
    [communities],
  );

  const ends = monthEndText(data?.monthEnd, lang);

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 12,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 48,
        }}
        refreshControl={
          <RefreshControl
            refreshing={q.isFetching && !!data}
            onRefresh={() => {
              q.refetch();
              if (showCompare) cmp.refetch();
            }}
            tintColor={colors.leaf}
          />
        }
      >
        <Pressy
          onPress={() => goBack(router)}
          haptics="select"
          accessibilityLabel={t('back', lang)}
        >
          <Glass radius={radius.pill} innerStyle={styles.back}>
            <ArrowLeft size={20} color={colors.ink} />
          </Glass>
        </Pressy>

        <Display style={{ marginTop: 18 }}>{t('lbTitle', lang)}</Display>
        {data?.community ? (
          <View style={styles.subRow}>
            <Small muted style={{ flexShrink: 1 }} numberOfLines={1}>
              {data.community.name}
            </Small>
            {ends ? (
              <View style={styles.chip}>
                <CalendarClock size={13} color={colors.leafDeep} />
                <Small color={colors.leafDeep}>{ends}</Small>
              </View>
            ) : null}
          </View>
        ) : null}

        {q.isLoading ? (
          <View style={{ marginTop: 22, gap: 14 }}>
            <Skeleton height={230} radius={radius.xl} />
            <Skeleton height={120} radius={radius.lg} />
          </View>
        ) : q.isError ? (
          <Glass radius={radius.lg} innerStyle={{ padding: 18, marginTop: 22 }}>
            <Text variant="bodyMedium">{t('lbLoadFailed', lang)}</Text>
            <Button title={t('tryAgain', lang)} onPress={q.refetch} style={{ marginTop: 14 }} />
          </Glass>
        ) : data?.enabled === false ? (
          <Glass radius={radius.lg} innerStyle={{ padding: 18, marginTop: 22 }}>
            <Text variant="bodyMedium">{t('lbOff', lang)}</Text>
          </Glass>
        ) : !data?.community ? (
          <Glass radius={radius.lg} innerStyle={{ padding: 18, marginTop: 22 }}>
            <Text variant="bodyMedium">{t('lbNoAddress', lang)}</Text>
            <Button
              title={t('addAnotherAddress', lang)}
              onPress={() => router.push('/address/new')}
              style={{ marginTop: 14 }}
            />
          </Glass>
        ) : (
          <Animated.View entering={reduced ? undefined : FadeInDown.duration(360)}>
            {/* The town */}
            {towerItems.length ? (
              <Glass radius={radius.xl} innerStyle={styles.scene} style={{ marginTop: 20 }}>
                <View style={styles.sceneHead}>
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium">
                      {unlocked ? t('lbTowersTitle', lang) : t('lbComingSoon', lang)}
                    </Text>
                    <Small muted>
                      {unlocked
                        ? t('lbTowersSub', lang)
                        : t('lbLockedProgress', lang, {
                            count: data.status.households,
                            total: data.status.unlockAt,
                          })}
                    </Small>
                  </View>
                  {!unlocked ? (
                    <View style={styles.lock}>
                      <Lock size={16} color={colors.ink2} />
                    </View>
                  ) : null}
                </View>
                <CommunityTowers
                  items={towerItems}
                  dim={!unlocked}
                  selected={unlocked ? tower : null}
                  onSelect={unlocked ? (i) => setTower(i === tower ? null : i) : undefined}
                  height={towerItems.length > 9 ? 250 : 220}
                  accessibilityLabel={
                    unlocked
                      ? t('lbTowersTitle', lang)
                      : t('lbLockedProgress', lang, {
                          count: data.status.households,
                          total: data.status.unlockAt,
                        })
                  }
                />
                {unlocked && tower != null && towers[tower] ? (
                  <Small center style={{ marginTop: 4 }}>
                    {towers[tower].homes > 0
                      ? t('lbTowerDetail', lang, {
                          block: towers[tower].block,
                          ordered: towers[tower].ordered,
                          homes: towers[tower].homes,
                          pct: pct(towers[tower].fill),
                        })
                      : t('lbTowerEmpty', lang, { block: towers[tower].block })}
                  </Small>
                ) : null}
              </Glass>
            ) : null}

            {!unlocked ? (
              <Locked data={data} lang={lang} onInvite={() => router.push('/invite')} />
            ) : (
              <>
                {data.excluded ? (
                  <Small muted style={{ marginTop: 14 }}>
                    {t('lbExcluded', lang)}
                  </Small>
                ) : null}
                <View style={[styles.segment, { marginTop: 20 }]}>
                  {[
                    ['orders', t('lbBoardOrders', lang)],
                    ['invites', t('lbBoardInvites', lang)],
                  ].map(([k, label]) => (
                    <Seg
                      key={k}
                      label={label}
                      on={board === k}
                      onPress={() => setBoard(/** @type {any} */ (k))}
                    />
                  ))}
                </View>
                <View style={[styles.segment, styles.segmentSmall]}>
                  {[
                    ['month', t('lbThisMonth', lang)],
                    ['all', t('lbAllTime', lang)],
                  ].map(([k, label]) => (
                    <Seg
                      key={k}
                      small
                      label={label}
                      on={period === k}
                      onPress={() => setPeriod(/** @type {any} */ (k))}
                    />
                  ))}
                </View>

                {view ? <MyPlace view={view} board={board} lang={lang} /> : null}

                <Glass
                  radius={radius.lg}
                  innerStyle={{ paddingVertical: 6 }}
                  style={{ marginTop: 12 }}
                >
                  {view?.rows?.length ? (
                    view.rows.map((r) => (
                      <Row key={`${r.rank}`} row={r} board={board} lang={lang} />
                    ))
                  ) : (
                    <Small muted style={{ padding: 16 }}>
                      {board === 'orders' ? t('lbEmptyOrders', lang) : t('lbEmptyInvites', lang)}
                    </Small>
                  )}
                </Glass>
                <Small muted style={{ marginTop: 8 }}>
                  {board === 'orders' ? t('lbBoardRule', lang) : t('lbInviteRule', lang)}
                </Small>

                <View style={styles.prizes}>
                  <Gift size={16} color={colors.leafDeep} />
                  <Small color={colors.leafDeep} style={{ flex: 1 }}>
                    {t('lbPrizes', lang)}
                  </Small>
                </View>

                {data.winners?.winners?.length ? (
                  <Winners winners={data.winners} lang={lang} />
                ) : null}
              </>
            )}

            <LeaderboardOptIn
              profile={data.profile}
              intro={unlocked ? null : t('lbLockedOptIn', lang)}
              style={{ marginTop: 22 }}
            />

            {showCompare && compareItems.length > 1 ? (
              <>
                <Label style={{ marginTop: 26, marginBottom: 8 }}>
                  {t('lbCompareTitle', lang)}
                </Label>
                <Glass radius={radius.xl} innerStyle={styles.scene}>
                  <Small muted>{t('lbCompareSub', lang)}</Small>
                  <CommunityTowers
                    row
                    items={compareItems}
                    selected={other}
                    onSelect={(i) => setOther(i === other ? null : i)}
                    height={170}
                    accessibilityLabel={t('lbCompareTitle', lang)}
                  />
                  {other != null && communities[other] ? (
                    <Small center>
                      {t('lbCompareDetail', lang, {
                        name: communities[other].name,
                        ordered: communities[other].orderedThisMonth,
                        homes: communities[other].households,
                        pct: pct(communities[other].fill),
                      })}
                    </Small>
                  ) : null}
                  <View style={{ marginTop: 10, gap: 6 }}>
                    {communities.map((c) => (
                      <View key={c.id} style={styles.cmpRow}>
                        <Small style={{ flex: 1 }} numberOfLines={1}>
                          {c.name}
                          {c.isMine ? `  · ${t('lbYours', lang)}` : ''}
                        </Small>
                        <View style={styles.bar}>
                          <View
                            style={[
                              styles.barFill,
                              { width: `${pct(c.fill)}%` },
                              c.isMine && { backgroundColor: colors.leaf },
                            ]}
                          />
                        </View>
                        <Small muted style={styles.cmpPct}>{`${pct(c.fill)}%`}</Small>
                      </View>
                    ))}
                  </View>
                </Glass>
              </>
            ) : null}
          </Animated.View>
        )}
      </ScrollView>
    </View>
  );
}

function Locked({ data, lang, onInvite }) {
  const s = data.status;
  const share = clamp01(s.households / s.unlockAt);
  return (
    <Glass radius={radius.lg} innerStyle={{ padding: 16 }} style={{ marginTop: 14 }}>
      <Text variant="bodyMedium">{t('lbLockedTitle', lang)}</Text>
      <View style={[styles.bar, { marginTop: 12, height: 10, width: '100%', borderRadius: 5 }]}>
        <View style={[styles.barFill, { width: `${Math.round(share * 100)}%`, height: 10 }]} />
      </View>
      <Small style={{ marginTop: 8 }}>
        {t('lbLockedProgress', lang, { count: s.households, total: s.unlockAt })}
        {s.remaining > 0 ? ` · ${t('lbLockedRemaining', lang, { n: s.remaining })}` : ''}
      </Small>
      <Small muted style={{ marginTop: 10 }}>
        {t('lbLockedBody', lang, { total: s.unlockAt, community: data.community.name })}
      </Small>
      <Button
        title={t('lbInviteCta', lang)}
        onPress={onInvite}
        icon={<UserPlus size={18} color={colors.inkOnDark} />}
        style={{ marginTop: 14 }}
      />
    </Glass>
  );
}

function Seg({ label, on, onPress, small = false }) {
  return (
    <Pressy
      onPress={onPress}
      haptics="select"
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={{ flex: 1 }}
    >
      <View style={[styles.seg, small && styles.segSmall, on && styles.segOn]}>
        <Text
          variant={small ? 'small' : 'bodyMedium'}
          color={on ? colors.inkOnDark : colors.ink2}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </Pressy>
  );
}

function MyPlace({ view, board, lang }) {
  const me = view.me || {};
  const step = nextStepText(me.next, lang);
  return (
    <Glass radius={radius.lg} innerStyle={styles.mine} style={{ marginTop: 14 }}>
      <View style={styles.trophy}>
        <Trophy size={20} color={colors.leafDeep} />
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium">
          {me.rank ? t('lbYourRank', lang, { rank: me.rank }) : t('lbNotRanked', lang)}
          {me.rank ? `  ·  ${scoreText(board, me.score, lang)}` : ''}
        </Text>
        {step ? (
          <Small muted style={{ marginTop: 2 }}>
            {step}
          </Small>
        ) : null}
      </View>
    </Glass>
  );
}

function Row({ row, board, lang }) {
  const medal = row.rank <= 3 ? [colors.amber, colors.ink3, colors.blush][row.rank - 1] : null;
  return (
    <View style={[styles.row, row.isMe && styles.rowMe]}>
      <View style={[styles.rank, medal && { backgroundColor: medal }]}>
        <Text variant="smallMedium" color={medal ? colors.white : colors.ink2}>
          {row.rank}
        </Text>
      </View>
      <Text
        variant={row.isMe ? 'bodyMedium' : 'body'}
        style={{ flex: 1 }}
        numberOfLines={1}
        color={row.name || row.isMe ? colors.ink : colors.ink2}
      >
        {rowName(row, lang)}
        {row.isMe && row.name ? `  · ${t('lbYou', lang)}` : ''}
      </Text>
      <Small muted>{scoreText(board, row.score, lang)}</Small>
    </View>
  );
}

function Winners({ winners, lang }) {
  const mine = winners.winners.some((w) => w.isMe);
  return (
    <>
      <Label style={{ marginTop: 26, marginBottom: 8 }}>{t('lbWinnersTitle', lang)}</Label>
      <Glass radius={radius.lg} innerStyle={{ padding: 14, gap: 10 }}>
        {mine ? (
          <Text variant="bodyMedium" color={colors.leafDeep}>
            {t('lbYouWon', lang)}
          </Text>
        ) : null}
        {['invites', 'orders'].map((b) => {
          const list = winners.winners.filter((w) => w.board === b);
          if (!list.length) return null;
          return (
            <View key={b} style={{ gap: 4 }}>
              <Small muted>
                {b === 'orders' ? t('lbBoardOrders', lang) : t('lbBoardInvites', lang)}
              </Small>
              {list.map((w) => (
                <View key={`${b}${w.place}`} style={styles.winner}>
                  <Text variant="smallMedium" style={{ width: 28 }}>{`#${w.place}`}</Text>
                  <Text variant="body" style={{ flex: 1 }} numberOfLines={1}>
                    {rowName(w, lang)}
                  </Text>
                  <Small muted>{scoreText(b, w.score, lang)}</Small>
                </View>
              ))}
            </View>
          );
        })}
      </Glass>
    </>
  );
}

const styles = StyleSheet.create({
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6, flexWrap: 'wrap' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.leafSoft,
  },
  scene: { padding: 14 },
  sceneHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  lock: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.canvasDeep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segment: {
    flexDirection: 'row',
    gap: 6,
    padding: 4,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.62)',
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  segmentSmall: { marginTop: 8, alignSelf: 'center', width: '70%' },
  seg: {
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  segSmall: { height: 32 },
  segOn: { backgroundColor: colors.night },
  mine: { padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  trophy: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  rowMe: { backgroundColor: colors.leafSoft, borderRadius: radius.md, marginHorizontal: 6 },
  rank: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.canvasDeep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  prizes: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16 },
  winner: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cmpRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bar: {
    width: 90,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.canvasDeep,
    overflow: 'hidden',
  },
  barFill: { height: 8, borderRadius: 4, backgroundColor: colors.sproutDeep },
  cmpPct: { width: 38, textAlign: 'right', fontFamily: fonts.bodyMedium },
});
