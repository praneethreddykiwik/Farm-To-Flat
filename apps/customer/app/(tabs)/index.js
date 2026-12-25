import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Dimensions, RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlashList } from '@shopify/flash-list';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSelector } from 'react-redux';
import { Ambient, Glass, Skeleton, Small } from '../../src/ui';
import { HomeHeader } from '../../src/components/HomeHeader';
import { SearchBar } from '../../src/components/SearchBar';
import { VoiceOrb } from '../../src/components/VoiceOrb';
import { voiceSupported } from '../../src/lib/voice';
import { CategoryChips } from '../../src/components/CategoryChips';
import { HarvestBanner } from '../../src/components/HarvestBanner';
import { ConfirmBanner } from '../../src/components/ConfirmBanner';
import { HomeNudges } from '../../src/components/HomeNudges';
import { SecondOfferBanner, SecondOfferPopup } from '../../src/components/SecondOffer';
import { TomorrowBasketCard } from '../../src/components/TomorrowBasket';
import { PlannerNudge } from '../../src/components/PlannerNudge';
import { LeaderboardHomeCard } from '../../src/components/LeaderboardHomeCard';
import { StandingOrderHomeCard } from '../../src/components/StandingOrderHomeCard';
import { MicrogreensBanner } from '../../src/components/MicrogreensBanner';
import { LiveOrderCard } from '../../src/components/LiveOrderCard';
import { ProductCard } from '../../src/components/ProductCard';
import { SectionHeader } from '../../src/components/SectionHeader';
import { HouseholdPrompt } from '../../src/components/HouseholdPrompt';
import { CartBar } from '../../src/components/CartBar';
import { DietToggle } from '../../src/components/DietToggle';
import { SeasonalRail } from '../../src/components/SeasonalRail';
import { LanguageRail } from '../../src/components/LanguageRail';
import { LensResult } from '../../src/components/LensResult';
import { useSlowHint, WAKING_MESSAGE } from '../../src/hooks/useSlowHint';
import { useDeferredMount } from '../../src/hooks/useDeferredMount';
import { useGetCatalogQuery, useGetMeQuery, useGetWindowsQuery } from '../../src/api/api';
import { selectCustomer } from '../../src/features/auth/authSlice';
import { filterByDiet, selectDietPref, selectLanguage } from '../../src/features/ui/uiSlice';
import { t, tMsg } from '../../src/lib/i18n';
import { colors, radius } from '../../src/theme';
import { KV_KEYS, kv } from '../../src/lib/kv';

const AnimatedFlashList = Animated.createAnimatedComponent(FlashList);
const GUTTER = 20;
const GAP = 12;
// The big cards at the top (order on its way, the harvest banner, the nudges) run nearly edge to
// edge: 20 pt from the screen. The list already pads GUTTER - GAP/2 (14 pt) on each side, so they
// add the remaining 6 pt. Before this they sat 34 pt in and the sides looked empty.
const CARD_INSET = 6;
const COLS = 2;
const CARD_W = (Dimensions.get('window').width - GUTTER * 2 - GAP) / COLS;

export default function Home() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const customer = useSelector(selectCustomer);
  const lang = useSelector(selectLanguage);
  const me = useGetMeQuery();
  const catalog = useGetCatalogQuery();
  // First open after the service has slept can take ~50s on Render's free tier; say so.
  const catalogSlow = useSlowHint(catalog.isLoading);
  const windows = useGetWindowsQuery({}, { refetchOnMountOrArgChange: true, refetchOnFocus: true });
  const [category, setCategory] = useState(null);
  // What the lens last identified. Shown as a sheet over the home screen until dismissed.
  const [lens, setLens] = useState(null);
  const dietPref = useSelector(selectDietPref);
  const listRef = useRef(null);
  const catalogY = useRef(600); // content offset where the catalog grid starts; measured below
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });

  const cached = useMemo(() => kv.getJSON(KV_KEYS.catalog), []);
  const data = catalog.data || cached;
  const categories = data?.categories || [];
  const products = useMemo(() => {
    const byDiet = filterByDiet(data?.products || [], dietPref);
    return category ? byDiet.filter((p) => p.categoryId === category) : byDiet;
  }, [data, category, dietPref]);
  // "In season now" rail — only on the unfiltered shop view, and respecting the veg/non-veg choice.
  const seasonal = useMemo(
    () =>
      filterByDiet(
        (data?.products || []).filter((p) => p.isSeasonal),
        dietPref,
      ),
    [data, dietPref],
  );
  const nextWindow = windows.data?.windows?.find((w) => w.isOpen) || null;

  // The header stacks a dozen cards, and a FlashList renders its ListHeaderComponent in full on the
  // first frame (it is not virtualised). Only the greeting, search and the live-order card are above
  // the fold; everything under them hydrates one frame later so the first paint — what the cold-open
  // hang timer measures — stays cheap. The user has not scrolled past the order card by then.
  const showRest = useDeferredMount();

  // Sticky glass search bar: fades in as the header scrolls away.
  // The sticky search bar is invisible until the header scrolls away; while invisible it must not
  // swallow touches, or drags that start under it never reach the list.
  const [stickyVisible, setStickyVisible] = useState(false);
  useAnimatedReaction(
    () => y.value > 130,
    (visible, prev) => {
      if (visible !== prev) runOnJS(setStickyVisible)(visible);
    },
  );
  // The drifting words stop once they have scrolled out of sight — see LanguageRail. Where that
  // happens is read from the strip's own place in the header (its bottom edge, below the list's
  // top padding), not guessed: the header above it is not the same height on every phone.
  const railEnd = useSharedValue(240);
  const onRailLayout = useCallback(
    (e) => {
      railEnd.value = 8 + e.nativeEvent.layout.y + e.nativeEvent.layout.height;
    },
    [railEnd],
  );
  const stickyStyle = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [120, 180], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(y.value, [120, 180], [-12, 0], Extrapolation.CLAMP) }],
  }));
  const headerStyle = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [0, 90], [1, 0], Extrapolation.CLAMP),
    transform: /** @type {any} */ ([
      { translateY: interpolate(y.value, [0, 120], [0, -24], Extrapolation.CLAMP) },
      { scale: interpolate(y.value, [0, 120], [1, 0.96], Extrapolation.CLAMP) },
    ]),
  }));

  const renderItem = useCallback(
    ({ item, index }) => (
      // Each column is one GAP wider than its card. Centred, that splits into half a gap on each
      // side: equal margins. Left to itself the card sat at the column's left edge, so the grid had
      // 14 pt on the left of the screen and 26 on the right (tracker 16 Dec 2026).
      <View style={{ alignItems: 'center' }}>
        <ProductCard product={item} index={index} width={CARD_W} />
      </View>
    ),
    [],
  );

  // "Build a basket" shows every product and scrolls the catalog grid up into view so shopping can
  // start straight away, instead of only resetting the (already default) category filter.
  const buildBasket = useCallback(() => {
    setCategory(null);
    // Scroll the catalog grid up into view. catalogY is measured from the header's onLayout, with a
    // sensible fallback, so it lands just below the sticky search bar on any screen size.
    const offset = Math.max(0, catalogY.current - insets.top - 56);
    listRef.current?.scrollToOffset?.({ offset, animated: true });
  }, [insets.top]);

  const header = (
    <View>
      <Animated.View style={headerStyle}>
        <HomeHeader name={customer?.name} address={me.data?.defaultAddress} />
        {/* The field searches (type, or the AI camera); the round button beside it talks to the whole app. */}
        <View style={[styles.search, styles.searchRow]}>
          <SearchBar
            onPress={() => router.push('/search')}
            editable={false}
            placeholder={t('shopSearchHintShort', lang)}
            lens
            onLensResult={setLens}
            style={styles.searchField}
          />
          {voiceSupported ? <VoiceOrb size={50} /> : null}
        </View>
      </Animated.View>
      {/* The three languages we serve, drifting past. It is the cue that a Telugu or Hindi reader
          can switch — sitting where they are already looking rather than buried in a setting. */}
      <View onLayout={onRailLayout}>
        <LanguageRail scrollY={y} endY={railEnd} />
      </View>
      {/* An order on its way outranks everything else on this screen: it is the one thing the
          customer is actually waiting for — so it, and the greeting above it, paint on the first
          frame. The rest waits for showRest (see useDeferredMount above). */}
      <LiveOrderCard style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
      {showRest ? (
        <>
          <ConfirmBanner style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
          <PlannerNudge style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
          {/* Rapture7 rows 9 and 10: the second-order offer's countdown and tomorrow's basket. */}
          <SecondOfferBanner style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
          <TomorrowBasketCard style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
          <StandingOrderHomeCard style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
          <HomeNudges nextWindow={nextWindow} />
          <LeaderboardHomeCard style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
          <MicrogreensBanner style={{ paddingHorizontal: CARD_INSET, marginBottom: 12 }} />
          <View style={{ marginTop: 4 }}>
            <HarvestBanner nextWindow={nextWindow} onPress={buildBasket} />
          </View>
          {!category ? <SeasonalRail products={seasonal} /> : null}
        </>
      ) : null}
      <View
        onLayout={(e) => {
          catalogY.current = e.nativeEvent.layout.y;
        }}
      >
        <SectionHeader
          eyebrow={t('shopFromTheField', lang)}
          title={t('shopTodaysCatalog', lang)}
          action={{ label: t('shopSearch', lang), onPress: () => router.push('/search') }}
        />
      </View>
      <View style={styles.dietRow}>
        <DietToggle />
      </View>
      <CategoryChips categories={categories} selected={category} onSelect={setCategory} />
      <View style={{ height: 8 }} />
    </View>
  );

  return (
    <View style={styles.root}>
      <Ambient />
      {catalog.isLoading && !data ? (
        <View style={[styles.skeleton, { paddingTop: insets.top + 12 }]}>
          {catalogSlow ? (
            <Small muted center style={{ marginBottom: 16 }}>
              {tMsg(WAKING_MESSAGE, lang)}
            </Small>
          ) : null}
          <Skeleton height={28} width={180} />
          <Skeleton height={50} radius={radius.pill} style={{ marginTop: 20 }} />
          <Skeleton height={176} radius={radius.xl} style={{ marginTop: 20 }} />
          <View style={{ flexDirection: 'row', gap: GAP, marginTop: 20 }}>
            <Skeleton height={230} width={CARD_W} radius={radius.lg} />
            <Skeleton height={230} width={CARD_W} radius={radius.lg} />
          </View>
        </View>
      ) : (
        <AnimatedFlashList
          ref={listRef}
          data={products}
          renderItem={/** @type {any} */ (renderItem)}
          keyExtractor={(p) => /** @type {any} */ (p).id}
          numColumns={COLS}
          onScroll={onScroll}
          scrollEventThrottle={16}
          ListHeaderComponent={header}
          ListEmptyComponent={
            <Small muted center style={{ paddingVertical: 40 }}>
              {t('shopNothingInCategory', lang)}
            </Small>
          }
          contentContainerStyle={{
            paddingTop: insets.top + 8,
            paddingBottom: 200,
            paddingHorizontal: GUTTER - GAP / 2,
          }}
          ItemSeparatorComponent={() => <View style={{ height: GAP }} />}
          showsVerticalScrollIndicator={false}
          removeClippedSubviews
          drawDistance={600}
          refreshControl={
            <RefreshControl
              refreshing={catalog.isFetching && !!data}
              onRefresh={catalog.refetch}
              tintColor={colors.leaf}
            />
          }
          extraData={`${category}|${dietPref}`}
        />
      )}
      {/* The status-bar band is drawn once, app-wide (app/_layout.js), as frosted glass. */}
      <Animated.View
        pointerEvents={stickyVisible ? 'box-none' : 'none'}
        style={[styles.sticky, { top: insets.top + 6 }, stickyStyle]}
      >
        <View style={styles.searchRow}>
          <Glass radius={radius.pill} innerStyle={{ padding: 0 }} style={styles.searchField}>
            <SearchBar
              onPress={() => router.push('/search')}
              editable={false}
              placeholder={t('shopSearchHintShort', lang)}
              lens
              onLensResult={setLens}
            />
          </Glass>
          {voiceSupported ? <VoiceOrb size={50} /> : null}
        </View>
      </Animated.View>
      <CartBar />
      <HouseholdPrompt />
      <SecondOfferPopup />
      <LensResult
        result={lens}
        onClose={() => setLens(null)}
        onSearch={(term) => {
          setLens(null);
          router.push({ pathname: '/search', params: { q: term } });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  // Both ends line up with the cards below, which also keeps the field wide beside the voice
  // button. It used to reach further left than right (tracker 16 Dec 2026).
  search: { marginHorizontal: CARD_INSET, marginTop: 18, marginBottom: 16 },
  // Top-aligned, not centred: the search bar shows a line under itself ("Could not hear that…"),
  // which made the row taller and dropped the voice button below the field. Both are 50 tall.
  searchRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  searchField: { flex: 1 },
  dietRow: { paddingHorizontal: GUTTER, paddingBottom: 12 },
  sticky: { position: 'absolute', left: GUTTER, right: GUTTER },
  skeleton: { paddingHorizontal: GUTTER },
});
