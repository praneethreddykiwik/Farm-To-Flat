import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSelector } from 'react-redux';
import { UsersRound } from 'lucide-react-native';
import { Glass, Pressy, Small, Text } from '../ui';
import { useCartLine } from '../hooks/useCart';
import { haptic } from '../lib/haptics';
import { householdLabel } from '../lib/household';
import { colors, radius } from '../theme';
import { formatQty } from '../ui/Stepper';
import { headcount, topUpTo } from '../lib/household';
import { selectHousehold } from '../features/household/householdSlice';
import { selectLanguage } from '../features/ui/uiSlice';
import { productLabel, t } from '../lib/i18n';

/**
 * "2 adults, 1 child" in the reader's language. English is householdLabel's own wording.
 * @param {any} h @param {string} [lang]
 */
export function householdWords(h, lang = 'en') {
  if (!h || !lang || lang === 'en') return householdLabel(h);
  const a = t(h.adults === 1 ? 'shopAdultOne' : 'shopAdultMany', lang, { n: h.adults });
  if (!h.children) return a;
  return `${a}, ${t(h.children === 1 ? 'shopChildOne' : 'shopChildMany', lang, { n: h.children })}`;
}

/**
 * Under a basket line whose quantity looks light for the household: what one meal usually takes,
 * and one tap to make it that. Says nothing when the quantity is enough, when no household has been
 * entered, or for things nobody buys by the head (herbs).
 *
 * @param {{ product: any, quantity: number, onTopUp: (q: number) => void }} props
 */
export function FamilyHint({ product, quantity, onTopUp }) {
  const household = useSelector(selectHousehold);
  const lang = useSelector(selectLanguage);
  const need = product ? topUpTo(product, quantity, household) : null;
  if (!need) return null;
  return (
    <Pressy
      onPress={() => onTopUp(need)}
      haptics="soft"
      scale={0.98}
      style={styles.hint}
      accessibilityLabel={t('shopLightForA11y', lang, {
        n: headcount(household),
        qty: formatQty(need, product.unit, lang),
      })}
    >
      <UsersRound size={13} color={colors.leafDeep} strokeWidth={2.2} />
      <Small color={colors.leafDeep} style={styles.text} numberOfLines={2}>
        {t('shopLightFor', lang, { n: headcount(household) })}{' '}
        <Small color={colors.leafDeep} style={styles.strong}>
          {t('shopMakeItLower', lang, { qty: formatQty(need, product.unit, lang) })}
        </Small>
      </Small>
    </Pressy>
  );
}

/** The words used in the toast when something is first added in a quantity that looks light. */
export function lightFor(product, quantity, household, lang = 'en') {
  const need = topUpTo(product, quantity, household);
  if (!need) return null;
  return {
    need,
    title: t('shopLightTitle', lang, { n: headcount(household) }),
    message: t('shopLightMessage', lang, {
      qty: formatQty(quantity, product.unit, lang),
      name: productLabel(product, lang),
      need: formatQty(need, product.unit, lang),
    }),
  };
}

/**
 * At checkout: the lines that look light for the household, together, with one tap each to top up.
 * Shown only when there is something to say — a basket that covers the family shows nothing.
 *
 * @param {{ items: any[], byId: Map<string, any>, style?: any }} props  cart lines and the catalogue
 */
export function FamilyCheck({ items, byId, style }) {
  const household = useSelector(selectHousehold);
  const lang = useSelector(selectLanguage);
  if (!household) return null;
  const light = (items || [])
    .map((it) => ({ it, product: byId.get(it.productId) }))
    .filter((x) => x.product && topUpTo(x.product, Number(x.it.quantity), household));
  if (!light.length) return null;
  return (
    <View style={style}>
      <Glass radius={radius.lg} innerStyle={styles.check}>
        <View style={styles.checkHead}>
          <View style={styles.checkIcon}>
            <UsersRound size={17} color={colors.leafDeep} strokeWidth={2.2} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium">{t('shopEnoughForEveryone', lang)}</Text>
            <Small muted>
              {t(light.length === 1 ? 'shopLooksLightOne' : 'shopLooksLightMany', lang, {
                household: householdWords(household, lang),
              })}
            </Small>
          </View>
        </View>
        {light.map(({ it, product }) => (
          <CheckRow key={it.id} product={product} />
        ))}
      </Glass>
    </View>
  );
}

function CheckRow({ product }) {
  const household = useSelector(selectHousehold);
  const lang = useSelector(selectLanguage);
  const { quantity, setQuantity } = useCartLine(product);
  const need = topUpTo(product, quantity, household);
  if (!need) return null;
  return (
    <View style={styles.checkRow}>
      <View style={{ flex: 1 }}>
        <Text variant="smallMedium" numberOfLines={1}>
          {productLabel(product, lang)}
        </Text>
        <Small muted>
          {t('shopNowAboutCovers', lang, {
            qty: formatQty(quantity, product.unit, lang),
            need: formatQty(need, product.unit, lang),
          })}
        </Small>
      </View>
      <Pressy
        onPress={() => {
          haptic.success();
          setQuantity(need);
        }}
        haptics="none"
        scale={0.95}
        style={styles.checkBtn}
        accessibilityLabel={t('shopMakeNameA11y', lang, {
          name: productLabel(product, lang),
          qty: formatQty(need, product.unit, lang),
        })}
      >
        <Small color={colors.inkOnDark} style={{ fontSize: 12.5 }}>
          {t('shopMakeIt', lang, { qty: formatQty(need, product.unit, lang) })}
        </Small>
      </Pressy>
    </View>
  );
}

const styles = StyleSheet.create({
  hint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(191,233,208,0.55)',
    maxWidth: 240,
  },
  check: { padding: 14 },
  checkHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  checkIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(191,233,208,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  checkBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.night,
  },
  text: { fontSize: 12, flexShrink: 1 },
  strong: { fontSize: 12, textDecorationLine: 'underline' },
});
