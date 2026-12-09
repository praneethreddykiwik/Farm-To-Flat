import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import Animated, { FadeInLeft } from 'react-native-reanimated';
import { Check } from 'lucide-react-native';
import { Small, Text } from '../ui';
import { colors, motion } from '../theme';
import { useSelector } from 'react-redux';
import { clockIn, formatDateTime, windowEnd } from '../lib/dates';
import { t } from '../lib/i18n';
import { selectLanguage } from '../features/ui/uiSlice';

// Labels resolve per render against the chosen language — the strings used to be baked into this
// array, so the whole track order screen stayed English even with the app set to Telugu.
const STEPS = [
  { key: 'CONFIRMED', label: 'stepConfirmed', hint: 'stepConfirmedHint' },
  { key: 'PACKING', label: 'stepPacked', hint: 'stepPackedHint' },
  { key: 'OUT_FOR_DELIVERY', label: 'stepOnItsWay', hint: 'stepOnItsWayHint' },
  { key: 'DELIVERED', label: 'stepDelivered', hint: 'stepDeliveredHint' },
];

// Rapture7 WP-13: the farm-to-door tracker. Stages move on a staff tap; no clock times.
const TRACK = {
  PLACED: ['trkPlaced', 'trkPlacedHint'],
  LOCKED: ['trkLocked', 'trkLockedHint'],
  HARVESTED: ['trkHarvested', 'trkHarvestedHint'],
  PACKED: ['trkPacked', 'trkPackedHint'],
  ON_ITS_WAY: ['trkOnWay', 'trkOnWayHint'],
  DELIVERED: ['trkDelivered', 'trkDeliveredHint'],
};

/**
 * @param {{ status: string, timeline?: {status:string, at:string}[], tracker?: any, hours?: string, cutoff?: string|null }} props
 */
export function OrderStatusTimeline({
  status,
  timeline = [],
  tracker = null,
  hours = '',
  cutoff = null,
}) {
  const lang = useSelector(selectLanguage);
  if (tracker?.stages?.length)
    return <Tracker tracker={tracker} lang={lang} hours={hours} cutoff={cutoff} />;
  if (status === 'CANCELLED' || status === 'PAYMENT_FAILED' || status === 'PENDING_PAYMENT') {
    const at = timeline.find((t) => t.status === status)?.at;
    return (
      <View style={styles.single}>
        <Text variant="bodyMedium">
          {status === 'CANCELLED'
            ? t('orderCancelled', lang)
            : status === 'PAYMENT_FAILED'
              ? t('paymentDidNotGoThrough', lang)
              : t('waitingForPayment', lang)}
        </Text>
        {at ? <Small muted>{formatDateTime(at)}</Small> : null}
      </View>
    );
  }
  const reached = STEPS.findIndex((s) => s.key === status);
  return (
    <View>
      {STEPS.map((s, i) => {
        const done = i <= reached;
        const current = i === reached;
        const at = timeline.find((t) => t.status === s.key)?.at;
        return (
          <Animated.View
            key={s.key}
            entering={FadeInLeft.delay(i * motion.stagger).duration(320)}
            style={styles.row}
          >
            <View style={styles.rail}>
              <View style={[styles.node, done && styles.nodeDone, current && styles.nodeCurrent]}>
                {done ? (
                  <Check
                    size={12}
                    color={current ? colors.ink : colors.inkOnDark}
                    strokeWidth={3}
                  />
                ) : null}
              </View>
              {i < STEPS.length - 1 ? (
                <View style={[styles.line, i < reached && styles.lineDone]} />
              ) : null}
            </View>
            <View style={styles.body}>
              <Text variant="bodyMedium" color={done ? colors.ink : colors.ink3}>
                {t(s.label, lang)}
              </Text>
              <Small muted>{at ? formatDateTime(at) : t(s.hint, lang)}</Small>
            </View>
          </Animated.View>
        );
      })}
    </View>
  );
}

function Tracker({ tracker, lang, hours, cutoff }) {
  const n = tracker.stages.length;
  const doneBy = windowEnd(hours);
  // The order's own cut-off ("9 PM" once the owner applies the promise, the community's time
  // until then), so these two steps never contradict the "change until …" line lower down.
  const lockAt = clockIn(cutoff, lang);
  return (
    <View>
      {tracker.late ? (
        <View style={styles.late}>
          <Small color={colors.ink}>{t('trkLate', lang)}</Small>
        </View>
      ) : null}
      {tracker.stages.map((s, i) => {
        const [label, hint] = TRACK[s.key] || [s.key, ''];
        const harvest = s.key === 'HARVESTED' && s.done ? tracker.harvest : null;
        return (
          <Animated.View
            key={s.key}
            entering={FadeInLeft.delay(i * motion.stagger).duration(320)}
            style={styles.row}
          >
            <View style={styles.rail}>
              <View
                style={[styles.node, s.done && styles.nodeDone, s.current && styles.nodeCurrent]}
              >
                {s.done ? (
                  <Check
                    size={12}
                    color={s.current ? colors.ink : colors.inkOnDark}
                    strokeWidth={3}
                  />
                ) : null}
              </View>
              {i < n - 1 ? (
                <View style={[styles.line, s.done && !s.current && styles.lineDone]} />
              ) : null}
            </View>
            <View style={styles.body}>
              <Text variant="bodyMedium" color={s.done ? colors.ink : colors.ink3}>
                {s.key === 'LOCKED' && lockAt
                  ? t('trkLockedAt', lang, { time: lockAt })
                  : t(label, lang)}
              </Text>
              <Small muted>
                {harvest?.note ||
                  (s.key === 'PLACED' && lockAt
                    ? t('trkPlacedHintAt', lang, { time: lockAt })
                    : null) ||
                  (s.key === 'DELIVERED' && doneBy
                    ? t('trkDeliveredBy', lang, { time: doneBy })
                    : t(hint, lang))}
              </Small>
              {harvest?.photo ? (
                <Image
                  source={{ uri: harvest.photo }}
                  style={styles.harvest}
                  resizeMode="cover"
                  accessibilityLabel={t('trkHarvestPhoto', lang)}
                />
              ) : null}
            </View>
          </Animated.View>
        );
      })}
      {(tracker.shorts || []).map((x) => (
        <Small key={x.productId} color={colors.ink2} style={{ marginTop: 4 }}>
          {x.outcome === 'REPLACED'
            ? t('trkShortReplaced', lang, { name: x.name, with: x.replacedWith })
            : x.refundedPaise > 0
              ? t('trkShortRefunded', lang, {
                  name: x.name,
                  amount: Math.round(Number(x.refundedPaise) / 100),
                })
              : t('trkShortOffBill', lang, { name: x.name })}
        </Small>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  late: {
    backgroundColor: 'rgba(242,180,65,0.18)',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  harvest: { width: '100%', height: 160, borderRadius: 12, marginTop: 8 },
  row: { flexDirection: 'row', gap: 14 },
  rail: { alignItems: 'center', width: 24 },
  node: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: 'rgba(14,27,20,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.6)',
  },
  nodeDone: { backgroundColor: colors.night, borderColor: colors.night },
  nodeCurrent: { backgroundColor: colors.sprout, borderColor: colors.sprout },
  line: {
    width: 2,
    flex: 1,
    minHeight: 28,
    backgroundColor: 'rgba(14,27,20,0.10)',
    marginVertical: 4,
  },
  lineDone: { backgroundColor: colors.night },
  body: { flex: 1, paddingBottom: 18 },
  single: { paddingVertical: 8 },
});
