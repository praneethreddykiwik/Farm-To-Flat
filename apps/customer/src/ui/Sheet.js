import React, { forwardRef, useCallback, useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetScrollView,
  BottomSheetView,
} from '@gorhom/bottom-sheet';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radius } from '../theme';
import { Title, Small } from './Text';

/**
 * True for anything rendered inside a Sheet. `Input` reads it to swap in the sheet's own text
 * field: a bottom sheet only lifts itself clear of the keyboard for a field it knows about, and
 * with a plain TextInput the keyboard simply rose over the field being typed in and the button
 * under it.
 */
export const InSheet = React.createContext(false);

// A sheet is frosted on iOS, where the blur underneath is real. Android has no blur behind a view,
// so the same 86% fill left the screen below perfectly readable THROUGH the sheet — field labels and
// the Save button showing between the community names. There the sheet is simply solid.
const FROSTED = Platform.OS === 'ios';

function GlassBackground({ style }) {
  return (
    <View style={[style, styles.bg]}>
      {FROSTED ? <BlurView intensity={50} tint="light" style={StyleSheet.absoluteFill} /> : null}
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: FROSTED ? 'rgba(247,249,244,0.86)' : 'rgb(247,249,244)' },
        ]}
      />
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(255,255,255,0.9)', 'rgba(255,255,255,0)']}
        style={[StyleSheet.absoluteFill, { height: 120 }]}
      />
    </View>
  );
}

/**
 * Frosted bottom sheet. Cart, coupon entry, window selection and top-up all use this.
 * `ref.current.present()` / `.dismiss()`.
 * @param {{ title?: string, subtitle?: string, snapPoints?: (string|number)[], scroll?: boolean, children: any, onDismiss?: () => void, dynamic?: boolean }} props
 */
export const Sheet = /** @type {any} */ (
  forwardRef(function Sheet(
    /** @type {any} */ {
      title,
      subtitle,
      snapPoints,
      scroll = false,
      children,
      onDismiss,
      dynamic = true,
    },
    ref,
  ) {
    const insets = useSafeAreaInsets();
    const points = useMemo(() => snapPoints, [snapPoints]);
    const renderBackdrop = useCallback(
      (p) => (
        <BottomSheetBackdrop
          {...p}
          appearsOnIndex={0}
          disappearsOnIndex={-1}
          pressBehavior="close"
          opacity={0.45}
        />
      ),
      [],
    );
    const Body = scroll ? BottomSheetScrollView : BottomSheetView;
    return (
      <BottomSheetModal
        ref={ref}
        snapPoints={points}
        enableDynamicSizing={dynamic && !points}
        // A scrolling sheet stops below the status bar: at full height its first row (a label, a
        // close button) otherwise slid under the clock and battery. Non-scrolling sheets keep their
        // old reach, so a tall one never loses its bottom button instead.
        topInset={scroll ? insets.top : 0}
        enablePanDownToClose
        backdropComponent={renderBackdrop}
        backgroundComponent={/** @type {any} */ (GlassBackground)}
        handleIndicatorStyle={styles.handle}
        onDismiss={onDismiss}
        // The sheet lifts itself by the keyboard's height, on both platforms. 'adjustResize' told
        // the library that Android shrinks the window for the keyboard, so it left the sheet where
        // it was. This app's window does not shrink (app.json: "pan"), and the keyboard covered the
        // whole sheet: the field, Save, all of it (tracker 16 Dec 2026).
        keyboardBehavior="interactive"
        keyboardBlurBehavior="restore"
        android_keyboardInputMode="adjustPan"
        stackBehavior="push"
      >
        <Body
          style={styles.body}
          contentContainerStyle={scroll ? { paddingBottom: insets.bottom + 24 } : undefined}
        >
          {title ? (
            <View style={styles.header}>
              <Title>{title}</Title>
              {subtitle ? (
                <Small muted style={{ marginTop: 4 }}>
                  {subtitle}
                </Small>
              ) : null}
            </View>
          ) : null}
          <View style={{ paddingBottom: scroll ? 0 : insets.bottom + 16 }}>
            <InSheet.Provider value={true}>{children}</InSheet.Provider>
          </View>
        </Body>
      </BottomSheetModal>
    );
  })
);

const styles = StyleSheet.create({
  bg: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.glassBorder,
  },
  handle: { backgroundColor: 'rgba(14,27,20,0.22)', width: 44, height: 5 },
  body: { paddingHorizontal: 20 },
  header: { marginBottom: 16, marginTop: 4 },
});
