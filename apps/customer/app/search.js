import React, { useEffect, useMemo, useState } from 'react';
import { Dimensions, Keyboard, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlashList } from '@shopify/flash-list';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, SearchX } from 'lucide-react-native';
import { useSelector } from 'react-redux';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ambient, Chip, Display, EmptyState, Glass, Label, Pressy, Small } from '../src/ui';
import { LensResult } from '../src/components/LensResult';
import { SearchBar } from '../src/components/SearchBar';
import { ProductCard } from '../src/components/ProductCard';
import { CartBar } from '../src/components/CartBar';
import { DietToggle } from '../src/components/DietToggle';
import { useGetCatalogQuery, useLazySearchCatalogQuery } from '../src/api/api';
import { filterByDiet, selectDietPref, selectLanguage } from '../src/features/ui/uiSlice';
import { goBack } from '../src/lib/goBack';
import { t } from '../src/lib/i18n';
import { colors, radius } from '../src/theme';

const GUTTER = 20;
const GAP = 12;
const CARD_W = (Dimensions.get('window').width - GUTTER * 2 - GAP) / 2;
const SUGGESTIONS = [
  'tamata',
  'karela',
  'palak',
  'kothimeera',
  'bendakaya',
  'sorakaya',
  'chicken',
  'eggs',
];

export default function Search() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  // Voice ("search for mushrooms") opens this screen with the words already in the box.
  const { q: spoken } = useLocalSearchParams();
  const [q, setQ] = useState(typeof spoken === 'string' ? spoken : '');
  // What the lens last saw. Shown as a sheet over the results until dismissed.
  const [lens, setLens] = useState(null);
  const [trigger, result] = useLazySearchCatalogQuery();
  const catalog = useGetCatalogQuery();
  const dietPref = useSelector(selectDietPref);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return undefined;
    const timer = setTimeout(() => trigger(term), 220);
    return () => clearTimeout(timer);
  }, [q, trigger]);

  const active = q.trim().length >= 2;
  const products = useMemo(
    () => filterByDiet(active ? result.data?.products || [] : [], dietPref),
    [active, result.data, dietPref],
  );
  const popular = useMemo(
    () => filterByDiet(catalog.data?.products || [], dietPref).slice(0, 12),
    [catalog.data, dietPref],
  );

  return (
    <View style={styles.root}>
      <Ambient />
      <View style={{ paddingTop: insets.top + 12, paddingHorizontal: GUTTER }}>
        <View style={styles.header}>
          <Pressy
            onPress={() => {
              Keyboard.dismiss();
              goBack(router);
            }}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          <Display>{t('shopFindAnything', lang)}</Display>
        </View>
        <Small muted style={{ marginTop: 4 }}>
          {t('shopSearchSub', lang)}
        </Small>
        <SearchBar
          value={q}
          onChangeText={setQ}
          placeholder={t('shopSearchHint', lang)}
          autoFocus
          lens
          onLensResult={setLens}
          style={{ marginTop: 16 }}
          onSubmit={Keyboard.dismiss}
        />
        <DietToggle style={{ marginTop: 14 }} />
      </View>

      {!active ? (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: GUTTER, paddingTop: 20, paddingBottom: 200 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          <Animated.View entering={FadeIn.duration(240)}>
            <Label>{t('shopTry', lang)}</Label>
            <View style={styles.chips}>
              {SUGGESTIONS.map((s) => (
                <Chip key={s} label={s} onPress={() => setQ(s)} />
              ))}
            </View>
            <Label style={{ marginTop: 24 }}>{t('shopPopular', lang)}</Label>
            <View style={styles.grid}>
              {popular.map((p, i) => (
                <ProductCard key={p.id} product={p} index={i} width={CARD_W} />
              ))}
            </View>
          </Animated.View>
        </ScrollView>
      ) : result.isFetching && !result.data ? (
        <Small muted center style={{ marginTop: 40 }}>
          {t('shopSearching', lang)}
        </Small>
      ) : products.length === 0 ? (
        <EmptyState
          icon={<SearchX size={28} color={colors.ink2} />}
          title={t('shopNothingFor', lang, { q: q.trim() })}
          message={t('shopNothingForBody', lang)}
        />
      ) : (
        <FlashList
          data={products}
          keyExtractor={(p) => p.id}
          numColumns={2}
          renderItem={({ item, index }) => (
            // Centred in its column: see the same grid in (tabs)/index.js.
            <View style={{ alignItems: 'center' }}>
              <ProductCard product={item} index={index} width={CARD_W} />
            </View>
          )}
          contentContainerStyle={{
            paddingTop: 16,
            paddingBottom: 200,
            paddingHorizontal: GUTTER - GAP / 2,
          }}
          ItemSeparatorComponent={() => <View style={{ height: GAP }} />}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListHeaderComponent={
            <Animated.View
              entering={FadeInDown.duration(240)}
              style={{ paddingHorizontal: GAP / 2, paddingBottom: 10 }}
            >
              <Small muted>
                {t(products.length === 1 ? 'shopMatchOne' : 'shopMatchMany', lang, {
                  n: products.length,
                })}
              </Small>
            </Animated.View>
          }
        />
      )}
      {/* No tab bar on this screen, so no room left for one under the bar (tracker row 154). */}
      <CartBar bottom={Math.max(insets.bottom, 12) + 8} />
      <LensResult
        result={lens}
        onClose={() => setLens(null)}
        onSearch={(term) => {
          setLens(null);
          setQ(term);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP, marginTop: 10 },
});
