import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, {
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { ArrowLeft } from 'lucide-react-native';
import { Body, Button, Display, Glass, Pressy, Screen, Small, Text } from '../../src/ui';
import { colors, fonts, radius } from '../../src/theme';
import { useRequestOtpMutation, useVerifyOtpMutation } from '../../src/api/api';
import { useKeyboardHeight } from '../../src/hooks/useKeyboardHeight';
import { keyboardLift } from '../../src/lib/keyboardLift';
import { signupConsent } from '../../src/lib/consent';
import { selectAuth, signedIn } from '../../src/features/auth/authSlice';
import { saveRefreshToken } from '../../src/features/auth/secure';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { haptic } from '../../src/lib/haptics';
import { nextOtp } from '../../src/lib/validators';

const LEN = 6;
// How long after the phone moves the hidden cursor we put it back after the last digit.
const CARET_FIX_MS = 80;

export default function OtpScreen() {
  const router = useRouter();
  const dispatch = useDispatch();
  const { pendingMobile } = useSelector(selectAuth);
  const lang = useSelector(selectLanguage);
  // Signing in clears pendingMobile a beat before this screen leaves, and for that beat the line
  // below read "Sent to +91 ." Remember the number we were opened with and keep showing that.
  const [shownMobile] = useState(pendingMobile);
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [seconds, setSeconds] = useState(30);
  const [verify, { isLoading }] = useVerifyOtpMutation();
  const [resend, { isLoading: resending }] = useRequestOtpMutation();
  const input = useRef(null);
  const submitting = useRef(false);
  const shake = useSharedValue(0);
  const shakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shake.value }] }));
  const blink = useSharedValue(1);
  useEffect(() => {
    blink.value = withRepeat(
      withSequence(withTiming(0, { duration: 500 }), withTiming(1, { duration: 500 })),
      -1,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const blinkStyle = useAnimatedStyle(() => ({ opacity: blink.value }));

  useEffect(() => {
    if (seconds <= 0) return undefined;
    const timer = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);

  useEffect(() => {
    if (code.length === LEN && !isLoading) submit(code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const submit = async (otp) => {
    if (!pendingMobile) {
      router.replace('/(auth)/phone');
      return;
    }
    if (submitting.current) return;
    submitting.current = true;
    try {
      // The two boxes ticked on the previous screen travel with the code (DPDP §6, §9).
      const consent = signupConsent();
      const res = await verify({
        mobile: pendingMobile,
        otp,
        ...(consent ? { consent } : {}),
      }).unwrap();
      await saveRefreshToken(res.refreshToken);
      // Put the keyboard away before this screen goes. On Android a keyboard whose field has been
      // taken off screen can stay up, and the first thing a new customer saw of the shop was the
      // bottom half of it under a keyboard with nothing to type into.
      Keyboard.dismiss();
      haptic.success();
      dispatch(signedIn({ accessToken: res.accessToken, customer: res.customer }));
      // Signing in during the 60-day grace period keeps the account — say so, plainly.
      if (res.deletionCancelled)
        dispatch(
          showToast({
            title: t('authWelcomeBackTitle', lang),
            message: t('authWelcomeBackBody', lang),
            tone: 'success',
          }),
        );
      // AuthGate routes to address capture or home
    } catch (e) {
      haptic.error();
      setError(e?.message || t('authCodeWrong', lang));
      shake.value = withSequence(
        withTiming(-10, { duration: 50 }),
        withTiming(10, { duration: 50 }),
        withTiming(-6, { duration: 50 }),
        withTiming(0, { duration: 50 }),
      );
      setCode('');
      setTimeout(() => input.current?.focus(), 50);
    } finally {
      submitting.current = false;
    }
  };

  const doResend = async () => {
    try {
      const res = await resend({ mobile: pendingMobile }).unwrap();
      setSeconds(30);
      setError(null);
      if (res?.devOtp)
        dispatch(
          showToast({
            title: t('authDevCode', lang, { code: res.devOtp }),
            message: t('authDevCodeNote', lang),
            tone: 'neutral',
            duration: 5000,
          }),
        );
      else dispatch(showToast({ title: t('authCodeSentAgain', lang), tone: 'success' }));
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('authResendFailed', lang), tone: 'error' }));
    }
  };

  const digits = Array.from({ length: LEN }, (_, i) => code[i] || '');
  // The hidden field's cursor belongs after the last digit. A tap on the boxes moved it (before the
  // digits when the left half was tapped), so the next digit went in FIRST ("12", tap, "9" → "912")
  // and Delete did nothing (15 Dec 2026). Put it back — a beat later, because iOS finishes its own
  // tap handling after telling us and would undo an immediate correction (a controlled `selection`
  // did not hold). nextOtp also puts a digit typed in that beat on the end.
  const codeLength = useRef(0);
  useEffect(() => {
    codeLength.current = code.length;
  }, [code]);
  const caretFix = useRef(/** @type {any} */ (null));
  useEffect(() => () => clearTimeout(caretFix.current), []);
  const keepCaretAtEnd = (e) => {
    const { start, end } = e.nativeEvent.selection;
    clearTimeout(caretFix.current);
    caretFix.current = setTimeout(() => {
      const n = codeLength.current;
      if (start !== n || end !== n) input.current?.setSelection?.(n, n);
    }, CARET_FIX_MS);
  };

  // Lift the content above the keypad ourselves. React Native's KeyboardAvoidingView measured
  // this screen while the keypad was already opening (autoFocus) and on iPhones left the bottom
  // line under it, and on Android nothing lifted at all (see keyboardLift). A tap on any empty space puts the number pad away (it has no key for that).
  const kb = useKeyboardHeight();
  const insets = useSafeAreaInsets();
  const lift = keyboardLift({ kb, insetBottom: insets.bottom, os: Platform.OS });

  return (
    <Screen edges={['top', 'bottom']}>
      <Pressable
        onPress={Keyboard.dismiss}
        accessible={false}
        style={{ flex: 1, paddingBottom: lift }}
      >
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
          <Small muted>{t('authStep2of2', lang)}</Small>
          <Display style={{ marginTop: 6 }}>{t('deleteCodeLabel', lang)}</Display>
          <Body muted style={{ marginTop: 8 }}>
            {t('authSentTo', lang, {
              number: (pendingMobile || shownMobile)?.replace(/(\d{5})(\d{5})/, '$1 $2') ?? '',
            })}{' '}
            <Text variant="bodyMedium" color={colors.leafDeep} onPress={() => router.back()}>
              {t('change', lang)}
            </Text>
          </Body>
        </Animated.View>

        <Pressy
          onPress={() => input.current?.focus()}
          haptics="none"
          scale={1}
          style={{ marginTop: 28 }}
          accessibilityLabel={t('authOneTimeCode', lang)}
        >
          <View style={styles.boxRow}>
            <Animated.View style={[styles.boxes, shakeStyle]}>
              {digits.map((d, i) => {
                const active = i === code.length;
                return (
                  // Solid white, not glass: see-through boxes took on the colour of whatever
                  // blob sat behind each one, so the row looked uneven on an iPhone.
                  <View
                    key={i}
                    style={[styles.box, active && styles.boxActive, error && styles.boxError]}
                  >
                    {d ? <Text style={styles.digit}>{d}</Text> : null}
                    {active && !d ? <Animated.View style={[styles.caret, blinkStyle]} /> : null}
                  </View>
                );
              })}
            </Animated.View>
            {/* Invisible input laid OVER the boxes: transparent text + hidden native caret so
                Android never shows its blinking cursor (caretHidden alone is unreliable there).
                Covering the whole row also makes every box tappable.
                No maxLength: nextOtp does the limiting, so a pasted message still yields its code
                (a native limit cut "Your Fooducia code is 123456" to "Your F"). */}
            <TextInput
              ref={input}
              value={code}
              onChangeText={(text) => {
                setError(null);
                setCode((prev) => nextOtp(prev, text, LEN));
              }}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="sms-otp"
              autoFocus
              onSelectionChange={keepCaretAtEnd}
              caretHidden
              selectionColor="transparent"
              cursorColor="transparent"
              underlineColorAndroid="transparent"
              style={styles.overlayInput}
            />
          </View>
        </Pressy>
        {error ? (
          <Small color={colors.tomato} style={{ marginTop: 10 }}>
            {error}
          </Small>
        ) : null}

        <View style={{ flex: 1 }} />
        <Animated.View entering={FadeInDown.delay(160).duration(420).springify().damping(18)}>
          <Button
            title={t('authVerify', lang)}
            onPress={() => submit(code)}
            loading={isLoading}
            disabled={code.length !== LEN}
          />
          <View style={styles.resendRow}>
            {seconds > 0 ? (
              <Small muted>{t('authResendIn', lang, { seconds })}</Small>
            ) : (
              <Pressy onPress={doResend} haptics="select" disabled={resending}>
                <Text variant="smallMedium" color={colors.leafDeep}>
                  {resending ? t('authSending', lang) : t('authResendCode', lang)}
                </Text>
              </Pressy>
            )}
          </View>
        </Animated.View>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  back: { alignSelf: 'flex-start', marginTop: 8 },
  backInner: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  boxRow: { position: 'relative' },
  boxes: { flexDirection: 'row', gap: 8 },
  box: {
    flex: 1,
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    backgroundColor: '#fff',
    borderWidth: 1.5,
    borderColor: colors.hairline,
    shadowColor: '#0B1510',
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  boxActive: { borderColor: colors.leaf },
  boxError: { borderColor: colors.tomato },
  digit: { fontFamily: fonts.mono, fontSize: 24, color: colors.ink },
  // Absolutely centered so it lines up exactly regardless of sibling text — the box's own
  // alignItems/justifyContent only centers a single child reliably, not a conditional pair.
  caret: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginTop: -12,
    marginLeft: -1,
    width: 2,
    height: 24,
    backgroundColor: colors.leaf,
    borderRadius: 1,
  },
  // Fills the boxes exactly; text is transparent (digits render in the boxes behind) and the caret
  // is hidden, so there is no stray blinking line on Android.
  // The cursor is kept after the last digit (keepCaretAtEnd); left-aligned text puts most taps
  // there in the first place.
  overlayInput: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    padding: 0,
    color: 'transparent',
    textAlign: 'left',
    fontSize: 1,
  },
  resendRow: { alignItems: 'center', marginTop: 14 },
});
