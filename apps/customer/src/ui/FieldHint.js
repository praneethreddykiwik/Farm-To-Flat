import React from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme';

/**
 * The grey hint of a one-line text box, drawn by us on Android.
 *
 * Android wraps a hint that is too long for its box onto a second, hidden line: the first line
 * moves up, out of line with the icon beside it, and the sentence is cut short. Neither
 * `numberOfLines={1}` nor `multiline={false}` stops it (tried on Android 16, 16 Dec 2026). A Text
 * does stay on one line, ending in "…", so the box gets no hint of its own and this sits on top.
 * iPhone already does the right thing and keeps its own.
 */
const OURS = Platform.OS === 'android';

/**
 * What to hand the TextInput itself: its own hint, or none when FieldHint draws it. The words stay
 * readable to TalkBack either way.
 * @param {string|undefined} placeholder @param {boolean} [multiline]
 */
export const hintProps = (placeholder, multiline = false) =>
  OURS && !multiline && placeholder ? { accessibilityHint: placeholder } : { placeholder };

/** @param {{ text?: string, value?: string, multiline?: boolean, style?: any }} props */
export function FieldHint({ text, value, multiline = false, style }) {
  if (!OURS || multiline || !text || value) return null;
  return (
    <View pointerEvents="none" style={styles.over} importantForAccessibility="no-hide-descendants">
      <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[style, styles.text]}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  over: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'center' },
  // The box's own text style sets how it fills a row; here only the lettering matters.
  // 4 is the inset Android gives the typed text, so the hint starts exactly where typing does.
  text: { flex: 0, color: colors.ink3, paddingVertical: 0, paddingHorizontal: 4 },
});
