import React, { forwardRef, useContext, useState } from 'react';
import { Platform, StyleSheet, TextInput, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { Glass } from './Glass';
import { InSheet } from './Sheet';
import { FieldHint, hintProps } from './FieldHint';
import { Small, Text } from './Text';
import { KEYBOARD_DONE_ID } from './KeyboardDone';
import { colors, fonts, motion, radius } from '../theme';

// Numeric keyboards lack a return/Done key — attach the shared "Done" bar so they can be dismissed.
const NUMERIC_KEYBOARDS = new Set(['number-pad', 'decimal-pad', 'phone-pad', 'numeric']);

/**
 * Glass text field with a floating label and an animated focus ring.
 * @param {{ label?: string, error?: string|null, hint?: string, leading?: any, trailing?: any, mono?: boolean, style?: any } & import('react-native').TextInputProps} props
 */
export const Input = /** @type {any} */ (
  forwardRef(function Input(
    /** @type {any} */ {
      label,
      error,
      hint,
      leading,
      trailing,
      mono,
      style,
      onFocus,
      onBlur,
      placeholder,
      ...rest
    },
    ref,
  ) {
    // Inside a bottom sheet, the sheet's own field — it is the one the sheet moves for when the
    // keyboard opens. Everywhere else, the ordinary one.
    const Field = /** @type {any} */ (useContext(InSheet) ? BottomSheetTextInput : TextInput);
    const [focused, setFocused] = useState(false);
    const focus = useSharedValue(0);
    const ring = useAnimatedStyle(() => ({
      borderColor: error ? colors.tomato : focus.value ? colors.leaf : 'rgba(255,255,255,0.9)',
      shadowOpacity: 0.12 * focus.value,
    }));

    return (
      <View style={style}>
        {label ? (
          <Small
            style={styles.label}
            color={error ? colors.tomato : focused ? colors.leaf : colors.ink2}
          >
            {label}
          </Small>
        ) : null}
        <Animated.View style={[styles.ring, ring]}>
          <Glass radius={radius.md} elevated={false} innerStyle={styles.inner}>
            <View style={styles.row}>
              {leading ? <View style={styles.adorn}>{leading}</View> : null}
              <View style={styles.field}>
                <Field
                  ref={ref}
                  placeholderTextColor={colors.ink3}
                  selectionColor={colors.leaf}
                  // The same cap as Text (ui/Text.js). Uncapped, the largest iPhone text size drew the
                  // phone number at about three times its size and cut it to "90000…" (15 Dec 2026).
                  maxFontSizeMultiplier={1.4}
                  inputAccessoryViewID={
                    Platform.OS === 'ios' && NUMERIC_KEYBOARDS.has(rest.keyboardType)
                      ? KEYBOARD_DONE_ID
                      : undefined
                  }
                  {...rest}
                  {...hintProps(placeholder, rest.multiline)}
                  onFocus={(e) => {
                    setFocused(true);
                    focus.value = withTiming(1, { duration: motion.dur.fast });
                    onFocus?.(e);
                  }}
                  onBlur={(e) => {
                    setFocused(false);
                    focus.value = withTiming(0, { duration: motion.dur.fast });
                    onBlur?.(e);
                  }}
                  style={[styles.input, mono && styles.mono]}
                />
                <FieldHint
                  text={placeholder}
                  value={rest.value}
                  multiline={rest.multiline}
                  style={[styles.input, mono && styles.mono]}
                />
              </View>
              {trailing ? <View style={styles.adorn}>{trailing}</View> : null}
            </View>
          </Glass>
        </Animated.View>
        {error ? (
          <Text variant="small" color={colors.tomato} style={styles.help}>
            {error}
          </Text>
        ) : hint ? (
          <Small muted style={styles.help}>
            {hint}
          </Small>
        ) : null}
      </View>
    );
  })
);

const styles = StyleSheet.create({
  label: { marginBottom: 6, marginLeft: 4 },
  ring: {
    borderRadius: radius.md + 1,
    borderWidth: 1.5,
    shadowColor: colors.leaf,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  inner: { borderWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: 14 },
  adorn: { marginRight: 10 },
  field: { flex: 1, minWidth: 0 },
  input: { fontFamily: fonts.body, fontSize: 16, color: colors.ink, paddingVertical: 12 },
  mono: { fontFamily: fonts.mono, letterSpacing: 1 },
  help: { marginTop: 6, marginLeft: 4 },
});
