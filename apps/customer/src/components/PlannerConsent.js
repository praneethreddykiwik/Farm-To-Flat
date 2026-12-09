/**
 * WP-6: the one question a customer answers before the meal planner and tracker open for them.
 * Shown only when the owner has opened the planner to customers (the server says `needsConsent`).
 * The answer is stored on the server (POST /access/planner-consent) and can be withdrawn from
 * Profile at any time; the server checks it on every planner and tracker call.
 */
import React, { useState } from 'react';
import { View } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { ShieldCheck } from 'lucide-react-native';
import { Body, Button, Glass, Label, Small, Title } from '../ui';
import { adminApi } from '../lib/adminApi';
import { plannerUpdated } from '../features/role/roleSlice';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { track } from '../lib/tracking';
import { colors, radius } from '../theme';

export function PlannerConsent() {
  const dispatch = useDispatch();
  const lang = useSelector(selectLanguage);
  const [busy, setBusy] = useState(false);
  async function accept() {
    setBusy(true);
    try {
      const r = await adminApi.plannerConsent(true);
      dispatch(plannerUpdated(r?.planner));
      track('planner_consent_given', {});
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('plannerConsentFailed', lang), tone: 'error' }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ padding: 20, paddingTop: 80 }}>
      <Glass radius={radius.lg} innerStyle={{ padding: 20, gap: 12 }}>
        <ShieldCheck size={26} color={colors.leafDeep} />
        <Title>{t('plannerConsentTitle', lang)}</Title>
        <Body>{t('plannerConsentIntro', lang)}</Body>
        <View style={{ gap: 6 }}>
          <Label>{t('plannerConsentWhatTitle', lang)}</Label>
          <Small>• {t('plannerConsentKeep', lang)}</Small>
          <Small>• {t('plannerConsentPhotos', lang)}</Small>
          <Small>• {t('plannerConsentNotAdvice', lang)}</Small>
          <Small>• {t('plannerConsentWithdraw', lang)}</Small>
        </View>
        <Button title={t('plannerConsentAgree', lang)} onPress={accept} loading={busy} />
      </Glass>
    </View>
  );
}

/** Profile: stop using the planner and withdraw the consent. */
export async function withdrawPlannerConsent(dispatch, lang) {
  try {
    const r = await adminApi.plannerConsent(false);
    dispatch(plannerUpdated(r?.planner));
    dispatch(showToast({ title: t('plannerConsentWithdrawn', lang), tone: 'success' }));
  } catch (e) {
    dispatch(showToast({ title: e?.message || t('plannerConsentFailed', lang), tone: 'error' }));
  }
}
