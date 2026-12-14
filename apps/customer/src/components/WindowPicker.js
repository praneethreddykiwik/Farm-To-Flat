import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import { Moon, Sun, Sunrise, Sunset } from 'lucide-react-native';
import { Glass, Mono, Pressy, Skeleton, Small, Text } from '../ui';
import { colors, fonts, radius, shadow } from '../theme';
import {
  dayNumber,
  dayShort,
  monthShort,
  relativeDayLabel,
  windowHours,
  windowLabel,
} from '../lib/dates';
import { deadlineFrom, secondsLeft } from '../lib/countdown';
import { useSelector } from 'react-redux';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';

/** "Today" / "Tomorrow" in the reader's language; any other day keeps the label lib/dates gives. */
const dayLabel = (iso, lang) => {
  const label = relativeDayLabel(iso);
  if (label === 'Today') return t('buyToday', lang);
  if (label === 'Tomorrow') return t('buyTomorrow', lang);
  return label;
};

/** "12:45" / "1:02:45" from a whole number of seconds. */
function hms(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}

/**
 * Seconds of ordering time left on a window, and whether that is down to the wire.
 *
 * Deliberately NOT just `w.showCountdown`. An over-the-air update reaches phones long before (or
 * without) the matching API deploy, and the old API only sets `showCountdown` inside the last few
 * minutes — which is the bug the tester hit as "the timer is not started". Deriving both from
 * `secondsUntilCutoff`, which every API version sends, makes the timer work against either server.
 */
const COUNTDOWN_URGENT_SECONDS = 15 * 60;
const countdownFor = (w) => Number(w?.secondsUntilCutoff) || 0;
const urgentFor = (w) =>
  typeof w?.isUrgent === 'boolean' ? w.isUrgent : countdownFor(w) <= COUNTDOWN_URGENT_SECONDS;

/**
 * Live ticking "closes in 59:59" — shown for the WHOLE time a window is open, not just the last
 * few minutes, so a customer looking at 2:15 PM at a window that closes at 3:15 PM sees the hour
 * counting down. Ticks client-side from the server's `secondsUntilCutoff` snapshot (no per-second
 * network polling); resets whenever a fresh snapshot arrives from a refetch. `urgent` turns it red
 * inside the community's warning window.
 */
function CutoffCountdown({ windowId, secondsUntilCutoff, urgent }) {
  const lang = useSelector(selectLanguage);
  const [left, setLeft] = useState(secondsUntilCutoff);
  useEffect(() => {
    // Re-sync to the server's latest snapshot whenever it changes (a refetch, or a new window),
    // then tick locally every second in between — intentional, not the "derive state" antipattern.
    // Review #48 (21 Nov 2026): this used to count a counter down by one per tick, which falls
    // behind whenever the timer is throttled or paused (app in the background). The snapshot is
    // now a deadline, and each tick reads the clock against it.
    const deadline = deadlineFrom(secondsUntilCutoff, Date.now());
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLeft(secondsLeft(deadline, Date.now()));
    const timer = setInterval(() => setLeft(secondsLeft(deadline, Date.now())), 1000);
    return () => clearInterval(timer);
  }, [windowId, secondsUntilCutoff]);
  return (
    <Mono
      color={urgent ? colors.tomato : colors.leafDeep}
      style={{ fontSize: 12, fontWeight: '700' }}
    >
      {t('buyOrderIn', lang, { time: hms(left) })}
    </Mono>
  );
}

/**
 * The look of a window, chosen from when it DELIVERS rather than from its key.
 *
 * A community can now name and time its own windows, so "is this the morning one?" is no longer
 * answerable from the key — an operator may run one called "Afternoon" starting at 14:00. Reading
 * the start hour means a new window gets a sensible icon and tint the day it is created, with no
 * app release. Falls back to the key for a past order whose window no longer exists.
 */
function windowLook(w) {
  const h = w?.start ? Number(String(w.start).slice(0, 2)) : w?.window === 'EVENING' ? 17 : 6;
  if (h < 8) return { Icon: Sunrise, tint: colors.butter };
  if (h < 15) return { Icon: Sun, tint: colors.butter };
  if (h < 19) return { Icon: Sunset, tint: colors.lilac };
  return { Icon: Moon, tint: colors.lilac };
}

/**
 * Date strip + one card per window the community runs that day.
 * @param {{ windows: any[]|undefined, loading?: boolean, value: {date:string, window:string}|null, onChange: (v: {date:string, window:string}) => void }} props
 */
export function WindowPicker({ windows, loading, value, onChange }) {
  const lang = useSelector(selectLanguage);
  const days = useMemo(() => {
    const map = new Map();
    (windows || []).forEach((w) => {
      if (!map.has(w.date)) map.set(w.date, []);
      map.get(w.date).push(w);
    });
    return [...map.entries()];
  }, [windows]);
  const selectedDate = value?.date || days[0]?.[0];
  const slots = days.find(([d]) => d === selectedDate)?.[1] || [];

  if (loading) {
    return (
      <View style={{ gap: 12 }}>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} width={64} height={76} radius={radius.md} />
          ))}
        </View>
        <Skeleton height={84} />
        <Skeleton height={84} />
      </View>
    );
  }
  if (!days.length) {
    return (
      <Small muted center style={{ paddingVertical: 24 }}>
        {t('buyNoDeliveryDays', lang)}
      </Small>
    );
  }

  return (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.strip}
        contentContainerStyle={styles.days}
      >
        {days.map(([date, ws]) => {
          const active = date === selectedDate;
          const anyOpen = ws.some((w) => w.isOpen);
          return (
            <Pressy
              key={date}
              onPress={() =>
                onChange({
                  date,
                  window:
                    value?.date === date
                      ? value.window
                      : ws.find((w) => w.isOpen)?.window || ws[0].window,
                })
              }
              haptics="select"
              disabled={!anyOpen}
            >
              <View
                style={[
                  styles.day,
                  active && styles.dayActive,
                  !anyOpen && { opacity: 0.4 },
                  active && shadow.soft,
                ]}
              >
                <Small
                  color={active ? 'rgba(243,245,239,0.7)' : colors.ink3}
                  style={{ fontSize: 11 }}
                >
                  {dayShort(date).toUpperCase()}
                </Small>
                <Text
                  style={{
                    fontFamily: fonts.display,
                    fontSize: 22,
                    lineHeight: 26,
                    color: active ? colors.sprout : colors.ink,
                    marginTop: 2,
                  }}
                >
                  {dayNumber(date)}
                </Text>
                <Small
                  color={active ? 'rgba(243,245,239,0.7)' : colors.ink3}
                  style={{ fontSize: 11 }}
                >
                  {monthShort(date)}
                </Small>
              </View>
            </Pressy>
          );
        })}
      </ScrollView>
      <Small muted style={{ marginTop: 12, marginBottom: 8 }}>
        {dayLabel(selectedDate, lang)} ·{' '}
        {selectedDate === days[0]?.[0]
          ? t('buyEarliestAvailable', lang)
          : t('buyPickAWindow', lang)}
      </Small>
      <Animated.View layout={LinearTransition.springify().damping(18)} style={{ gap: 10 }}>
        {slots.map((w) => {
          const active = value?.date === w.date && value?.window === w.window;
          const { Icon, tint } = windowLook(w);
          const hours = windowHours(w.window, w, lang);
          return (
            <Animated.View key={w.id} entering={FadeIn.duration(200)}>
              <Pressy
                onPress={() => onChange({ date: w.date, window: w.window })}
                disabled={!w.isOpen}
                haptics="select"
                scale={0.985}
              >
                <Glass
                  radius={radius.lg}
                  elevated={active}
                  innerStyle={[
                    styles.slot,
                    active && styles.slotActive,
                    !w.isOpen && { opacity: 0.5 },
                  ]}
                >
                  <View style={[styles.slotIcon, { backgroundColor: tint }]}>
                    <Icon size={20} color={colors.ink} strokeWidth={2.2} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium">{windowLabel(w.window, w, lang)}</Text>
                    {hours ? <Small muted>{hours}</Small> : null}
                  </View>
                  {w.isOpen && countdownFor(w) > 0 ? (
                    <CutoffCountdown
                      windowId={w.id}
                      secondsUntilCutoff={countdownFor(w)}
                      urgent={urgentFor(w)}
                    />
                  ) : w.isOpen ? (
                    <Mono color={colors.leafDeep} style={{ fontSize: 12 }}>
                      {t('buyWindowOpen', lang)}
                    </Mono>
                  ) : (
                    <Mono color={colors.ink3} style={{ fontSize: 12 }}>
                      {t('buyWindowClosed', lang)}
                    </Mono>
                  )}
                  <View style={[styles.radio, active && styles.radioActive]}>
                    {active ? <View style={styles.radioDot} /> : null}
                  </View>
                </Glass>
              </Pressy>
            </Animated.View>
          );
        })}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Keeps its own height: a horizontal ScrollView otherwise grows like flex: 1 (tracker 15 Dec).
  strip: { flexGrow: 0, flexShrink: 0 },
  days: { gap: 10, paddingVertical: 4 },
  day: {
    width: 64,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.6)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.8)',
  },
  dayActive: { backgroundColor: colors.night, borderColor: colors.night },
  slot: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  slotActive: { backgroundColor: 'rgba(255,255,255,0.4)' },
  slotIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: 'rgba(14,27,20,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioActive: { borderColor: colors.leaf, backgroundColor: colors.leaf },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.sprout },
});
