import React, { useEffect } from 'react';
import { Platform, StyleSheet, TextInput, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Mic, Search, Square, X } from 'lucide-react-native';
import { Glass, Pressy, Small } from '../ui';
import { colors, fonts, radius } from '../theme';
import { useVoiceSearch, voiceUnavailableReason } from '../lib/voice';
import { haptic } from '../lib/haptics';
import { LensButton } from './LensButton';
import { useSelector } from 'react-redux';
import { selectLanguage } from '../features/ui/uiSlice';
import { t, tMsg } from '../lib/i18n';

/** Pulsing ring behind the mic while it is listening. */
function ListeningPulse() {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withRepeat(
      withTiming(1, { duration: 1200, easing: Easing.out(Easing.quad) }),
      -1,
      false,
    );
  }, [p]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.5 * (1 - p.value),
    transform: [{ scale: 1 + p.value * 0.9 }],
  }));
  return <Animated.View pointerEvents="none" style={[styles.pulse, style]} />;
}

/**
 * Search field with a voice button. Speaking fills the field live; the final transcript is
 * submitted. The mic is hidden when the native recogniser is unavailable (Expo Go).
 *
 * @param {{ value?: string, onChangeText?: (t: string) => void, onPress?: () => void, autoFocus?: boolean, placeholder?: string, style?: any, editable?: boolean, onSubmit?: () => void, voice?: boolean, onVoice?: () => void, autoListen?: boolean, lens?: boolean, onLensResult?: (r: any) => void }} props
 */
export function SearchBar({
  value = '',
  onChangeText,
  onPress,
  autoFocus,
  placeholder,
  style,
  editable = true,
  onSubmit,
  voice = false,
  onVoice,
  autoListen = false,
  lens = false,
  onLensResult,
}) {
  const lang = useSelector(selectLanguage);
  // The default hint, in the reader's language. Shorter on Android — see the note on the field.
  const hint =
    placeholder ?? t(Platform.OS === 'android' ? 'shopSearchHintShort' : 'shopSearchHint', lang);
  const [lensError, setLensError] = React.useState('');
  const { supported, listening, error, start, stop } = useVoiceSearch({
    onResult: (said) => onChangeText?.(said),
    onFinal: (said) => {
      onChangeText?.(said);
      haptic.success();
      onSubmit?.();
    },
  });
  // `onVoice`: a field that is only a button (home) still shows the mic; tapping it opens search
  // already listening (`autoListen` there) rather than listening on a field you cannot see.
  const showMic = supported && !value?.length && ((voice && editable) || !!onVoice);
  const listenedOnce = React.useRef(false);
  React.useEffect(() => {
    if (autoListen && supported && !listenedOnce.current) {
      listenedOnce.current = true;
      start();
    }
  }, [autoListen, supported, start]);
  // The lens shares the mic's rule: only on an empty field, so it never competes with a clear
  // button or a half-typed query.
  // NOT gated on `editable`, unlike the mic. On the home screen the field is a button that opens
  // search, but the camera is still the fastest thing on it — you are standing in front of the
  // vegetable, not typing its name.
  const showLens = lens && !value?.length && !listening;

  const inner = (
    <Glass radius={radius.pill} innerStyle={styles.inner}>
      <Search size={18} color={colors.ink3} strokeWidth={2.2} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={listening ? t('shopListening', lang) : hint}
        placeholderTextColor={listening ? colors.leaf : colors.ink3}
        autoFocus={autoFocus}
        editable={editable}
        pointerEvents={editable ? 'auto' : 'none'}
        returnKeyType="search"
        onSubmitEditing={onSubmit}
        autoCorrect={false}
        autoCapitalize="none"
        // Android does not cut a long hint short: it wraps it, and the field — one line tall —
        // showed the top of a second line under the first, sliced through. One line, always, and
        // on Android a hint short enough to fit beside the two buttons.
        multiline={false}
        numberOfLines={1}
        style={styles.input}
        accessibilityLabel={t('shopSearchProducts', lang)}
      />
      {value?.length ? (
        <Pressy
          onPress={() => onChangeText?.('')}
          haptics="select"
          accessibilityLabel={t('shopClearSearch', lang)}
        >
          <X size={16} color={colors.ink2} />
        </Pressy>
      ) : null}
      {showLens ? (
        <LensButton
          onResult={(r) => {
            setLensError('');
            onLensResult?.(r);
          }}
          onError={setLensError}
        />
      ) : null}
      {showMic || listening ? (
        <Pressy
          onPress={() => (listening ? stop() : onVoice && !editable ? onVoice() : start())}
          haptics="tap"
          accessibilityLabel={t(listening ? 'shopStopListening' : 'shopSearchByVoice', lang)}
          accessibilityRole="button"
        >
          <View style={[styles.mic, listening && styles.micOn]}>
            {listening ? <ListeningPulse /> : null}
            {listening ? (
              <Square size={13} color={colors.ink} fill={colors.ink} />
            ) : (
              <Mic size={16} color={colors.leafDeep} strokeWidth={2.2} />
            )}
          </View>
        </Pressy>
      ) : null}
    </Glass>
  );

  return (
    <View style={style}>
      {onPress ? (
        <Pressy onPress={onPress} haptics="soft" scale={0.985}>
          {inner}
        </Pressy>
      ) : (
        inner
      )}
      {error || lensError ? (
        <Small color={colors.tomato} style={styles.error}>
          {tMsg(error, lang) || lensError}
        </Small>
      ) : voice && !supported && __DEV__ ? (
        <Small muted style={styles.error}>
          Voice off: {voiceUnavailableReason || 'not supported on this build'}
        </Small>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  inner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 50 },
  input: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.body,
    fontSize: 15,
    color: colors.ink,
    paddingVertical: 0,
    // Android pads text for accents above and below; inside a fixed-height pill that pushed the
    // line off-centre and let a wrapped hint show.
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  mic: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.leafSoft,
  },
  micOn: { backgroundColor: colors.sprout },
  pulse: {
    position: 'absolute',
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.sprout,
  },
  error: { marginTop: 6, marginLeft: 16 },
});
