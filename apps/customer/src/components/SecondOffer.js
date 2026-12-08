import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useSelector } from 'react-redux';
import { BadgePercent, X } from 'lucide-react-native';
import { Button, Glass, Pressy, Sheet, Small, Text, Title } from '../ui';
import { useGetNudgesQuery, useOfferPopupSeenMutation } from '../api/api';
import { selectLanguage } from '../features/ui/uiSlice';
import { kv } from '../lib/kv';
import { t } from '../lib/i18n';
import { offerCopy, offerMsLeft } from '../lib/nudges';
import { todayISO } from '../lib/dates';
import { track } from '../lib/tracking';
import { colors, radius } from '../theme';

/**
 * The second-order offer (Rapture7 Build List row 10, 9 Dec 2026): from the first delivery until it
 * is used or its days run out, a small Home banner with a live countdown — "6 days 4 h left for 10%
 * off your second order" — and, once per household, a pop-up explaining it.
 *
 * Every number is the server's (GET /nudges). Nothing here works out a discount: the basket shows
 * the one the server applied. When the server says there is no offer, nothing is drawn.
 */

const K_BANNER_SEEN = 'secondOffer.bannerSeenOn';

export function SecondOfferBanner({ style }) {
  const lang = useSelector(selectLanguage);
  const { data } = useGetNudgesQuery();
  const offer = data?.offer || null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!offer) return undefined;
    const id = setInterval(() => setNow(Date.now()), 60e3);
    return () => clearInterval(id);
  }, [offer]);
  const msLeft = offerMsLeft(offer, now);
  const visible = !!offer && offer.showBanner && msLeft > 0;
  // offer_reminder_shown, surface home: once a day is enough to know it was seen.
  useEffect(() => {
    if (!visible || kv.getString(K_BANNER_SEEN) === todayISO()) return;
    kv.setString(K_BANNER_SEEN, todayISO());
    track('offer_reminder_shown', { surface: 'home', days_left: offer.daysLeft });
  }, [visible, offer]);
  if (!visible) return null;
  const copy = offerCopy(offer, lang, msLeft);
  return (
    <View style={style}>
      <Glass radius={radius.lg} innerStyle={styles.row}>
        <BadgePercent size={18} color={colors.leafDeep} />
        <View style={{ flex: 1 }}>
          <Text variant="smallMedium">{copy.banner}</Text>
          <Small muted>{copy.bannerSub}</Small>
        </View>
      </Glass>
    </View>
  );
}

/** The one-time pop-up after the first order is delivered. Closing it in any way counts as seen. */
export function SecondOfferPopup() {
  const lang = useSelector(selectLanguage);
  const focused = useIsFocused();
  const { data } = useGetNudgesQuery();
  const [markSeen] = useOfferPopupSeenMutation();
  const sheet = useRef(/** @type {any} */ (null));
  const shown = useRef(false);
  const offer = data?.offer || null;

  useEffect(() => {
    if (!offer?.showPopup || !focused || shown.current) return undefined;
    const id = setTimeout(() => {
      shown.current = true;
      sheet.current?.present();
      track('offer_reminder_shown', { surface: 'popup', days_left: offer.daysLeft });
    }, 1200);
    return () => clearTimeout(id);
  }, [offer, focused]);

  if (!offer) return null;
  const copy = offerCopy(offer, lang, offerMsLeft(offer));
  const done = () => {
    markSeen()
      .unwrap()
      .catch(() => {});
  };
  const close = () => sheet.current?.dismiss();
  return (
    <Sheet ref={sheet} onDismiss={done}>
      <View style={styles.head}>
        <View style={{ flex: 1 }}>
          <Title>{copy.title}</Title>
        </View>
        <Pressy
          onPress={close}
          haptics="select"
          accessibilityRole="button"
          accessibilityLabel={t('close', lang)}
          style={styles.x}
        >
          <X size={18} color={colors.ink} />
        </Pressy>
      </View>
      <Small muted style={{ marginBottom: 16 }}>
        {copy.body}
      </Small>
      <Button title={t('offerPopupOk', lang)} variant="accent" onPress={close} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 10 },
  x: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(14,27,20,0.06)',
  },
});
