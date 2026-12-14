/**
 * Staff-app pieces for Rapture7 Build List rows 4 and 5 (9 Dec 2026). Staff screens only — the
 * customer never sees these, so, like the rest of app/staff, the words are English.
 *
 *   BagStepper         − n + with thumb-sized targets, for the packer and the driver at the door.
 *   RefundReasonSheet  "how was it put right, and why": outcome (refund / replacement / neither),
 *                      a reason from the list, a note, the items replaced. Required before Save.
 *   useStaffOptions    the bag settings and the reasons list (GET /admin/orders/options).
 *
 * Nothing native beyond what React Native ships: OTA-safe.
 */
import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSelector } from 'react-redux';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { colors, fonts } from '../theme';
import { adminApi } from '../lib/adminApi';
import { sheetProblem } from '../lib/refundReason';

let cached = null;
/** Bag settings and refund reasons; fetched once, again after a failure. */
export function useStaffOptions() {
  const [opts, setOpts] = useState(cached);
  useEffect(() => {
    let live = true;
    if (cached) return undefined;
    adminApi
      .options()
      .then((o) => {
        cached = o;
        if (live) setOpts(o);
      })
      .catch(() => live && setOpts({ bags: { enabled: false }, refundReasons: [] }));
    return () => {
      live = false;
    };
  }, []);
  return opts;
}

export function BagStepper({ label, value, onChange, max = 20, disabled = false }) {
  const n = Number(value) || 0;
  return (
    <View style={styles.stepRow}>
      <Text style={styles.stepLabel}>{label}</Text>
      {/* One small pill, − n +, like the shop's own quantity stepper. The 48 px squares were the
          biggest thing on the card (tracker 10 Dec 2026, #8); hitSlop keeps the touch target. */}
      <View style={styles.stepPill}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}: one fewer`}
          hitSlop={10}
          disabled={disabled || n <= 0}
          onPress={() => onChange(Math.max(0, n - 1))}
          style={[styles.stepBtn, (disabled || n <= 0) && styles.off]}
        >
          <Text style={styles.stepBtnText}>−</Text>
        </Pressable>
        <Text style={styles.stepValue} accessibilityLabel={`${label}: ${n}`}>
          {n}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}: one more`}
          hitSlop={10}
          disabled={disabled || n >= max}
          onPress={() => onChange(Math.min(max, n + 1))}
          style={[styles.stepBtn, (disabled || n >= max) && styles.off]}
        >
          <Text style={styles.stepBtnText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const OUTCOMES = [
  { key: 'REFUND', label: 'staffFixRefund' },
  { key: 'REPLACEMENT', label: 'staffFixReplacement' },
  { key: 'NONE', label: 'staffFixNeither' },
];

/**
 * Mount it with a `key` per question (the complaint's id), so every question starts empty.
 * @param {{ visible: boolean, reasons: any[], busy?: boolean, onClose: () => void,
 *   onSubmit: (body: object) => void }} props
 */
export function RefundReasonSheet({ visible, reasons, busy = false, onClose, onSubmit }) {
  const lang = useSelector(selectLanguage);
  const [outcome, setOutcome] = useState('REFUND');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [items, setItems] = useState('');
  const problem = sheetProblem({ outcome, reason, note, items }, reasons);
  const submit = () => {
    if (problem) return;
    if (outcome === 'NONE') return onSubmit({ outcome });
    onSubmit({
      outcome,
      refundReason: { reason, ...(note.trim() ? { note: note.trim() } : {}) },
      ...(outcome === 'REPLACEMENT'
        ? {
            items: items
              .split(/\n|,/)
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, 30)
              .map((name) => ({ name: name.slice(0, 80) })),
          }
        : {}),
    });
  };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.wrap}>
        <Pressable
          style={styles.scrim}
          onPress={onClose}
          accessibilityLabel={t('staffClose', lang)}
        />
        <View style={styles.sheet}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>{t('staffFixTitle', lang)}</Text>
            <Pressable onPress={onClose} hitSlop={12} accessibilityLabel={t('staffClose', lang)}>
              <Text style={styles.close}>✕</Text>
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled">
            <View style={styles.chips}>
              {OUTCOMES.map((o) => (
                <Pressable
                  key={o.key}
                  onPress={() => setOutcome(o.key)}
                  style={[styles.chip, outcome === o.key && styles.chipOn]}
                >
                  <Text style={[styles.chipText, outcome === o.key && styles.chipTextOn]}>
                    {t(o.label, lang)}
                  </Text>
                </Pressable>
              ))}
            </View>
            {outcome !== 'NONE' ? (
              <>
                <Text style={styles.label}>{t('staffFixReason', lang)}</Text>
                <View style={styles.chips}>
                  {(reasons || []).map((r) => (
                    <Pressable
                      key={r.key}
                      onPress={() => setReason(r.key)}
                      style={[styles.chip, reason === r.key && styles.chipOn]}
                    >
                      <Text style={[styles.chipText, reason === r.key && styles.chipTextOn]}>
                        {r.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <Text style={styles.label}>{t('staffFixNote', lang)}</Text>
                <TextInput
                  style={styles.input}
                  value={note}
                  onChangeText={setNote}
                  maxLength={200}
                  placeholder={t('staffFixNotePh', lang)}
                  placeholderTextColor="rgba(14,27,20,0.35)"
                />
                {outcome === 'REPLACEMENT' ? (
                  <>
                    <Text style={styles.label}>{t('staffFixItems', lang)}</Text>
                    <TextInput
                      style={[styles.input, { minHeight: 70 }]}
                      value={items}
                      onChangeText={setItems}
                      multiline
                      maxLength={1200}
                      placeholder={t('staffFixItemsPh', lang)}
                      placeholderTextColor="rgba(14,27,20,0.35)"
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {problem ? <Text style={styles.hint}>{problem}</Text> : null}
            <Pressable
              onPress={submit}
              disabled={!!problem || busy}
              style={[styles.save, (!!problem || busy) && styles.off]}
            >
              <Text style={styles.saveText}>{busy ? '…' : t('staffFixNext', lang)}</Text>
            </Pressable>
            <Pressable onPress={onClose} style={{ paddingVertical: 12, alignItems: 'center' }}>
              <Text style={styles.notNow}>{t('staffFixNotNow', lang)}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10 },
  stepLabel: { flex: 1, fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  stepPill: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: 999,
    backgroundColor: colors.canvas,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
  },
  stepBtnText: { fontFamily: fonts.bodySemi, fontSize: 17, lineHeight: 20, color: colors.ink },
  stepValue: {
    minWidth: 30,
    textAlign: 'center',
    fontFamily: fonts.bodySemi,
    fontSize: 15,
    color: colors.ink,
  },
  off: { opacity: 0.4 },
  wrap: { flex: 1, justifyContent: 'flex-end' },
  scrim: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(11,21,16,0.45)',
  },
  sheet: {
    backgroundColor: colors.white,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 20,
    paddingBottom: 30,
    maxHeight: '85%',
  },
  sheetHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  sheetTitle: { fontFamily: fonts.bodySemi, fontSize: 17, color: colors.ink },
  close: { fontSize: 18, color: colors.ink3 },
  label: {
    fontFamily: fonts.bodySemi,
    fontSize: 11,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.ink3,
    marginTop: 14,
    marginBottom: 6,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.canvas,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  chipOn: { backgroundColor: colors.leafDeep, borderColor: colors.leafDeep },
  chipText: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.ink2 },
  chipTextOn: { color: colors.white },
  input: {
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.ink,
  },
  hint: { fontFamily: fonts.body, fontSize: 13, color: colors.ink3, marginTop: 12 },
  save: {
    marginTop: 16,
    paddingVertical: 15,
    borderRadius: 13,
    backgroundColor: colors.leafDeep,
    alignItems: 'center',
  },
  saveText: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.white },
  notNow: { fontFamily: fonts.body, fontSize: 13, color: colors.ink3 },
});
