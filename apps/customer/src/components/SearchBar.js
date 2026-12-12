import React from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { Search, X } from 'lucide-react-native';
import { Glass, Pressy, Small } from '../ui';
import { colors, fonts, radius } from '../theme';
import { LensButton } from './LensButton';

/**
 * Search field. Type a name, or tap the camera (marked AI) to search by photo.
 *
 * There is no mic in the field any more (owner, 12 Dec 2026): speaking is the round voice button
 * beside the field on the home screen, which understands whole baskets, not just one word. Two
 * mics side by side did two different things and confused people.
 *
 * @param {{ value?: string, onChangeText?: (t: string) => void, onPress?: () => void, autoFocus?: boolean, placeholder?: string, style?: any, editable?: boolean, onSubmit?: () => void, lens?: boolean, onLensResult?: (r: any) => void }} props
 */
export function SearchBar({
  value = '',
  onChangeText,
  onPress,
  autoFocus,
  // Two examples, not three: with the camera at the end of the field, three were cut short.
  placeholder = 'Search "tamata", "palak"…',
  style,
  editable = true,
  onSubmit,
  lens = false,
  onLensResult,
}) {
  const [lensError, setLensError] = React.useState('');
  // Only on an empty field, so it never competes with the clear button or a half-typed query.
  // NOT gated on `editable`: on the home screen the field is a button that opens search, but the
  // camera is still the fastest thing on it — you are standing in front of the vegetable.
  const showLens = lens && !value?.length;

  const inner = (
    <Glass radius={radius.pill} innerStyle={[styles.inner, showLens && styles.innerLens]}>
      <Search size={18} color={colors.ink3} strokeWidth={2.2} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.ink3}
        autoFocus={autoFocus}
        editable={editable}
        pointerEvents={editable ? 'auto' : 'none'}
        returnKeyType="search"
        onSubmitEditing={onSubmit}
        autoCorrect={false}
        autoCapitalize="none"
        // Android does not cut a long hint short: it wraps it, and the field — one line tall —
        // showed the top of a second line under the first, sliced through. One line, always, and
        // the hint is kept short enough to fit beside the camera button.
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
      {lensError ? (
        <Small color={colors.tomato} style={styles.error}>
          {lensError}
        </Small>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  inner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 50 },
  // The camera is a round button of its own: it sits 10 px from the pill's edge (room for its "AI"
  // badge), not 16, so the hint beside it is not cut short on narrow phones.
  innerLens: { paddingRight: 10 },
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
  error: { marginTop: 6, marginLeft: 16 },
});
