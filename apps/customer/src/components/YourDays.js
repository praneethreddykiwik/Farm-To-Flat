/**
 * WP-8: "Which mornings do you want your vegetables?" — seven day chips and Save.
 *
 * Asked once after the first delivery (on the order screen) and always changeable in Profile.
 * The answer is saved on the server with the usual basket (the last order); the evening before
 * each chosen morning the app offers "Tomorrow's basket is ready" — nothing is ordered or charged
 * until the customer checks out, and the 9 PM cut-off still applies.
 */
import React, { useState } from 'react';
import { View } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { CalendarDays } from 'lucide-react-native';
import { Button, Glass, Label, Pressy, Small } from '../ui';
import { useGetNudgesQuery, useSetNudgePrefsMutation } from '../api/api';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { kv } from '../lib/kv';
import { t } from '../lib/i18n';
import { weekdayShort } from '../lib/dates';
import { colors, radius } from '../theme';

const K_ASKED = 'yourDays.notNow';
// Monday first, as people say their week.
const ORDER = [1, 2, 3, 4, 5, 6, 0];

/**
 * @param {{ mode?: 'ask'|'settings', style?: any }} props
 *   ask: the one-time card (hidden once answered or "Not now"); settings: always shown.
 */
export function YourDays({ mode = 'settings', style = undefined }) {
  const lang = useSelector(selectLanguage);
  const dispatch = useDispatch();
  const { data } = useGetNudgesQuery();
  const [save, { isLoading }] = useSetNudgePrefsMutation();
  const saved = data?.prefs?.days ?? null;
  const [picked, setPicked] = useState(/** @type {number[]|null} */ (null));
  const [hidden, setHidden] = useState(() => mode === 'ask' && kv.getString(K_ASKED) === '1');
  if (!data?.prefs) return null;
  if (mode === 'ask' && (hidden || saved !== null)) return null;
  const days = picked ?? saved ?? [];
  const toggle = (d) =>
    setPicked(days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort());
  const changed = picked !== null && JSON.stringify(picked) !== JSON.stringify(saved ?? []);
  const submit = async () => {
    try {
      await save({ days, daysSource: mode === 'ask' ? 'after_delivery' : 'settings' }).unwrap();
      setPicked(null);
      dispatch(
        showToast({
          title: days.length ? t('ydSaved', lang) : t('ydCleared', lang),
          tone: 'success',
        }),
      );
    } catch {
      dispatch(showToast({ title: t('prefSaveFailed', lang), tone: 'error' }));
    }
  };
  return (
    <View style={style}>
      <Glass radius={radius.lg} innerStyle={{ padding: 16, gap: 10 }}>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <CalendarDays size={18} color={colors.leafDeep} />
          <Label style={{ flex: 1 }}>{t('ydTitle', lang)}</Label>
        </View>
        <Small muted>{t('ydSub', lang)}</Small>
        {/* One even row of seven (tracker 14 Dec, row 168): full day names wrapped 3 + 4 with
            ragged widths. Short names in equal columns line up in every language; the full
            name is still read out by the screen reader. */}
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {ORDER.map((d) => {
            const on = days.includes(d);
            return (
              <Pressy
                key={d}
                onPress={() => toggle(d)}
                haptics="select"
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={t(`wd${d}`, lang)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 44,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 12,
                  borderWidth: 1.5,
                  borderColor: on ? colors.leaf : 'rgba(14,27,20,0.12)',
                  backgroundColor: on ? 'rgba(76,140,74,0.12)' : 'transparent',
                }}
              >
                <Small
                  center
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                  color={on ? colors.leafDeep : colors.ink}
                >
                  {weekdayShort(d, lang)}
                </Small>
              </Pressy>
            );
          })}
        </View>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Button
              title={t('ydSave', lang)}
              onPress={submit}
              loading={isLoading}
              disabled={mode === 'settings' ? !changed : days.length === 0}
            />
          </View>
          {mode === 'ask' ? (
            <Pressy
              onPress={() => {
                kv.setString(K_ASKED, '1');
                setHidden(true);
              }}
              haptics="select"
              accessibilityRole="button"
              style={{ minHeight: 44, paddingHorizontal: 8, justifyContent: 'center' }}
            >
              <Small muted>{t('ydNotNow', lang)}</Small>
            </Pressy>
          ) : null}
        </View>
      </Glass>
    </View>
  );
}
