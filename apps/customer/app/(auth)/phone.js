import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, Phone } from 'lucide-react-native';
import { Body, Button, Display, Glass, Input, Pressy, Screen, Small, Text } from '../../src/ui';
import { colors, fonts, radius } from '../../src/theme';
import { useRequestOtpMutation } from '../../src/api/api';
import { useKeyboardHeight } from '../../src/hooks/useKeyboardHeight';
import { keyboardLift } from '../../src/lib/keyboardLift';
import { useSlowHint, WAKING_MESSAGE } from '../../src/hooks/useSlowHint';
import { setPendingMobile } from '../../src/features/auth/authSlice';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t, tMsg } from '../../src/lib/i18n';
import { NOTICE_VERSION, setSignupConsent } from '../../src/lib/consent';
import { ConsentTicks } from '../../src/components/ConsentTicks';
import { LanguagePicker } from '../../src/components/LanguagePicker';
import { haptic } from '../../src/lib/haptics';
import { checkMobile, cleanMobile, isMobileValid } from '../../src/lib/validators';

export default function PhoneScreen() {
  const router = useRouter();
  const dispatch = useDispatch();
  const [mobile, setMobile] = useState('');
  const [error, setError] = useState(null);
  // DPDP §6 and §9: consent is a clear action (two unticked boxes), not "by continuing you agree".
  const [agreed, setAgreed] = useState(false);
  const [adult, setAdult] = useState(false);
  const lang = useSelector(selectLanguage);
  const [requestOtp, { isLoading }] = useRequestOtpMutation();
  // A tester's very first tap is the one most likely to land on a sleeping server.
  const slow = useSlowHint(isLoading);
  const input = useRef(null);
  const valid = isMobileValid(mobile);

  const submit = async () => {
    const problem = checkMobile(mobile);
    if (problem) {
      setError(tMsg(problem, lang));
      haptic.warning();
      return;
    }
    if (!agreed || !adult) {
      haptic.warning();
      dispatch(showToast({ title: t('consentNeeded', lang), tone: 'neutral' }));
      return;
    }
    setSignupConsent({ version: NOTICE_VERSION, adult: true });
    try {
      const res = await requestOtp({ mobile }).unwrap();
      dispatch(setPendingMobile(mobile));
      if (res?.devOtp)
        dispatch(
          showToast({
            title: t('authDevCode', lang, { code: res.devOtp }),
            message: t('authDevCodeNote', lang),
            tone: 'neutral',
            duration: 5000,
          }),
        );
      router.push('/(auth)/otp');
    } catch (e) {
      haptic.error();
      setError(e?.message || t('authSendCodeFailed', lang));
    }
  };

  // Lift the content above the keypad ourselves. React Native's KeyboardAvoidingView measured
  // this screen while the keypad was already opening (autoFocus) and on iPhones left the bottom
  // line under it, and on Android nothing lifted at all (see keyboardLift). A tap on any empty space puts the number pad away (it has no key for that).
  const kb = useKeyboardHeight();
  const insets = useSafeAreaInsets();
  const lift = keyboardLift({ kb, insetBottom: insets.bottom, os: Platform.OS });
  const scroller = useRef(/** @type {ScrollView | null} */ (null));
  useEffect(() => {
    if (kb > 0) setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 60);
  }, [kb]);

  return (
    <Screen edges={['top', 'bottom']}>
      {/* With the keypad up this screen is taller than the room left on an iPhone, so it scrolls,
          and moves up just enough for "Send code" and the links to clear the keypad. */}
      <ScrollView
        ref={scroller}
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: lift }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        onContentSizeChange={() => kb > 0 && scroller.current?.scrollToEnd({ animated: true })}
      >
        <Pressable onPress={Keyboard.dismiss} accessible={false} style={{ flex: 1 }}>
          <Pressy
            onPress={() => router.back()}
            haptics="select"
            style={styles.back}
            accessibilityLabel={t('back', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.backInner}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>

          <Animated.View
            entering={FadeInDown.duration(420).springify().damping(18)}
            style={{ marginTop: 32 }}
          >
            <Small muted>{t('authStep1of2', lang)}</Small>
            <Display style={{ marginTop: 6 }}>{t('authPhoneTitle', lang)}</Display>
            <Body muted style={{ marginTop: 8 }}>
              {t('authPhoneBody', lang)}
            </Body>
          </Animated.View>

          <Animated.View
            entering={FadeInDown.delay(60).duration(420).springify().damping(18)}
            style={{ marginTop: 22 }}
          >
            <Small muted style={{ marginBottom: 8 }}>
              {t('language', lang)}
            </Small>
            <LanguagePicker />
          </Animated.View>

          <Animated.View
            entering={FadeInDown.delay(90).duration(420).springify().damping(18)}
            style={{ marginTop: 20 }}
          >
            <Input
              ref={input}
              label={t('mobileNumber', lang)}
              // Shown as 98480 00000, like the hint, so the typed number lines up with it.
              value={mobile.length > 5 ? `${mobile.slice(0, 5)} ${mobile.slice(5)}` : mobile}
              onChangeText={(t) => {
                setError(null);
                setMobile(cleanMobile(t));
              }}
              keyboardType="number-pad"
              textContentType="telephoneNumber"
              autoComplete="tel"
              autoFocus
              placeholder="98480 00000"
              error={error}
              mono
              leading={
                <View style={styles.prefix}>
                  <Phone size={16} color={colors.ink3} />
                  <Text variant="bodyMedium" color={colors.ink2} style={{ fontFamily: fonts.mono }}>
                    +91
                  </Text>
                </View>
              }
              onSubmitEditing={submit}
              returnKeyType="done"
            />
          </Animated.View>

          <View style={{ flex: 1 }} />
          <Animated.View entering={FadeInDown.delay(160).duration(420).springify().damping(18)}>
            <ConsentTicks
              agreed={agreed}
              onAgree={() => setAgreed((v) => !v)}
              adult={adult}
              onAdult={() => setAdult((v) => !v)}
              lang={lang}
            />
            <Button
              title={t('authSendCode', lang)}
              onPress={submit}
              loading={isLoading}
              disabled={!valid || !agreed || !adult}
              style={{ marginTop: 12 }}
            />
            {slow ? (
              <Small muted center style={{ marginTop: 12 }}>
                {tMsg(WAKING_MESSAGE, lang)}
              </Small>
            ) : null}
            <View style={styles.links}>
              <Pressy
                onPress={() =>
                  Linking.openURL(`https://fooducia.health/privacy?lang=${lang}`).catch(() => {})
                }
                haptics="select"
              >
                <Small style={styles.link}>{t('privacyPolicy', lang)}</Small>
              </Pressy>
              <Pressy
                onPress={() =>
                  Linking.openURL(`https://fooducia.health/terms?lang=${lang}`).catch(() => {})
                }
                haptics="select"
              >
                <Small style={styles.link}>{t('termsOfUse', lang)}</Small>
              </Pressy>
            </View>
          </Animated.View>
        </Pressable>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  links: { flexDirection: 'row', justifyContent: 'center', gap: 20, marginTop: 14 },
  link: { color: colors.leafDeep, textDecorationLine: 'underline' },
  back: { alignSelf: 'flex-start', marginTop: 8 },
  backInner: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  prefix: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingRight: 8,
    borderRightWidth: 1,
    borderRightColor: colors.hairline,
  },
});
