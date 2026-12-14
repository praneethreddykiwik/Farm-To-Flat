import React, { useCallback, useMemo, useRef } from 'react';
import { Dimensions, PixelRatio, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { goBack } from '../../src/lib/goBack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Extrapolation,
  FadeInDown,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { ArrowLeft, Scale, ShoppingBag, Sprout } from 'lucide-react-native';
import {
  Glass,
  GlassPill,
  Label,
  Money,
  Pressy,
  ProductImage,
  EmptyState,
  Skeleton,
  Small,
  Stepper,
  Text,
  Title,
  VariableWeightNote,
} from '../../src/ui';
import { badgeLabel, badgeWidth } from '../../src/lib/countBadge';
import {
  useGetCartQuery,
  useGetCatalogQuery,
  useGetProductQuery,
  useGetSupportQuery,
} from '../../src/api/api';
import { selectHousehold } from '../../src/features/household/householdSlice';
import { householdLabel, weeklyQuantity } from '../../src/lib/household';
import { formatQty } from '../../src/ui/Stepper';
import { selectIsSignedIn } from '../../src/features/auth/authSlice';
import { farmShort } from '../../src/lib/farm';
import { useCartLine } from '../../src/hooks/useCart';
import { colors, fonts, radius, tintOf } from '../../src/theme';
import { useSelector } from 'react-redux';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { categoryLabel, productLabel, t } from '../../src/lib/i18n';
import { DietMark } from '../../src/components/DietMark';
import { ProductKnowledge } from '../../src/components/ProductKnowledge';
import { useBagBounce, useBagTarget } from '../../src/components/FlyToBag';
import { canFly, flyToBag } from '../../src/lib/flyToBag';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { track } from '../../src/lib/tracking';

const { width: W } = Dimensions.get('window');
const HERO = W * 1.05;
// The hero is a 3:2 photo cropped to fill a W x 1.05W area, so it is drawn ~1.6x the screen wide.
// Ask for that many device pixels (snapped up to the 1536 px originals) so it stays sharp.
const HERO_PX = PixelRatio.getPixelSizeForLayoutSize(HERO * 1.5);

// Keys, put into the reader's language where they are drawn.
const UNIT_SUFFIX = {
  KG: 'perKg',
  BUNCH: 'shopPerBunch',
  PIECE: 'shopPerPiece',
  DOZEN: 'shopPerDozen',
  PACK: 'shopPerPack',
};
const SOLD_BY = {
  KG: 'shopSoldByWeight',
  BUNCH: 'shopSoldByBunch',
  PIECE: 'shopSoldByPiece',
  DOZEN: 'shopSoldByDozen',
  PACK: 'shopSoldByPack',
};

/** "60 bunches", "1 kg", "12 pieces" — the daily limit in the words the product is sold in. */
const unitPlural = (unit, n, lang) => {
  const one = Number(n) === 1;
  if (unit === 'KG') return t('shopUnitKg', lang);
  if (unit === 'BUNCH') return t(one ? 'shopUnitBunchOne' : 'shopUnitBunchMany', lang);
  if (unit === 'PIECE') return t(one ? 'shopUnitPieceOne' : 'shopUnitPieceMany', lang);
  if (unit === 'DOZEN') return t('shopUnitDozen', lang);
  if (unit === 'PACK') return t(one ? 'shopUnitPackOne' : 'shopUnitPackMany', lang);
  return String(unit || '').toLowerCase();
};

export default function ProductDetail() {
  const { id } = useLocalSearchParams();
  // product_viewed (tracking brief, LATER): once per opening of this page.
  React.useEffect(() => {
    if (id) track('product_viewed', { product_id: String(id) });
  }, [id]);
  const lang = useSelector(selectLanguage);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const signedIn = useSelector(selectIsSignedIn);
  const { basketCount } = useGetCartQuery(undefined, {
    skip: !signedIn,
    selectFromResult: ({ data }) => ({ basketCount: data?.cart?.items?.length || 0 }),
  });
  const catalog = useGetCatalogQuery();
  const cachedProduct = useMemo(
    () => catalog.data?.products?.find((p) => p.id === id),
    [catalog.data, id],
  );
  const detail = useGetProductQuery(id, { skip: !!cachedProduct });
  const product = cachedProduct || detail.data?.product;
  const { quantity, setQuantity } = useCartLine(product || { id });
  // Row 30: "about how much a week" for this household. Only while the team has it switched on
  // and has set a figure for this product; the household size never leaves the phone.
  const household = useSelector(selectHousehold);
  const perAdultWeek = useGetSupportQuery().data?.features?.quantity?.weekly?.[String(id)];
  const weekly = product ? weeklyQuantity(product, perAdultWeek, household) : null;

  // Adding sends the photo up into the basket button in the bar. That button is the landing spot
  // only while this screen is the one on show; covered, it hands back to whatever is underneath.
  const focused = useScreenFocused();
  const [bagRef, bagLayout] = useBagTarget('product-page', 2, focused);
  const bagBounce = useBagBounce();
  const hero = useRef(/** @type {any} */ (null));
  const change = useCallback(
    (next) => {
      const flies = next > quantity && !!product && canFly();
      if (flies)
        hero.current?.measureInWindow?.((x, y, w, h) => {
          flyToBag({
            // From the middle of the photo — or, once it has scrolled away, from just under the bar.
            from: { x: x + w / 2, y: Math.max(y + h / 2, insets.top + 120) },
            uri: product.image,
            blurhash: product.blurhash,
            tint: product.tint,
            name: product.name,
            renderWidth: HERO_PX,
          });
        });
      setQuantity(next, { pulse: !flies });
    },
    [insets.top, product, quantity, setQuantity],
  );
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });
  // Parallax + zoom on the hero, sheet lifts over it.
  const heroStyle = useAnimatedStyle(() => ({
    transform: /** @type {any} */ ([
      {
        translateY: interpolate(
          y.value,
          [-HERO, 0, HERO],
          [-HERO / 2, 0, HERO * 0.35],
          Extrapolation.CLAMP,
        ),
      },
      { scale: interpolate(y.value, [-HERO, 0], [2, 1], Extrapolation.CLAMP) },
    ]),
  }));
  const titleBar = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [HERO - 160, HERO - 80], [0, 1], Extrapolation.CLAMP),
  }));
  // The small title in the bar used to fade in on the same curve as the bar itself, which put it
  // on screen while the big product name was still sliding underneath — two copies of the name,
  // one on top of the other. It now waits until the big one has gone under the bar. `nameEnd` is
  // the scroll offset of the bottom edge of the big name, measured, not guessed.
  const nameEnd = useSharedValue(HERO);
  const barHeight = insets.top + 6 + 44 + 8;
  const titleText = useAnimatedStyle(() => ({
    opacity: interpolate(
      y.value,
      [nameEnd.value - barHeight - 6, nameEnd.value - barHeight + 18],
      [0, 1],
      Extrapolation.CLAMP,
    ),
  }));

  // A link to something no longer in the shop (an old share, a removed product) used to sit on a
  // loading skeleton for ever. Once both the catalogue and the direct lookup have answered without
  // it, say so and offer the way back.
  const gone =
    !product && !catalog.isFetching && !detail.isFetching && (detail.isError || detail.isSuccess);
  if (gone) {
    return (
      <View style={[styles.root, { paddingTop: insets.top + 60, paddingHorizontal: 20 }]}>
        <EmptyState
          icon={<Sprout size={30} color={colors.ink2} />}
          title={t('shopGoneTitle', lang)}
          message={t('shopGoneBody', lang)}
          action={{ title: t('shopSeeTodaysList', lang), onPress: () => router.replace('/(tabs)') }}
        />
      </View>
    );
  }
  if (!product) {
    return (
      <View style={[styles.root, { paddingTop: insets.top + 60, paddingHorizontal: 20 }]}>
        <Skeleton height={HERO - 120} radius={radius.xl} />
        <Skeleton height={28} width={200} style={{ marginTop: 20 }} />
        <Skeleton height={18} width={120} style={{ marginTop: 10 }} />
      </View>
    );
  }
  const tint = tintOf(product.tint);
  const lineTotal = Math.round(Number(product.pricePaise) * quantity);
  const aliases = (product.aliases || []).slice(0, 4);
  // The card grid hides the Add button on a sold-out product, but this screen did not — so a
  // customer who opened Coriander after the operator marked it SOLD_OUT could still add it, and
  // only found out when the order was placed. Same rule in both places.
  const soldOut = !!product.availability && product.availability !== 'AVAILABLE';
  const label = productLabel(product, lang);

  return (
    <View style={styles.root}>
      <Animated.View ref={hero} collapsable={false} style={[styles.hero, heroStyle]}>
        {/* Without a recycling key expo-image keeps the PREVIOUS product's bitmap in this view when
            one detail screen replaces another — which is why opening Karela showed Banana. */}
        <ProductImage
          uri={product.image}
          blurhash={product.blurhash}
          tint={product.tint}
          name={label}
          radius={0}
          priority="high"
          renderWidth={HERO_PX}
          recyclingKey={product.id}
        />
        <LinearGradient
          colors={['rgba(11,21,16,0.35)', 'rgba(11,21,16,0)', 'rgba(243,245,239,0)', colors.canvas]}
          locations={[0, 0.3, 0.75, 1]}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>

      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 160 }}
        bounces
      >
        <View style={{ height: HERO - 90 }} />
        <Animated.View
          entering={FadeInDown.duration(420).springify().damping(18)}
          style={styles.sheetWrap}
        >
          <Glass radius={radius.xxl} innerStyle={styles.sheet}>
            <View style={styles.pills}>
              {/* The veg / non-veg declaration is mandatory on every food listing, eggs and meat
                  included — shape as well as colour, so it never relies on colour alone. */}
              <GlassPill>
                <DietMark diet={product.diet} size={14} />
                <Small color={colors.ink2} style={{ fontFamily: fonts.bodyMedium }}>
                  {t(product.diet === 'NONVEG' ? 'shopNonVegetarian' : 'shopVegetarian', lang)}
                </Small>
              </GlassPill>
              {/* A product added from the console may have no farm recorded; an empty pill with a
                  lone leaf icon looked like a rendering fault. */}
              {product.farm ? (
                <GlassPill>
                  <Sprout size={13} color={colors.leafDeep} />
                  <Small color={colors.leafDeep} style={{ fontFamily: fonts.bodyMedium }}>
                    {product.farm}
                  </Small>
                </GlassPill>
              ) : null}
              {product.variableWeight ? (
                <GlassPill>
                  <Scale size={13} color={colors.ink2} />
                  <Small color={colors.ink2} style={{ fontFamily: fonts.bodyMedium }}>
                    {t('shopWeighedAtPacking', lang)}
                  </Small>
                </GlassPill>
              ) : null}
            </View>
            <Text
              style={styles.name}
              onLayout={(e) => {
                // y is measured from the top of the sheet; the sheet starts HERO - 90 down the page.
                nameEnd.value = HERO - 90 + e.nativeEvent.layout.y + e.nativeEvent.layout.height;
              }}
            >
              {label}
            </Text>
            <View style={styles.aliasRow}>
              {aliases.map((a) => (
                <View key={a} style={[styles.alias, { backgroundColor: tint.bg }]}>
                  <Small color={tint.fg}>{a}</Small>
                </View>
              ))}
            </View>
            <View style={styles.priceRow}>
              <Money paise={product.pricePaise} variant="h1" />
              <Small muted style={{ marginBottom: 6 }}>
                {UNIT_SUFFIX[product.unit] ? t(UNIT_SUFFIX[product.unit], lang) : null}
                {product.unit === 'KG'
                  ? ` · ${t('shopStepsOf', lang, { g: Number(product.increment) * 1000 })}`
                  : ''}
              </Small>
            </View>

            <View style={styles.divider} />
            {/* States what WE do, and nothing about anyone else's produce: a line like "never sits in
                a cold room, never waxed" casts doubt on other food, which the FSS claims regulations
                (reg 10(5), 10(7)) do not allow. */}
            <Label>{t('shopHowItReachesYou', lang)}</Label>
            <Text variant="body" color={colors.ink2} style={{ marginTop: 6 }}>
              {product.chilled
                ? product.sourceLine
                  ? t('shopReachChilledFrom', lang, { farm: farmShort(product.sourceLine) })
                  : t('shopReachChilled', lang)
                : product.variableWeight
                  ? t('shopReachWeighed', lang)
                  : product.farm
                    ? // Not "harvested overnight": a source like Ooty cannot be, for Hyderabad. Say only what holds.
                      t('shopReachFarm', lang, { farm: farmShort(product.farm) })
                    : t('shopReachPlain', lang)}
            </Text>
            {product.variableWeight ? (
              <View style={{ marginTop: 6 }}>
                <VariableWeightNote />
              </View>
            ) : null}
            {weekly ? (
              <Small color={colors.leafDeep} style={{ marginTop: 8 }}>
                For your household ({householdLabel(household)}): about{' '}
                {formatQty(weekly, product.unit)} a week.
              </Small>
            ) : null}
            <ProductKnowledge productId={product.id} />
            <View style={styles.divider} />
            <View style={[styles.facts, { marginTop: 0 }]}>
              {[
                [t('shopFactCategory', lang), categoryLabel(product, lang)],
                [
                  t('shopFactSoldBy', lang),
                  SOLD_BY[product.unit]
                    ? t(SOLD_BY[product.unit], lang)
                    : product.unit.toLowerCase(),
                ],
                // "Daily cap" was our own word for it. What it means to a customer: we harvest only
                // so much of this a day, so it can run out.
                [
                  t('shopFactPerDay', lang),
                  t('shopUpTo', lang, {
                    n: product.dailyCap,
                    unit: unitPlural(product.unit, product.dailyCap, lang),
                  }),
                ],
              ].map(([k, v]) => (
                <View key={k} style={styles.fact}>
                  <Small muted>{k}</Small>
                  <Text variant="smallMedium">{v}</Text>
                </View>
              ))}
            </View>
          </Glass>
        </Animated.View>
      </Animated.ScrollView>

      {/* Top chrome */}
      <View pointerEvents="box-none" style={[styles.top, { paddingTop: insets.top + 6 }]}>
        {/* A solid bar, not glass. Frosted glass under a fading parent does not blur on iOS (the
            effect view gives up while its opacity is animating), so the page text ran, perfectly
            sharp, straight through the title. Same canvas as the status-bar scrim above it. */}
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.topFill, titleBar]}
        />
        <View style={styles.topRow}>
          <Pressy
            onPress={() => goBack(router)}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.inkOnDark} />
            </Glass>
          </Pressy>
          <Animated.View style={[{ flex: 1, alignItems: 'center' }, titleText]}>
            <Title numberOfLines={1}>{label}</Title>
          </Animated.View>
          <Pressy
            onPress={() => router.push('/cart')}
            haptics="select"
            accessibilityLabel={t('shopTabBasket', lang)}
          >
            <Animated.View ref={bagRef} onLayout={bagLayout} collapsable={false} style={bagBounce}>
              <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
                <ShoppingBag size={19} color={colors.inkOnDark} />
              </Glass>
              {/* How many lines are in the basket, so the button says what it opens. */}
              {basketCount > 0 ? (
                <View
                  style={[styles.bagCount, { width: badgeWidth(basketCount) }]}
                  pointerEvents="none"
                >
                  <Text
                    variant="micro"
                    color={colors.ink}
                    numberOfLines={1}
                    allowFontScaling={false}
                    style={styles.bagCountText}
                  >
                    {badgeLabel(basketCount)}
                  </Text>
                </View>
              ) : null}
            </Animated.View>
          </Pressy>
        </View>
      </View>

      {/* Bottom action bar */}
      <View pointerEvents="box-none" style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
        <Glass tone="dark" radius={radius.xl} liquid innerStyle={styles.bar}>
          <View style={{ flex: 1 }}>
            <Small color="rgba(243,245,239,0.65)">
              {t(soldOut ? 'soldOut' : quantity > 0 ? 'inBasket' : 'addToBasket', lang)}
            </Small>
            <Money
              paise={quantity > 0 ? lineTotal : product.pricePaise}
              animated
              color={soldOut ? 'rgba(243,245,239,0.45)' : colors.sprout}
              variant="h2"
            />
          </View>
          {soldOut ? (
            <GlassPill>
              <Small color="rgba(243,245,239,0.75)">{t('backTomorrow', lang)}</Small>
            </GlassPill>
          ) : (
            <Stepper
              value={quantity}
              increment={product.increment}
              unit={product.unit}
              max={product.dailyCap}
              onChange={change}
              tone="dark"
            />
          )}
        </Glass>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  hero: { position: 'absolute', top: 0, left: 0, right: 0, height: HERO },
  sheetWrap: { paddingHorizontal: 12 },
  sheet: { padding: 22 },
  pills: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  name: {
    fontFamily: fonts.display,
    fontSize: 34,
    lineHeight: 38,
    letterSpacing: -0.7,
    color: colors.ink,
    marginTop: 14,
  },
  aliasRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  alias: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
  priceRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 16 },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.hairline,
    marginVertical: 18,
  },
  facts: { flexDirection: 'row', marginTop: 18, gap: 10 },
  fact: { flex: 1, backgroundColor: 'rgba(255,255,255,0.5)', borderRadius: radius.md, padding: 12 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingBottom: 8 },
  topFill: {
    backgroundColor: colors.canvas,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  topRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 12 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  bagCount: {
    position: 'absolute',
    top: -4,
    right: -4,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.night,
  },
  bagCountText: { fontSize: 10, lineHeight: 13, textAlign: 'center', includeFontPadding: false },
  bottom: { position: 'absolute', left: 16, right: 16, bottom: 0 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
});
