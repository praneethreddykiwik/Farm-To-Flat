import React, { useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import { Camera } from 'lucide-react-native';
import { Button, Pressy, Sheet } from '../ui';
import { colors, fonts } from '../theme';
import { canTakePhotos, pickPhoto } from '../lib/photoPicker';
import { LENS_SOURCES, lensPhotoProblem } from '../lib/lensPhoto';
import { useAiIdentifyMutation } from '../api/api';
import { haptic } from '../lib/haptics';
import { useSelector } from 'react-redux';
import { selectLanguage } from '../features/ui/uiSlice';
import { t, tMsg } from '../lib/i18n';

/**
 * Lens — point the camera at a vegetable and we find it in the catalogue.
 *
 * The only button in the search field (the mic was removed on 12 Dec 2026): a camera, so it reads
 * as "take a photo", with a small "AI" badge that says something clever happens — which also sets
 * the expectation that it can be wrong.
 *
 * On a binary built before expo-image-picker shipped, `canTakePhotos()` is false and the button is
 * simply absent. That is what keeps this safe to send as an
 * over-the-air update: an older install loses nothing and crashes on nothing.
 *
 * Tapping it asks where the photo comes from (owner, 15 Dec 2026: "provide option to upload
 * images"): take one now, or choose one already in the gallery. Both go through the same picker
 * options (quality 0.55, no location data) and the same server checks. On a device with no camera
 * (the iOS Simulator) "Take a photo" opens the gallery too (photoPicker.js).
 *
 * @param {{ onResult: (r: any) => void, onError?: (m: string) => void }} props
 */
export function LensButton({ onResult, onError }) {
  const [identify] = useAiIdentifyMutation();
  const [busy, setBusy] = useState(false);
  const menu = useRef(/** @type {any} */ (null));
  const lang = useSelector(selectLanguage);
  if (!canTakePhotos()) return null;

  async function run(source) {
    if (busy) return;
    setBusy(true);
    try {
      let shot;
      try {
        shot = await pickPhoto(source);
      } catch (e) {
        // No camera permission in this build, or the customer said no. The gallery needs neither,
        // so offer it rather than dead-ending.
        if (e?.code === 'PERMISSION') shot = await pickPhoto('library');
        else throw e;
      }
      if (!shot) return; // cancelled — say nothing
      const problem = lensPhotoProblem(shot);
      if (problem) throw new Error(tMsg(problem, lang));
      const r = await identify({
        imageBase64: shot.dataBase64,
        contentType: shot.contentType,
      }).unwrap();
      haptic.success();
      onResult(r);
    } catch (e) {
      onError?.(e?.data?.error?.message || e?.message || t('shopLensFail', lang));
    } finally {
      setBusy(false);
    }
  }

  function choose() {
    if (busy) return;
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...LENS_SOURCES.map((o) => t(o.key, lang)), t('lbCancel', lang)],
          cancelButtonIndex: LENS_SOURCES.length,
        },
        (i) => {
          if (i < LENS_SOURCES.length) run(LENS_SOURCES[i].source);
        },
      );
      return;
    }
    menu.current?.present();
  }

  return (
    <>
      <Pressy
        onPress={choose}
        haptics="tap"
        accessibilityLabel={t('shopSearchByPhoto', lang)}
        accessibilityRole="button"
        accessibilityHint="Take a photo or choose one from your gallery to identify a vegetable or fruit"
      >
        <View style={styles.lens}>
          {busy ? (
            <ActivityIndicator size="small" color={colors.leafDeep} />
          ) : (
            <Camera size={19} color={colors.leafDeep} strokeWidth={2.1} />
          )}
          {busy ? null : (
            <View style={styles.badge} pointerEvents="none">
              <Text style={styles.badgeText} allowFontScaling={false}>
                AI
              </Text>
            </View>
          )}
        </View>
      </Pressy>
      {/* Android's own alert listed Cancel first and could not be closed by tapping outside it
          (tracker 16 Dec 2026). iPhone keeps its system menu, which already ends with Cancel. */}
      {Platform.OS === 'ios' ? null : (
        <Sheet ref={menu} title={t('shopSearchByPhoto', lang)}>
          <View style={styles.menu}>
            {LENS_SOURCES.map((o, i) => (
              <Button
                key={o.key}
                title={t(o.key, lang)}
                variant={i === 0 ? 'primary' : 'glass'}
                onPress={() => {
                  menu.current?.dismiss();
                  run(o.source);
                }}
              />
            ))}
            <Button
              title={t('lbCancel', lang)}
              variant="ghost"
              onPress={() => menu.current?.dismiss()}
            />
          </View>
        </Sheet>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  menu: { gap: 10 },
  lens: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.leafSoft,
  },
  badge: {
    position: 'absolute',
    top: -5,
    right: -7,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: colors.sprout,
    borderWidth: 1.5,
    borderColor: colors.white,
  },
  badgeText: {
    fontSize: 10,
    lineHeight: 12,
    fontFamily: fonts.bodySemi,
    color: colors.ink,
    letterSpacing: 0.3,
  },
});
