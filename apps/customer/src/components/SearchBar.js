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
import { useVoiceSearch, voiceSupported, voiceUnavailableReason } from '../lib/voice';
import { openVoice } from '../lib/voice/listen';
import { haptic } from '../lib/haptics';
import { LensButton } from './LensButton';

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
 * @param {{ value?: string, onChangeText?: (t: string) => void, onPress?: () => void, autoFocus?: boolean, placeholder?: string, style?: any, editable?: boolean, onSubmit?: () => void, voice?: boolean, assistant?: boolean, lens?: boolean, onLensResult?: (r: any) => void }} props
 */
export function SearchBar({
  value = '',
  onChangeText,
  onPress,
  autoFocus,
  placeholder = Platform.OS === 'android'
    ? 'Search "tamata", "palak"…'
    : 'Search "tamata", "karela", "palak"…',
  style,
  editable = true,
  onSubmit,
  voice = false,
  assistant = false,
  lens = false,
  onLensResult,
}) {
  const [lensError, setLensError] = React.useState('');
  const { supported, listening, error, start, stop } = useVoiceSearch({
    onResult: (t) => onChangeText?.(t),
    onFinal: (t) => {
      onChangeText?.(t);
      haptic.success();
      onSubmit?.();
    },
  });
  const showMic = voice && supported && editable && !value?.length;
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
        placeholder={listening ? 'Listening… say a vegetable' : placeholder}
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
        accessibilityLabel="Search products"
      />
      {value?.length ? (
        <Pressy
          onPress={() => onChangeText?.('')}
          haptics="select"
          accessibilityLabel="Clear search"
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
      {assistant && voiceSupported && !value?.length ? (
        // The voice assistant: talk to the whole app (basket, screens, orders), not just search.
        <Pressy
          onPress={openVoice}
          haptics="tap"
          accessibilityLabel="Talk to Fooducia"
          accessibilityRole="button"
        >
          <View style={styles.mic}>
            <Mic size={16} color={colors.leafDeep} strokeWidth={2.2} />
          </View>
        </Pressy>
      ) : null}
      {showMic || listening ? (
        <Pressy
          onPress={() => (listening ? stop() : start())}
          haptics="tap"
          accessibilityLabel={listening ? 'Stop listening' : 'Search by voice'}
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
          {error || lensError}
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
