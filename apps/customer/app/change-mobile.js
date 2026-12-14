import React, { useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { goBack } from '../src/lib/goBack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, Phone } from 'lucide-react-native';
import { Ambient, Body, Button, Display, Glass, Input, Pressy, Small } from '../src/ui';
import { useRequestMobileChangeMutation, useVerifyMobileChangeMutation } from '../src/api/api';
import { selectLanguage, showToast } from '../src/features/ui/uiSlice';
import { t, tMsg } from '../src/lib/i18n';
import { customerUpdated } from '../src/features/auth/authSlice';
import { checkMobile, nextOtp } from '../src/lib/validators';
import { useSlowHint, WAKING_MESSAGE } from '../src/hooks/useSlowHint';
import { colors, fonts, radius } from '../src/theme';

/**
 * Change the mobile number without losing the account.
 *
 * The old flow simply signed you out and sent you back through sign-in, so you returned as a new
 * customer and were asked for your community and address again — your orders, addresses and wallet
 * left behind on the previous number. Here the account stays put: the server verifies a code sent to
 * the NEW number and moves the same customer onto it, session intact.
 */
export default function ChangeMobile() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const current = useSelector((/** @type {any} */ s) => s.auth.customer?.mobile);
  const lang = useSelector(selectLanguage);

  const [step, setStep] = useState('NUMBER'); // NUMBER → CODE
  const [next, setNext] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const codeRef = useRef(null);

  const [requestChange, { isLoading: sending }] = useRequestMobileChangeMutation();
  const [verifyChange, { isLoading: verifying }] = useVerifyMobileChangeMutation();
  const slow = useSlowHint(sending || verifying);

  const valid = !checkMobile(next) && next !== current;

  const send = async () => {
    const err = checkMobile(next);
    if (err) return setError(tMsg(err, lang));
    if (next === current) return setError(t('authAlreadyYourNumber', lang));
    setError(null);
    try {
      await requestChange({ mobile: next }).unwrap();
      setStep('CODE');
      setTimeout(() => codeRef.current?.focus(), 120);
    } catch (e) {
      setError(e?.message || t('authSendCodeFailedRetry', lang));
    }
  };

  const verify = async (value) => {
    const otp = String(value ?? code).trim();
    if (otp.length !== 6) return;
    setError(null);
    try {
      const res = await verifyChange({ mobile: next, otp }).unwrap();
      // Keep the signed-in customer in step so the profile shows the new number straight away.
      if (res?.customer?.mobile) dispatch(customerUpdated({ mobile: res.customer.mobile }));
      dispatch(
        showToast({
          title: t('authNumberUpdated', lang),
          message: t('authNumberUpdatedBody', lang),
          tone: 'success',
        }),
      );
      goBack(router, '/profile');
    } catch (e) {
      setCode('');
      setError(e?.message || t('authCodeWrongDot', lang));
    }
  };

  return (
    <View style={styles.root}>
      <Ambient intensity={0.7} />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={{
            paddingTop: insets.top + 8,
            paddingHorizontal: 20,
            paddingBottom: 40,
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Pressy
            onPress={() => goBack(router, '/profile')}
            haptics="select"
            accessibilityLabel={t('back', lang)}
            style={{ alignSelf: 'flex-start' }}
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>

          <Animated.View entering={FadeInDown.duration(380)} style={{ marginTop: 22 }}>
            <Small muted>
              {step === 'NUMBER' ? t('authStep1of2', lang) : t('authStep2of2', lang)}
            </Small>
            <Display style={{ marginTop: 6 }}>
              {step === 'NUMBER' ? t('authNewMobileTitle', lang) : t('deleteCodeLabel', lang)}
            </Display>
            <Body muted style={{ marginTop: 8 }}>
              {step === 'NUMBER'
                ? t('authNewMobileBody', lang)
                : t('authCodeSentTo', lang, { number: next })}
            </Body>
          </Animated.View>

          {step === 'NUMBER' ? (
            <Animated.View entering={FadeInDown.delay(80).duration(380)} style={{ marginTop: 28 }}>
              <Input
                label={t('mobileNumber', lang)}
                value={next}
                onChangeText={(text) => {
                  setNext(text.replace(/\D/g, '').slice(0, 10));
                  if (error) setError(null);
                }}
                placeholder="9876543210"
                keyboardType="number-pad"
                maxLength={10}
                error={error}
                leading={<Phone size={18} color={colors.ink3} />}
                autoFocus
              />
              <Button
                title={t('authSendCode', lang)}
                onPress={send}
                loading={sending}
                disabled={!valid}
                style={{ marginTop: 20 }}
              />
              <Small muted center style={{ marginTop: 10 }}>
                {t('authCurrently', lang, { number: current ?? '' })}
              </Small>
            </Animated.View>
          ) : (
            <Animated.View entering={FadeInDown.delay(80).duration(380)} style={{ marginTop: 28 }}>
              <TextInput
                ref={codeRef}
                value={code}
                // No maxLength: nextOtp limits it, so a pasted message still gives its code.
                onChangeText={(text) => {
                  const v = nextOtp(code, text);
                  setCode(v);
                  if (error) setError(null);
                  if (v.length === 6 && v !== code) verify(v);
                }}
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete="sms-otp"
                maxFontSizeMultiplier={1.4}
                style={styles.codeInput}
                placeholder="······"
                placeholderTextColor={colors.ink3}
                accessibilityLabel={t('authVerificationCode', lang)}
              />
              {error ? (
                <Small style={{ color: colors.tomato, marginTop: 10 }} center>
                  {error}
                </Small>
              ) : null}
              <Button
                title={t('authConfirm', lang)}
                onPress={() => verify()}
                loading={verifying}
                disabled={code.length !== 6}
                style={{ marginTop: 20 }}
              />
              <Pressy
                onPress={() => {
                  setStep('NUMBER');
                  setCode('');
                  setError(null);
                }}
                haptics="select"
                style={{ paddingVertical: 14 }}
              >
                <Small center color={colors.leafDeep}>
                  {t('authDifferentNumber', lang)}
                </Small>
              </Pressy>
            </Animated.View>
          )}

          {slow ? (
            <Small muted center style={{ marginTop: 12 }}>
              {tMsg(WAKING_MESSAGE, lang)}
            </Small>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  codeInput: {
    fontFamily: fonts.display,
    fontSize: 32,
    letterSpacing: 10,
    textAlign: 'center',
    color: colors.ink,
    backgroundColor: colors.white,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingVertical: 16,
  },
});
