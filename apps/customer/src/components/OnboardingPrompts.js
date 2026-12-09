import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSegments } from 'expo-router';
import { useDispatch, useSelector } from 'react-redux';
import { ArrowLeft, Bell, Check, X } from 'lucide-react-native';
import {
  useAnswerCurrentSourceMutation,
  useConsentStatusQuery,
  useGetContactPrefsQuery,
  useGetCurrentSourceQuery,
  useRegisterDeviceMutation,
  useSaveContactPrefsMutation,
} from '../api/api';
import { selectAuth } from '../features/auth/authSlice';
import { selectEffectiveRole } from '../features/role/roleSlice';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { kv } from '../lib/kv';
import { notificationPermission, registerForPush } from '../lib/notifications';
import { contactAskedKey, nextStep, permissionSync, sourceLabel } from '../lib/onboarding';
import { setOnboardingBusy } from '../lib/onboardingGate';
import { colors, radius } from '../theme';
import { Body, Button, Pressy, Small, Text, Title } from '../ui';

/** The "Somewhere else" answer's key; the admin can reword its label, never its key. */
const OTHER = 'OTHER';
/** As much as the server keeps (lib/current-source.js OTHER_TEXT_MAX). */
const OTHER_MAX = 120;

const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';

/**
 * The sign-up questions, once the customer has joined their community and reached the shop
 * (Build List rows 2 and 25, 9 Dec 2026):
 *
 *   1. "Where do you buy vegetables today?" — a small one-tap pop-up with an X.
 *   2. "Stay in the loop" — one line on why we notify, "Allow notifications" (then the phone's
 *      own prompt) or "Not now", and an UNticked "Send my order updates on WhatsApp" box with a
 *      short privacy line and the privacy policy link.
 *
 * Each is asked once. The answers live on the server; Profile changes them later. While either is
 * up (or still loading), other first-visit sheets wait (lib/onboardingGate).
 *
 * Also keeps the server in step when the customer switches notifications on or off in the phone's
 * own settings, so the admin's counts say what is true.
 */
export function OnboardingPrompts() {
  const auth = useSelector(selectAuth);
  const role = useSelector(selectEffectiveRole);
  const lang = useSelector(selectLanguage);
  const segments = /** @type {any} */ (useSegments());
  const dispatch = useDispatch();
  const customerId = auth.customer?.id || null;
  const eligible =
    auth.status === 'signedIn' &&
    !!role.resolved &&
    !role.role &&
    !!auth.customer?.hasAddress &&
    segments[0] === '(tabs)';

  const consent = useConsentStatusQuery(undefined, { skip: !eligible });
  const source = useGetCurrentSourceQuery(undefined, { skip: !eligible });
  const prefs = useGetContactPrefsQuery(undefined, { skip: !eligible });
  const [answerSource] = useAnswerCurrentSourceMutation();
  const [savePrefs, { isLoading: saving }] = useSaveContactPrefsMutation();
  const [registerDevice] = useRegisterDeviceMutation();

  const [sourceDone, setSourceDone] = useState(false);
  // "Somewhere else" opens a box to say where (optional); Done sends it with the answer.
  const [otherOpen, setOtherOpen] = useState(false);
  const [otherText, setOtherText] = useState('');
  const [contactDone, setContactDone] = useState(false);
  const [perm, setPerm] = useState(
    /** @type {{ status: string, canAskAgain: boolean } | null} */ (null),
  );
  const [wa, setWa] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    if (!eligible) return;
    let alive = true;
    notificationPermission().then((p) => alive && setPerm(p));
    return () => {
      alive = false;
    };
  }, [eligible]);

  const step = nextStep({
    eligible,
    consentRequired: !!consent.data?.required,
    source: source.data,
    sourceDone,
    prefs: prefs.data?.prefs,
    contactDone,
    askedOnPhone: !!kv.getString(contactAskedKey(customerId)),
  });
  const loading = eligible && (source.isLoading || prefs.isLoading || consent.isLoading);

  useEffect(() => {
    setOnboardingBusy(!!step || loading);
  }, [step, loading]);
  useEffect(() => () => setOnboardingBusy(false), []);

  // The phone's setting changed since the server last heard: tell it, once per launch.
  const synced = useRef(false);
  useEffect(() => {
    if (synced.current || !eligible || !perm || !prefs.data?.prefs) return;
    const to = permissionSync(prefs.data.prefs.notifications, perm.status);
    if (!to) return;
    synced.current = true;
    savePrefs({ notifications: to, platform, via: 'sync' })
      .unwrap()
      .catch(() => {});
  }, [eligible, perm, prefs.data, savePrefs]);

  // ── 1. Where do you buy vegetables today? ──
  const pickSource = async (key, typed = null) => {
    setSourceDone(true);
    try {
      const words = key === OTHER && typed ? typed.trim().slice(0, OTHER_MAX) : '';
      await answerSource(words ? { answer: key, otherText: words } : key).unwrap();
      if (key) dispatch(showToast({ title: t('csThanks', lang), tone: 'success' }));
    } catch {
      // Not saved: the server will ask again next time. Nothing to tell the customer.
    }
  };

  // ── 2. Notifications and WhatsApp ──
  const granted = perm?.status === 'granted';
  const finishContact = async (notifications) => {
    kv.setString(contactAskedKey(customerId), '1');
    try {
      await savePrefs({ whatsappOptIn: wa, notifications, platform, via: 'signup' }).unwrap();
    } catch (e) {
      dispatch(
        showToast({
          title: /** @type {any} */ (e)?.message || t('couldNotSave', lang),
          tone: 'error',
        }),
      );
    }
    setContactDone(true);
  };
  const allow = async () => {
    if (asking) return;
    setAsking(true);
    try {
      if (!granted && perm && !perm.canAskAgain) {
        // The phone will not show its dialog again; its settings are the only way.
        Linking.openSettings().catch(() => {});
        await finishContact('denied');
        return;
      }
      const token = await registerForPush({ ask: !granted });
      if (token) registerDevice({ expoPushToken: token });
      const now = await notificationPermission();
      setPerm(now);
      await finishContact(now.status === 'granted' ? 'granted' : 'denied');
    } finally {
      setAsking(false);
    }
  };
  const notNow = () => finishContact(granted ? 'granted' : 'not_now');

  if (step === 'source' && source.data) {
    return (
      <Modal transparent animationType="fade" onRequestClose={() => pickSource(null)}>
        {/* The typing box sits low on the screen: lift the card above the keyboard. */}
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.scrim}
        >
          <View style={styles.card} accessibilityViewIsModal>
            <View style={styles.head}>
              <Title style={{ flex: 1 }}>{t('csTitle', lang)}</Title>
              <Pressy
                onPress={() => pickSource(null)}
                haptics="select"
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel={t('closeQuestion', lang)}
                style={styles.close}
              >
                <X size={20} color={colors.ink} />
              </Pressy>
            </View>
            <Small muted style={{ marginBottom: 14 }}>
              {t('csSub', lang)}
            </Small>
            {otherOpen ? (
              <View style={{ gap: 12 }}>
                <TextInput
                  value={otherText}
                  onChangeText={setOtherText}
                  placeholder={t('csOtherPlaceholder', lang)}
                  placeholderTextColor={colors.ink3}
                  maxLength={OTHER_MAX}
                  autoFocus
                  returnKeyType="done"
                  submitBehavior="blurAndSubmit"
                  onSubmitEditing={() => pickSource(OTHER, otherText)}
                  accessibilityLabel={t('csOtherPlaceholder', lang)}
                  style={styles.input}
                />
                <Button title={t('csDone', lang)} onPress={() => pickSource(OTHER, otherText)} />
                <Pressy
                  onPress={() => setOtherOpen(false)}
                  haptics="select"
                  accessibilityRole="button"
                  style={styles.backRow}
                >
                  <ArrowLeft size={16} color={colors.leafDeep} />
                  <Small style={{ color: colors.leafDeep }}>{t('csOtherBack', lang)}</Small>
                </Pressy>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                {(source.data.options || []).map((o) => (
                  <Pressy
                    key={o.key}
                    onPress={() => (o.key === OTHER ? setOtherOpen(true) : pickSource(o.key))}
                    haptics="select"
                    accessibilityRole="button"
                    style={styles.option}
                  >
                    <Text variant="bodyMedium">{sourceLabel(o, lang)}</Text>
                  </Pressy>
                ))}
              </View>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    );
  }

  if (step === 'contact') {
    return (
      <Modal transparent animationType="fade" onRequestClose={notNow}>
        <View style={styles.scrim}>
          <View style={styles.card} accessibilityViewIsModal>
            <ScrollView bounces={false} contentContainerStyle={{ gap: 0 }}>
              <View style={styles.head}>
                <View style={styles.bell}>
                  <Bell size={20} color={colors.leafDeep} />
                </View>
                <Title style={{ flex: 1 }}>{t('ntTitle', lang)}</Title>
                <Pressy
                  onPress={notNow}
                  haptics="select"
                  hitSlop={12}
                  accessibilityRole="button"
                  accessibilityLabel={t('closeQuestion', lang)}
                  style={styles.close}
                >
                  <X size={20} color={colors.ink} />
                </Pressy>
              </View>
              <Body style={{ marginBottom: 16 }}>{t('ntReason', lang)}</Body>

              <Pressy
                onPress={() => setWa((v) => !v)}
                haptics="select"
                accessibilityRole="checkbox"
                accessibilityState={{ checked: wa }}
                accessibilityLabel={t('waTick', lang)}
              >
                <View style={styles.tick}>
                  <View style={[styles.box, wa && styles.boxOn]}>
                    {wa ? <Check size={15} color={colors.inkOnDark} strokeWidth={3} /> : null}
                  </View>
                  <Text variant="bodyMedium" style={{ flex: 1 }}>
                    {t('waTick', lang)}
                  </Text>
                </View>
              </Pressy>
              <Small muted style={{ marginTop: 6, marginLeft: 34 }}>
                {t('waPrivacy', lang)}
              </Small>
              <Pressy
                onPress={() =>
                  Linking.openURL(`https://fooducia.health/privacy?lang=${lang}`).catch(() => {})
                }
                haptics="select"
                accessibilityRole="link"
                style={{ marginLeft: 34, marginTop: 4, alignSelf: 'flex-start' }}
              >
                <Small style={styles.link}>{t('privacyPolicy', lang)}</Small>
              </Pressy>

              <Button
                title={
                  granted
                    ? t('ntContinue', lang)
                    : perm && !perm.canAskAgain
                      ? t('ntOpenSettings', lang)
                      : t('ntAllow', lang)
                }
                onPress={allow}
                loading={asking || saving}
                style={{ marginTop: 20 }}
              />
              {granted ? null : (
                <Pressy
                  onPress={notNow}
                  haptics="select"
                  accessibilityRole="button"
                  style={{ marginTop: 14, alignSelf: 'center', padding: 6 }}
                >
                  <Small muted>{t('ntNotNow', lang)}</Small>
                </Pressy>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    );
  }

  return null;
}

const styles = StyleSheet.create({
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(14,27,20,0.45)',
    justifyContent: 'flex-end',
    padding: 16,
    paddingBottom: 32,
  },
  card: {
    backgroundColor: colors.canvas,
    borderRadius: radius.xl,
    padding: 20,
    maxHeight: '86%',
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(14,27,20,0.06)',
  },
  bell: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(30,122,76,0.1)',
  },
  option: {
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.9)',
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.hairline,
  },
  input: {
    minHeight: 52,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    backgroundColor: '#fff',
    borderWidth: 1.5,
    borderColor: colors.leaf,
    fontSize: 16,
    color: colors.ink,
  },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', padding: 6 },
  tick: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  box: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: colors.leafDeep,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.leafDeep },
  link: { color: colors.leafDeep, textDecorationLine: 'underline' },
});
