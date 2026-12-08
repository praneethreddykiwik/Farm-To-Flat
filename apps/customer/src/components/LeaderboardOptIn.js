import React, { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { Eye, EyeOff, Pencil, Trophy } from 'lucide-react-native';
import { Button, Glass, Input, Label, Small, Text } from '../ui';
import { useGetLeaderboardQuery, useSaveLeaderboardProfileMutation } from '../api/api';
import { setLeaderboardCardHidden, useLeaderboardCardHidden } from './LeaderboardHomeCard';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { checkDisplayName, cleanDisplayName, DISPLAY_NAME_MAX } from '../lib/validators';
import { haptic } from '../lib/haptics';
import { t } from '../lib/i18n';
import { colors, radius } from '../theme';

/**
 * Join the board with a display name, or stay hidden (29a). The same card sits on the leaderboard
 * and in Profile, so the choice can be changed any time. Default: hidden — nobody appears by name
 * until they choose to.
 *
 * @param {{ profile?: { joined: boolean, displayName: string|null, suggestedName: string|null, decided: boolean } | null, intro?: string|null, style?: any }} props
 */
export function LeaderboardOptIn({ profile, intro = null, style }) {
  const lang = useSelector(selectLanguage);
  const dispatch = useDispatch();
  const [save, { isLoading }] = useSaveLeaderboardProfileMutation();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState(null);
  const joined = !!profile?.joined;

  const startEdit = () => {
    setName(profile?.displayName || profile?.suggestedName || '');
    setProblem(null);
    setEditing(true);
  };

  const submit = async (shown, typed = null) => {
    if (shown && typed != null) {
      const why = checkDisplayName(typed);
      if (why) {
        setProblem(t(why, lang));
        haptic.warning();
        return;
      }
    }
    try {
      await save(
        typed != null ? { shown, displayName: cleanDisplayName(typed) } : { shown },
      ).unwrap();
      haptic.success();
      setEditing(false);
      dispatch(showToast({ title: t('lbSaved', lang), tone: 'success' }));
    } catch (e) {
      haptic.error();
      const msg = e?.message || t('lbSaveFailed', lang);
      if (editing) setProblem(msg);
      else dispatch(showToast({ title: msg, tone: 'error' }));
    }
  };

  return (
    <Glass radius={radius.lg} innerStyle={styles.card} style={style}>
      <Text variant="bodyMedium">{t('lbOptInTitle', lang)}</Text>
      <Small muted style={{ marginTop: 4 }}>
        {intro || t('lbOptInBody', lang)}
      </Small>

      {editing ? (
        <View style={{ marginTop: 14, gap: 10 }}>
          <Input
            label={t('lbDisplayName', lang)}
            value={name}
            onChangeText={(v) => {
              setName(v.slice(0, DISPLAY_NAME_MAX + 4));
              setProblem(null);
            }}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={DISPLAY_NAME_MAX + 4}
            error={problem}
            returnKeyType="done"
            onSubmitEditing={() => submit(true, name)}
          />
          <View style={styles.row}>
            <Button
              title={t('lbCancel', lang)}
              variant="glass"
              size="md"
              full={false}
              onPress={() => setEditing(false)}
              style={{ flex: 1 }}
            />
            <Button
              title={t('lbSave', lang)}
              size="md"
              full={false}
              loading={isLoading}
              onPress={() => submit(true, name)}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      ) : (
        <>
          <View style={styles.status}>
            {joined ? (
              <Eye size={16} color={colors.leafDeep} />
            ) : (
              <EyeOff size={16} color={colors.ink3} />
            )}
            <Small style={{ flex: 1 }} color={joined ? colors.leafDeep : colors.ink2}>
              {joined
                ? t('lbShownAs', lang, { name: profile?.displayName || '' })
                : t('lbHiddenNow', lang)}
            </Small>
          </View>
          <View style={styles.row}>
            {joined ? (
              <>
                <Button
                  title={t('lbChangeName', lang)}
                  variant="glass"
                  size="md"
                  full={false}
                  icon={<Pencil size={15} color={colors.ink} />}
                  onPress={startEdit}
                  style={{ flex: 1 }}
                />
                <Button
                  title={t('lbHideMe', lang)}
                  variant="glass"
                  size="md"
                  full={false}
                  loading={isLoading}
                  onPress={() => submit(false)}
                  style={{ flex: 1 }}
                />
              </>
            ) : (
              <Button
                title={t('lbJoinBoard', lang)}
                size="md"
                full={false}
                onPress={startEdit}
                style={{ flex: 1 }}
              />
            )}
          </View>
        </>
      )}
    </Glass>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16 },
  row: { flexDirection: 'row', gap: 10, marginTop: 12 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
});

/**
 * Profile's leaderboard section: the same opt-in card, and the switch that brings the Home card
 * back after it was closed ("don't show" must be undoable). Shown once the server knows the
 * household's community and the board is switched on.
 * @param {{ style?: any }} props
 */
export function LeaderboardSettings({ style = undefined }) {
  const lang = useSelector(selectLanguage);
  const board = useGetLeaderboardQuery().data;
  const hidden = useLeaderboardCardHidden();
  if (!board || board.enabled === false || !board.community) return null;
  return (
    <View style={style}>
      <Label style={{ marginTop: 26, marginBottom: 8 }}>{t('lbTitle', lang)}</Label>
      <LeaderboardOptIn profile={board.profile} />
      <Glass radius={radius.lg} innerStyle={styles.switchRow} style={{ marginTop: 10 }}>
        <Trophy size={18} color={colors.ink} />
        <Text variant="body" style={{ flex: 1 }}>
          {t('lbProfileCard', lang)}
        </Text>
        <Switch
          value={!hidden}
          onValueChange={(on) => setLeaderboardCardHidden(!on)}
          trackColor={{ true: colors.leaf, false: 'rgba(14,27,20,0.15)' }}
          thumbColor={colors.white}
          accessibilityLabel={t('lbProfileCard', lang)}
        />
      </Glass>
    </View>
  );
}
