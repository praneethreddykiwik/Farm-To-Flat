import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { goBack } from '../src/lib/goBack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { useDispatch, useSelector } from 'react-redux';
import { ClipboardPaste, Lock, Ticket, X } from 'lucide-react-native';
import { Ambient, Button, Display, Glass, Input, Label, Pressy, Small, Text } from '../src/ui';
import { useApplyCouponMutation, useGetCartQuery, useGetCouponsQuery } from '../src/api/api';
import { selectLanguage, showToast } from '../src/features/ui/uiSlice';
import { haptic } from '../src/lib/haptics';
import { t } from '../src/lib/i18n';
import { couponState } from '../src/lib/coupon';
import { colors, fonts, radius } from '../src/theme';

/**
 * Coupon entry + the list of available offers, with the terms spelled out ("Spend ₹500 to unlock").
 * A route rather than a nested bottom sheet: the basket is a native iOS form sheet, and a sheet
 * presented from inside that controller never appears.
 */
export default function Coupon() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const lang = useSelector(selectLanguage);
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [apply, { isLoading }] = useApplyCouponMutation();

  const cart = useGetCartQuery();
  const subtotal = Number(cart.data?.cart?.subtotalPaise || 0);
  const { data: couponData } = useGetCouponsQuery(subtotal);
  const coupons = couponData?.coupons || [];

  // The paste button used to sit in the field permanently, so opening the screen showed a control
  // on the right that did nothing for anyone whose clipboard was empty — it read as stray content
  // appearing by itself. Only offer it when there is genuinely something to paste, and drop it once
  // the customer has started typing their own code.
  const [canPaste, setCanPaste] = useState(false);
  useEffect(() => {
    let alive = true;
    Clipboard.hasStringAsync()
      .then((has) => alive && setCanPaste(!!has))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const paste = async () => {
    const s = (await Clipboard.getStringAsync())?.trim();
    if (s) setCode(s.toUpperCase());
  };

  const applyCode = async (raw) => {
    const c = String(raw).trim().toUpperCase();
    if (!c) return;
    // Tapping an offer row left the code field empty, so the big "Apply coupon" button below it
    // stayed greyed out and looked broken. Mirror the choice into the field.
    setCode(c);
    try {
      const res = await apply(c).unwrap();
      // Accepted onto the basket is not the same as taking effect: the server can put a code on
      // and, in the same answer, say why it takes nothing off (a free gift that has sold out). That
      // answer used to get the "Coupon applied" toast like any other.
      const now = couponState(res?.cart);
      if (res?.cart && !now.applied && now.error != null) {
        haptic.error();
        const message = now.error || t('couponFailed', lang);
        setError(message);
        dispatch(showToast({ title: t('couponNotApplied', lang), message, tone: 'error' }));
        return;
      }
      haptic.success();
      dispatch(
        showToast({
          title: t('couponApplied', lang),
          message: res?.cart?.coupon?.label,
          tone: 'success',
        }),
      );
      goBack(router);
    } catch (e) {
      haptic.error();
      const message = e?.message || t('couponFailed', lang);
      setError(message);
      // The offer rows sit well below the code field, so setError alone put the reason somewhere
      // the tester could not see — the Apply pill looked dead. Say it where the tap happened.
      dispatch(showToast({ title: t('couponNotApplied', lang), message, tone: 'error' }));
    }
  };

  return (
    <View style={styles.root}>
      <Ambient intensity={0.7} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
          <View style={{ flex: 1 }}>
            <Display>{t('haveACoupon', lang)}</Display>
            <Small muted style={{ marginTop: 4 }}>
              {t('couponIntro', lang)}
            </Small>
          </View>
          <Pressy
            onPress={() => goBack(router)}
            haptics="select"
            accessibilityLabel={t('close', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.close}>
              <X size={20} color={colors.ink} />
            </Glass>
          </Pressy>
        </View>

        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: insets.bottom + 40 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          <Input
            label={t('couponCodeLabel', lang)}
            value={code}
            onChangeText={(t) => {
              setCode(
                t
                  .toUpperCase()
                  .replace(/[^A-Z0-9-]/g, '')
                  .slice(0, 24),
              );
              setError(null);
            }}
            placeholder="FARM-XXXXXXXX"
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={24}
            mono
            error={error}
            leading={<Ticket size={18} color={colors.ink3} />}
            trailing={
              canPaste && !code ? (
                <Pressy onPress={paste} haptics="select" accessibilityLabel={t('pasteCode', lang)}>
                  <ClipboardPaste size={18} color={colors.leaf} />
                </Pressy>
              ) : null
            }
            onSubmitEditing={() => applyCode(code)}
            returnKeyType="done"
          />
          {/* A big primary button that is simply dead reads as broken — it was reported as "the
              coupon button is not working". It is disabled because there is nothing to apply yet,
              so let it say so rather than leaving the shopper to infer it. */}
          <Button
            title={code.trim() ? t('applyCoupon', lang) : t('enterOrPickCoupon', lang)}
            onPress={() => applyCode(code)}
            loading={isLoading}
            disabled={!code.trim()}
            style={{ marginTop: 16 }}
          />

          {coupons.length > 0 ? (
            <>
              <Label style={{ marginTop: 28, marginBottom: 4 }}>{t('availableOffers', lang)}</Label>
              {coupons.map((c) => (
                <CouponCard key={c.code} coupon={c} onApply={() => applyCode(c.code)} />
              ))}
              <Small muted center style={{ marginTop: 12 }}>
                {t('oneCouponPerOrder', lang)}
              </Small>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

function CouponCard({ coupon, onApply }) {
  const lang = useSelector(selectLanguage);
  const used = !!coupon.alreadyUsed;
  const locked = used || !coupon.meetsMinimum;
  return (
    <Pressable
      onPress={locked ? undefined : onApply}
      disabled={locked}
      style={[styles.card, locked && styles.cardLocked]}
      accessibilityRole="button"
      accessibilityState={{ disabled: locked }}
    >
      <View style={styles.stub}>
        <Ticket size={20} color={locked ? colors.ink3 : colors.leafDeep} />
      </View>
      <View style={{ flex: 1 }}>
        <View style={styles.cardTop}>
          <Text style={styles.discount}>{coupon.discountText}</Text>
          <Text style={styles.codeText}>{coupon.code}</Text>
        </View>
        {coupon.label ? (
          <Small muted style={{ marginTop: 1 }}>
            {coupon.label}
          </Small>
        ) : null}
        <View style={styles.termRow}>
          {locked ? <Lock size={12} color={colors.amber} /> : null}
          <Small style={{ color: locked ? colors.amber : colors.leaf }}>
            {/* An offer the basket already clears said "Spend ₹500 to unlock" next to a live Apply
                button — the terms of a lock that is already open. Say it's ready instead. */}
            {used ? t('alreadyUsed', lang) : locked ? coupon.unlockText : t('readyToApply', lang)}
          </Small>
        </View>
      </View>
      {!locked ? (
        <View style={styles.applyPill}>
          <Text style={styles.applyText}>{t('apply', lang)}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingHorizontal: 20,
    paddingBottom: 16,
  },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    marginTop: 10,
  },
  cardLocked: { backgroundColor: 'rgba(14,27,20,0.03)' },
  stub: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.leafSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  discount: { fontFamily: fonts.display, fontSize: 17, color: colors.ink, letterSpacing: -0.3 },
  codeText: { fontFamily: fonts.mono, fontSize: 11.5, color: colors.ink3 },
  termRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 5 },
  applyPill: {
    backgroundColor: colors.leaf,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  applyText: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.white },
});
