import React, { useEffect, useRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Sparkles } from 'lucide-react-native';
import { Body, Button, Sheet, Small, Title } from '../ui';
import { ProductCard } from './ProductCard';
import { colors, radius } from '../theme';

/** "Mango (mamidi)" → "Mango": search looks for every word typed, so the bracketed name finds nothing. */
const plainName = (label) => label.replace(/\s*\(.*\)\s*$/, '') || label;

/**
 * What the lens saw.
 *
 * Deliberately phrased as a guess, not an answer — "Looks like Tomato", with the confidence shown
 * rather than hidden. A recogniser that states its findings as fact is worse than one that admits
 * doubt: the customer is the one holding the vegetable, and they can tell instantly whether we got
 * it right. What they cannot do is tell whether a confident-sounding wrong answer is wrong.
 *
 * Several fruits or vegetables in one photo come back as numbered sections, each with its product
 * and a sideways row of related ones (15 Dec 2026, owner's ask), so a near miss is one tap away.
 *
 * Three outcomes, all of which have to feel like a reasonable reply:
 *   - we found it           → show the product, ready to add
 *   - we know what it is but do not stock it → say so by name, offer to search
 *   - it is not produce     → say that plainly rather than guessing at a vegetable
 *
 * @param {{ result: any, onClose: () => void, onSearch: (t: string) => void }} props
 */
export function LensResult({ result, onClose, onSearch }) {
  const ref = useRef(null);
  useEffect(() => {
    if (result) ref.current?.present();
    else ref.current?.dismiss();
  }, [result]);

  if (!result) return null;

  const { by } = result;
  // Every fruit or vegetable seen, each with a few related products. Older servers send one answer
  // (product + alternatives); that becomes a single item.
  const items = Array.isArray(result.items)
    ? result.items
    : [
        {
          label: result.label,
          confidence: result.confidence,
          product: result.product,
          related: result.alternatives || [],
        },
      ];
  const found = items.filter((it) => it.product);
  const many = items.length > 1;
  const sure = !many && (items[0]?.confidence ?? 0) >= 0.75;
  // Who answered, in small type: our own model's name (Drishti), or "G" when Groq answered instead.
  // Older servers send nothing, and then nothing is shown.
  const byLine = typeof by === 'string' && by.trim() ? by.trim().slice(0, 16) : null;
  const one = items[0];

  return (
    <Sheet ref={ref} onDismiss={onClose} scroll>
      <View style={styles.head}>
        <View style={styles.badge}>
          <Sparkles size={14} color={colors.leafDeep} strokeWidth={2.4} />
        </View>
        <Small muted>
          {many ? `${items.length} things spotted` : sure ? 'Found it' : 'Best guess'}
        </Small>
        {byLine ? (
          <Small
            muted
            style={styles.by}
            allowFontScaling={false}
            accessibilityLabel={byLine.length === 1 ? 'Answered by Groq' : `Answered by ${byLine}`}
          >
            {byLine}
          </Small>
        ) : null}
      </View>

      {many ? (
        <>
          <Title style={styles.title}>
            {found.length ? 'Here’s what we found' : 'None of these are on our list'}
          </Title>
          {items.map((it, i) => (
            <View key={`${it.product?.id || it.label}-${i}`} style={styles.section}>
              <Small style={styles.sectionHead}>
                {i + 1} · {it.product ? it.product.name : it.label}
                {it.product && it.label && !sameName(it.label, it.product.name) ? (
                  <Small muted> ({it.label})</Small>
                ) : null}
              </Small>
              {!it.product ? (
                <Small muted style={styles.note}>
                  Not on our list right now{it.related?.length ? '. Similar:' : '.'}
                </Small>
              ) : null}
              <Rail products={[it.product, ...(it.related || [])].filter(Boolean)} />
            </View>
          ))}
        </>
      ) : one?.product ? (
        <>
          <Title style={styles.title}>
            {sure ? 'That’s' : 'Looks like'} {one.product.name}
          </Title>
          <View style={styles.card}>
            <ProductCard product={one.product} width={null} />
          </View>
          {one.related?.length ? (
            <>
              <Small muted style={styles.or}>
                Not it? It might be
              </Small>
              <Rail products={one.related} />
            </>
          ) : null}
        </>
      ) : one?.label ? (
        <>
          <Title style={styles.title}>That looks like {one.label}</Title>
          <Body style={styles.body}>
            We don’t have it on the list right now. Harvests change week to week, so it may turn up.
          </Body>
          {one.related?.length ? (
            <>
              <Small muted style={styles.or}>
                Similar things we have
              </Small>
              <Rail products={one.related} />
            </>
          ) : null}
          <Button
            title={`Search for ${plainName(one.label)}`}
            onPress={() => onSearch(plainName(one.label))}
          />
        </>
      ) : (
        <>
          <Title style={styles.title}>Couldn’t tell what that is</Title>
          <Body style={styles.body}>
            Try again with the vegetable filling most of the frame, in good light.
          </Body>
        </>
      )}
    </Sheet>
  );
}

const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** A sideways row of product cards: the item first, then its lookalikes. */
function Rail({ products }) {
  if (!products.length) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.rail}
    >
      {products.map((p, i) => (
        <View key={p.id} style={{ width: CARD_W }}>
          <ProductCard product={p} index={i} width={CARD_W} />
        </View>
      ))}
    </ScrollView>
  );
}

const CARD_W = 156;

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  badge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.leafSoft,
  },
  by: { marginLeft: 'auto', fontSize: 11, letterSpacing: 0.3, opacity: 0.7 },
  title: { marginBottom: 14 },
  body: { marginBottom: 18, color: colors.ink2 },
  card: { borderRadius: radius?.md ?? 16, overflow: 'hidden' },
  or: { marginTop: 22, marginBottom: 10 },
  section: { marginBottom: 18 },
  sectionHead: { fontWeight: '600', marginBottom: 8 },
  note: { marginTop: -4, marginBottom: 8 },
  rail: { gap: 10, paddingRight: 4, paddingBottom: 4 },
});
