/**
 * What goes in the bag, on the packing card (16 Dec 2026, operational readiness item 5).
 *
 * The card used to say "6 items" and never which six, so the packer needed the printed sheet or the
 * admin website beside the phone. Each line is ticked as it goes in. A line that cannot be supplied
 * is marked short here, and the server applies what the customer chose at checkout: something
 * similar, or the money back.
 *
 * Ticks stay on this phone only and are lost when the app closes: they help the packer count, and
 * nothing depends on them.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, fonts } from '../theme';
import { t } from '../lib/i18n';
import { packLines } from '../lib/deliveryBoard';

/**
 * @param {{ order: any, lang: string, busy?: boolean,
 *   onShort: (productId: string, body: { replacement?: string, refund?: boolean }) => Promise<boolean> }} props
 */
export function PackList({ order, lang, busy = false, onShort }) {
  const [done, setDone] = useState({});
  const [shortFor, setShortFor] = useState(/** @type {string|null} */ (null));
  const [replacement, setReplacement] = useState('');
  const lines = packLines(order);
  const replace = order.onShort === 'REPLACE';
  const ticked = lines.filter((l) => done[l.key]).length;

  async function send(productId, body) {
    if (await onShort(productId, body)) {
      setShortFor(null);
      setReplacement('');
    }
  }

  return (
    <View style={styles.box}>
      <Text style={styles.head}>
        {t('staffPackCount', lang, { done: ticked, total: lines.length })}
      </Text>
      <Text style={styles.rule}>
        {t(replace ? 'staffPackIfShortReplace' : 'staffPackIfShortRefund', lang)}
      </Text>
      {lines.map((l) => (
        <View key={l.key} style={styles.line}>
          <View style={styles.row}>
            <Pressable
              style={styles.tickArea}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: !!done[l.key] }}
              accessibilityLabel={`${l.name}, ${l.quantity} ${t(`staffUnit_${l.unit}`, lang)}`}
              onPress={() => setDone((d) => ({ ...d, [l.key]: !d[l.key] }))}
            >
              <View style={[styles.tick, done[l.key] && styles.tickOn]}>
                {done[l.key] ? <Text style={styles.tickMark}>✓</Text> : null}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.name, done[l.key] && styles.nameDone]}>{l.name}</Text>
                {l.replacedWith ? (
                  <Text style={styles.swap}>
                    {t('staffPackSwapped', lang, { name: l.replacedWith })}
                  </Text>
                ) : null}
              </View>
              <Text style={styles.qty}>
                {l.quantity} {t(`staffUnit_${l.unit}`, lang)}
              </Text>
            </Pressable>
            {l.canShort ? (
              <Pressable
                accessibilityRole="button"
                hitSlop={8}
                disabled={busy}
                style={styles.shortBtn}
                onPress={() => {
                  setReplacement('');
                  setShortFor((id) => (id === l.productId ? null : l.productId));
                }}
              >
                <Text style={styles.shortText}>{t('staffPackShort', lang)}</Text>
              </Pressable>
            ) : null}
          </View>
          {l.canShort && shortFor === l.productId ? (
            <View style={styles.panel}>
              {replace ? (
                <>
                  <TextInput
                    style={styles.input}
                    value={replacement}
                    onChangeText={setReplacement}
                    maxLength={60}
                    placeholder={t('staffPackSwapPh', lang)}
                    placeholderTextColor={colors.ink3}
                  />
                  <Pressable
                    disabled={busy || !replacement.trim()}
                    style={[styles.go, (busy || !replacement.trim()) && { opacity: 0.45 }]}
                    onPress={() => send(l.productId, { replacement: replacement.trim() })}
                  >
                    <Text style={styles.goText}>{t('staffPackSwapDone', lang)}</Text>
                  </Pressable>
                </>
              ) : null}
              <Pressable
                disabled={busy}
                style={[replace ? styles.alt : styles.go, busy && { opacity: 0.45 }]}
                onPress={() => send(l.productId, { refund: true })}
              >
                <Text style={replace ? styles.altText : styles.goText}>
                  {t(replace ? 'staffPackNothingSimilar' : 'staffPackRefund', lang)}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ))}
      {(order.shorts || [])
        .filter((s) => s.outcome === 'REFUNDED')
        .map((s) => (
          <Text key={s.productId} style={styles.gone}>
            {t('staffPackTakenOff', lang, { name: s.name })}
          </Text>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  head: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.ink },
  rule: { fontFamily: fonts.body, fontSize: 12, lineHeight: 17, color: colors.ink2, marginTop: 2 },
  line: { borderTopWidth: 1, borderTopColor: colors.hairline, marginTop: 8, paddingTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tickArea: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  tick: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 1.5,
    borderColor: colors.ink3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tickOn: { backgroundColor: colors.leaf, borderColor: colors.leaf },
  tickMark: { fontFamily: fonts.bodySemi, fontSize: 14, lineHeight: 18, color: colors.white },
  name: { fontFamily: fonts.bodyMedium, fontSize: 14, lineHeight: 20, color: colors.ink },
  nameDone: { color: colors.ink3 },
  swap: { fontFamily: fonts.body, fontSize: 12, lineHeight: 17, color: colors.leafDeep },
  qty: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  shortBtn: {
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.canvas,
  },
  shortText: { fontFamily: fonts.bodySemi, fontSize: 12, color: colors.ink2 },
  panel: { gap: 8, marginTop: 8 },
  input: {
    borderWidth: 1,
    borderColor: colors.hairline,
    borderRadius: 10,
    backgroundColor: colors.canvas,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.ink,
  },
  go: {
    backgroundColor: colors.leafDeep,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  goText: { fontFamily: fonts.bodySemi, fontSize: 13.5, color: colors.white },
  alt: { paddingVertical: 9, alignItems: 'center' },
  altText: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.tomato },
  gone: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink3, marginTop: 8 },
});
