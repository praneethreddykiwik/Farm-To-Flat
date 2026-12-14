import { farmShort } from '../lib/farm';
import { lightFor } from './FamilyHint';
import { selectHousehold } from '../features/household/householdSlice';
import React, { memo, useCallback, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { Glass, Money, Pressy, ProductImage, Small, Stepper, Text } from '../ui';
import { colors, motion, radius, stackAbove } from '../theme';
import { useCartLine } from '../hooks/useCart';
import { useDispatch, useSelector } from 'react-redux';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { productLabel, t } from '../lib/i18n';
import { DietMark } from './DietMark';
import { canFly, flyToBag } from '../lib/flyToBag';
import { unitSuffix } from '../lib/units';

// The same units as lib/units.js, as keys, for a reader in Hindi or Telugu. English uses
// unitSuffix itself, so the two can never disagree there.
const UNIT_KEY = {
  KG: 'shopSlashKg',
  BUNCH: 'shopSlashBunch',
  PIECE: 'shopSlashPiece',
  DOZEN: 'shopSlashDozen',
  PACK: 'shopSlashPack',
};

/**
 * Catalog tile. Photo (or botanical fallback), name with one alias, price per unit and a stepper
 * that lives on the card so a basket can be built without leaving the grid.
 * @param {{ product: any, index?: number, width?: number }} props
 */
function ProductCardBase({ product, index = 0, width }) {
  const router = useRouter();
  const { quantity, setQuantity } = useCartLine(product);
  const open = useCallback(
    () => router.push({ pathname: '/product/[id]', params: { id: product.id } }),
    [product.id, router],
  );
  const lang = useSelector(selectLanguage);
  const dispatch = useDispatch();
  const household = useSelector(selectHousehold);
  const label = productLabel(product, lang);
  // The romanised alias under the name. In English it is the local word for the produce; once the
  // name itself is already Telugu or Hindi it would just repeat, so show the English name instead —
  // which is the useful cross-reference in that direction.
  const alias =
    lang === 'en'
      ? product.aliases?.find(
          (a) => /^[a-z ]+$/i.test(a) && a.toLowerCase() !== product.name.toLowerCase(),
        )
      : label !== product.name
        ? product.name
        : null;
  // The server already refuses a sold-out product with 409 UNAVAILABLE, so nothing oversells — but
  // the card showed a live stepper regardless, so the shopper tapped Add and got an error instead
  // of simply seeing that it had run out.
  const soldOut = !!product.availability && product.availability !== 'AVAILABLE';

  // Adding sends the photo itself into the basket. It leaves from wherever the picture is on screen
  // at that moment, so it is measured on the tap rather than remembered from layout — the card may
  // have scrolled since. When a flight will bounce the basket on landing, the cart hook is told not
  // to bounce it again.
  const photo = useRef(/** @type {any} */ (null));
  const change = useCallback(
    (next) => {
      const adding = next > quantity;
      const flies = adding && canFly();
      if (flies)
        photo.current?.measureInWindow?.((x, y, w, h) => {
          if (w > 0 && h > 0)
            flyToBag({
              from: { x: x + w / 2, y: y + h / 2 },
              uri: product.image,
              blurhash: product.blurhash,
              tint: product.tint,
              name: label,
            });
        });
      setQuantity(next, { pulse: !flies });
      // The first time something goes in, if that amount looks light for the household, say so —
      // once. Tapping up from there is the shopper deciding, and is left alone.
      if (quantity === 0 && next > 0) {
        const light = lightFor(product, next, household, lang);
        if (light) dispatch(showToast({ title: light.title, message: light.message }));
      }
    },
    [dispatch, household, label, lang, product, quantity, setQuantity],
  );

  return (
    <Animated.View
      entering={FadeInDown.delay(Math.min(index, 8) * motion.stagger)
        .duration(380)
        .springify()
        .damping(18)}
      style={width ? { width, flexGrow: 0, flexShrink: 0 } : styles.wrap}
    >
      <Glass radius={radius.lg} blur={false} innerStyle={styles.inner}>
        <Pressy
          onPress={open}
          haptics="soft"
          scale={0.985}
          accessibilityLabel={`${label}, ${alias || ''}`}
        >
          {/* collapsable={false}: Android flattens a plain wrapper out of the native tree, and a
              view that is not there cannot be measured for the flight to start from. */}
          <View ref={photo} collapsable={false} style={styles.imageWrap}>
            <View style={styles.imageClip}>
              <ProductImage
                uri={product.image}
                blurhash={product.blurhash}
                tint={product.tint}
                name={label}
                radius={radius.md}
                recyclingKey={product.id}
              />
            </View>
            <DietMark diet={product.diet} size={15} style={styles.diet} />
            {product.variableWeight && !soldOut ? (
              <View style={styles.tag}>
                <Small style={{ fontSize: 10, color: colors.inkOnDark }}>
                  {t('shopWeighedTag', lang)}
                </Small>
              </View>
            ) : null}
            {soldOut ? (
              <View style={styles.soldOutVeil}>
                <View style={styles.soldOutPill}>
                  <Small style={{ fontSize: 10.5, color: colors.inkOnDark }}>
                    {t('shopSoldOutTag', lang)}
                  </Small>
                </View>
              </View>
            ) : null}
          </View>
          <View style={styles.meta}>
            <Text variant="bodyMedium" numberOfLines={1}>
              {label}
            </Text>
            {/* Join only the parts that exist. Concatenating "alias · " + farm left a dangling
                separator on every product with no farm recorded ("chepalu ·"), and an empty line
                when neither is set. */}
            <Small muted numberOfLines={1} style={{ marginTop: 1 }}>
              {[alias, farmShort(product.farm)].filter(Boolean).join(' · ')}
            </Small>
          </View>
        </Pressy>
        <View style={styles.footer}>
          <Text numberOfLines={1}>
            <Money paise={product.pricePaise} variant="price" />
            <Small muted>{` ${
              lang !== 'en' && UNIT_KEY[product.unit]
                ? t(UNIT_KEY[product.unit], lang)
                : unitSuffix(product.unit)
            }`}</Small>
          </Text>
          <View style={styles.stepperRow}>
            {soldOut ? (
              <View style={styles.soldOutNote}>
                <Small muted>{t('shopBackWhenPicked', lang)}</Small>
              </View>
            ) : (
              <Stepper
                value={quantity}
                increment={product.increment}
                unit={product.unit}
                max={product.dailyCap}
                onChange={change}
                size="sm"
              />
            )}
          </View>
        </View>
      </Glass>
    </Animated.View>
  );
}

export const ProductCard = memo(ProductCardBase);

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  inner: { padding: 10 },
  // Two separate things have to be true, and getting one without the other breaks the card.
  //
  // CLIPPING: `overflow: hidden` keeps the WEIGHED pill and the sold-out veil inside the photo.
  // Without it the veil — an absolute fill of a box slightly taller than the image — hangs below the
  // picture and its centred SOLD OUT pill lands on top of the product name. That is the overlap that
  // was reported.
  //
  // STACKING, and it takes both halves. On Android siblings are painted in ELEVATION order, not
  // document order, so the photo covered the overlays and a sold-out product showed no veil and no
  // pill — hence the explicit elevation on each overlay below. But an elevated child of a view with
  // overflow:hidden is dropped by the parent's clip, so putting the clip HERE made the veil vanish
  // all over again. The clip therefore wraps the photo alone; the overlays sit outside it, in a
  // parent that never clips, and round their own corners to match.
  //
  // And the elevation must cast no shadow: `stackAbove()` keeps the paint order and hides it. Under
  // the see-through veil the shadow showed as a pale square box inset in every sold-out photo.
  imageWrap: {
    aspectRatio: 1,
    width: '100%',
    position: 'relative',
  },
  // In flow, filling the wrapper — not an absolute fill. Absolute takes it out of flow, which left
  // imageWrap with no in-flow child to size against, and the veil then filled a box that no longer
  // matched the picture.
  imageClip: {
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    borderRadius: radius.md,
  },
  // Top-right, so it never collides with the WEIGHED tag on the left. Elevated for the same Android
  // paint-order reason as the overlays below.
  diet: { position: 'absolute', top: 8, right: 8, ...stackAbove(2) },
  tag: {
    position: 'absolute',
    top: 8,
    left: 8,
    // Never wider than the image it sits on, so a long label stays on the photo instead of
    // spilling across the text below.
    maxWidth: '90%',
    ...stackAbove(2),
    backgroundColor: colors.glassDark,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  soldOutVeil: {
    // Spelled out rather than spread from StyleSheet.absoluteFillObject: the veil was laying out in
    // flow, below the photo, which is what pushed its centred pill down onto the product name.
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(243,245,239,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    // Matches the photo's own corners, so the wash does not sit square over a rounded image.
    borderRadius: radius.md,
    // Android orders overlapping siblings by elevation, not by which is written last.
    ...stackAbove(2),
  },
  soldOutPill: {
    backgroundColor: colors.glassDark,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
  },
  soldOutNote: { paddingVertical: 6 },
  meta: { paddingTop: 10, paddingHorizontal: 2 },
  footer: { paddingTop: 10, paddingHorizontal: 2, gap: 8 },
  // "₹160 /" with the "kg" gone. The row used to be a flex View holding the price and the unit as
  // two children; on Android, when the card's fixed width left the second child short of room, the
  // Text was truncated at the glyph rather than the flex item wrapping — so flexWrap never helped,
  // and the tester kept seeing a bare slash. Nesting both in ONE Text makes it a single text run:
  // one measurement, no negotiation between siblings, and the unit cannot be cut off mid-word.
  stepperRow: { alignSelf: 'flex-start' },
});
