import React, { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useDispatch, useSelector } from 'react-redux';
import { ListChecks, PencilLine, RotateCcw, X } from 'lucide-react-native';
import { Glass, Pressy, Sheet, Small, Text, Title } from '../ui';
import {
  useGetCartQuery,
  useGetNudgesQuery,
  useGetTomorrowBasketQuery,
  useSetCartItemMutation,
  useSetNudgePrefsMutation,
} from '../api/api';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { kv } from '../lib/kv';
import { haptic } from '../lib/haptics';
import { t } from '../lib/i18n';
import { formatPaise } from '../lib/money';
import { ACTION_OF, basketOptions, mayPromptBasket } from '../lib/nudges';
import { todayISO } from '../lib/dates';
import { track } from '../lib/tracking';
import { colors, radius } from '../theme';

/**
 * "Your days" in the owner's simpler version (Rapture7 Build List row 9, 9 Dec 2026).
 *
 * For the morning being shopped for, the server suggests the list from the last same-weekday order
 * and from the last order (only what is on sale now, at today's prices). Choosing one puts those
 * items in the basket — the same editable basket "Repeat your last basket" fills — so anything can
 * be changed before checkout. NOTHING is ordered here.
 *
 * Every way out is offered: the X, "Skip" (not again today on this phone) and "Don't show this
 * again" (saved on the server; Profile turns it back on).
 */

const K_DISMISSED = 'tomorrowBasket.dismissedOn';
const K_SHOWN = 'tomorrowBasket.shownFor';

/** Put a suggested basket's items in the bag. Resolves true only when every line was saved. */
export function useFillBasket() {
  const [setCartItem] = useSetCartItemMutation();
  const dispatch = useDispatch();
  const lang = useSelector(selectLanguage);
  return useCallback(
    async (basket, { choice, from, day }) => {
      let ok = true;
      for (const it of basket.items) {
        try {
          await setCartItem({ productId: it.productId, quantity: String(it.quantity) }).unwrap();
        } catch {
          ok = false;
        }
      }
      track('tomorrow_basket_action', {
        action: ACTION_OF[choice],
        choice,
        from,
        day,
        basket_value: Number(basket.totalPaise) || 0,
      });
      if (ok) {
        haptic.success();
        dispatch(showToast({ title: t('tbFilled', lang), tone: 'success' }));
      } else dispatch(showToast({ title: t('tbFillFailed', lang), tone: 'error' }));
      return ok;
    },
    [setCartItem, dispatch, lang],
  );
}

/** The in-app prompt counts once per household per evening (tomorrow_basket_prompt_sent). */
function recordShown(data) {
  if (!data?.forDate || kv.getString(K_SHOWN) === data.forDate) return;
  kv.setString(K_SHOWN, data.forDate);
  const b = (data.chosenDay && data.usual) || data.sameWeekday || data.lastOrder;
  track('tomorrow_basket_prompt_sent', {
    day: data.forDate,
    basket_value: Number(b?.totalPaise) || 0,
    channel: 'in_app',
  });
}

/**
 * The sheet itself. `ref.current.present()` / `.dismiss()`.
 * @type {any}
 */
export const TomorrowBasketSheet = forwardRef(function TomorrowBasketSheet(
  /** @type {any} */ { data, from = 'basket', onChosen },
  ref,
) {
  const lang = useSelector(selectLanguage);
  const dispatch = useDispatch();
  const fill = useFillBasket();
  const [setPrefs] = useSetNudgePrefsMutation();
  const [busy, setBusy] = useState('');
  const options = useMemo(() => basketOptions(data, lang), [data, lang]);
  const close = () => /** @type {any} */ (ref)?.current?.dismiss();
  const day = Number.isInteger(data?.weekday) ? t(`wd${data.weekday}`, lang) : '';
  const later = (choice) => {
    kv.setString(K_DISMISSED, todayISO());
    track('tomorrow_basket_action', {
      action: ACTION_OF[choice],
      choice,
      from,
      day: data?.forDate || null,
    });
    close();
  };
  const choose = async (o) => {
    if (busy) return;
    setBusy(o.choice);
    kv.setString(K_DISMISSED, todayISO());
    const ok = await fill(o.basket, { choice: o.choice, from, day: data?.forDate });
    setBusy('');
    close();
    onChosen?.(o.choice, ok);
  };
  const never = async () => {
    try {
      await setPrefs({ tomorrowBasketOff: true }).unwrap();
      track('tomorrow_basket_action', {
        action: 'skipped',
        choice: 'never',
        from,
        day: data?.forDate || null,
      });
      dispatch(showToast({ title: t('tbOff', lang), tone: 'neutral' }));
      close();
    } catch {
      dispatch(showToast({ title: t('prefSaveFailed', lang), tone: 'error' }));
    }
  };
  return (
    <Sheet ref={ref} onDismiss={() => kv.setString(K_DISMISSED, todayISO())}>
      <View style={styles.head}>
        <View style={{ flex: 1 }}>
          <Title>{t('tbTitle', lang)}</Title>
          <Small muted style={{ marginTop: 4 }}>
            {t('tbSub', lang, { day })}
          </Small>
        </View>
        <Pressy
          onPress={() => later('skip')}
          haptics="select"
          accessibilityRole="button"
          accessibilityLabel={t('close', lang)}
          style={styles.x}
        >
          <X size={18} color={colors.ink} />
        </Pressy>
      </View>
      <View style={{ gap: 10 }}>
        {options.map((o) => (
          <Pressy
            key={o.choice}
            onPress={() => choose(o)}
            disabled={!!busy}
            haptics="soft"
            accessibilityRole="button"
          >
            <Glass radius={radius.lg} innerStyle={styles.option}>
              <RotateCcw size={18} color={colors.leafDeep} />
              <View style={{ flex: 1 }}>
                <Text variant="smallMedium" numberOfLines={1}>
                  {busy === o.choice ? '…' : o.title}
                </Text>
                <Small muted numberOfLines={1}>
                  {o.sub}
                </Small>
                {o.gone > 0 ? (
                  <Small muted numberOfLines={1}>
                    {t('tbSomeGone', lang, { n: o.gone })}
                  </Small>
                ) : null}
              </View>
            </Glass>
          </Pressy>
        ))}
        <Pressy
          onPress={() => later('custom')}
          disabled={!!busy}
          haptics="soft"
          accessibilityRole="button"
        >
          <Glass radius={radius.lg} innerStyle={styles.option}>
            <PencilLine size={18} color={colors.ink2} />
            <Text variant="smallMedium" style={{ flex: 1 }}>
              {t('tbCustom', lang)}
            </Text>
          </Glass>
        </Pressy>
      </View>
      <View style={styles.foot}>
        <Pressy onPress={() => later('skip')} haptics="select" style={styles.link}>
          <Small muted>{t('tbSkip', lang)}</Small>
        </Pressy>
        <Pressy onPress={never} haptics="select" style={styles.link}>
          <Small muted>{t('tbNever', lang)}</Small>
        </Pressy>
      </View>
    </Sheet>
  );
});

/**
 * In the basket: opens the sheet by itself when the basket is empty (or has one line), and acts on
 * the evening push — `?fill=same_weekday|last_order` (Confirm) fills the basket, `?pick=1` (Edit)
 * opens the sheet. Either way the customer is looking at an editable basket; nothing is ordered.
 */
export function TomorrowBasketPrompt() {
  const params = useLocalSearchParams();
  const fill = useFillBasket();
  const sheet = useRef(/** @type {any} */ (null));
  const cart = useGetCartQuery();
  const { data } = useGetTomorrowBasketQuery(undefined);
  const handled = useRef(false);
  const fillParam = typeof params.fill === 'string' ? params.fill : '';
  const pickParam = params.pick === '1';
  const cartCount = cart.data?.cart?.items?.length ?? 0;

  useEffect(() => {
    if (handled.current || !data || !cart.data) return undefined;
    if (fillParam === 'usual' || fillParam === 'same_weekday' || fillParam === 'last_order') {
      const b =
        fillParam === 'usual'
          ? data.usual
          : fillParam === 'same_weekday'
            ? data.sameWeekday
            : data.lastOrder;
      handled.current = true;
      if (b) fill(b, { choice: fillParam, from: 'push', day: data.forDate });
      return undefined;
    }
    const auto =
      pickParam ||
      mayPromptBasket({
        data,
        cartCount,
        dismissedOn: kv.getString(K_DISMISSED),
        today: todayISO(),
      });
    if (!auto || (!data.usual && !data.sameWeekday && !data.lastOrder)) return undefined;
    handled.current = true;
    const id = setTimeout(() => {
      recordShown(data);
      sheet.current?.present();
    }, 650);
    return () => clearTimeout(id);
  }, [data, cart.data, cartCount, fillParam, pickParam, fill]);

  return (
    <TomorrowBasketSheet
      ref={sheet}
      data={data}
      from={fillParam || pickParam ? 'push' : 'basket'}
    />
  );
}

/** A small card on Home: "Tomorrow's basket: same as last Monday?" — opens the sheet. */
export function TomorrowBasketCard({ style }) {
  const lang = useSelector(selectLanguage);
  const router = useRouter();
  const nudges = useGetNudgesQuery();
  const cart = useGetCartQuery();
  const on = nudges.data?.tomorrowBasket?.homeCard === true;
  const { data } = useGetTomorrowBasketQuery(undefined, { skip: !on });
  const sheet = useRef(/** @type {any} */ (null));
  const cartCount = cart.data?.cart?.items?.length ?? 0;
  if (!on || !data || data.enabled === false || data.off || data.alreadyOrdered) return null;
  const usual = data.chosenDay && data.usual;
  const b = usual || data.sameWeekday || data.lastOrder;
  if (!b || cartCount > 1) return null;
  const day = Number.isInteger(data.weekday) ? t(`wd${data.weekday}`, lang) : '';
  return (
    <View style={style}>
      <Pressy
        onPress={() => {
          recordShown(data);
          sheet.current?.present();
        }}
        haptics="soft"
        scale={0.985}
        accessibilityRole="button"
      >
        <Glass radius={radius.lg} innerStyle={styles.option}>
          <ListChecks size={18} color={colors.leafDeep} />
          <View style={{ flex: 1 }}>
            <Text variant="smallMedium" numberOfLines={1}>
              {usual
                ? t('tbHomeCardUsual', lang)
                : data.sameWeekday
                  ? t('tbHomeCard', lang, { day })
                  : t('tbHomeCardLast', lang)}
            </Text>
            <Small muted numberOfLines={1}>
              {t('tbHomeCardSub', lang, {
                count: b.items.length,
                total: formatPaise(b.totalPaise),
              })}
            </Small>
          </View>
        </Glass>
      </Pressy>
      <TomorrowBasketSheet
        ref={sheet}
        data={data}
        from="home"
        onChosen={(choice, ok) => {
          if (ok && choice !== 'custom') router.push('/cart');
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 14 },
  x: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(14,27,20,0.06)',
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  foot: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 14 },
  link: { padding: 8 },
});
