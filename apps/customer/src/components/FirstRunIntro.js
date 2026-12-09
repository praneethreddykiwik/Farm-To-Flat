import React, { useState } from 'react';
import { Dimensions, StyleSheet, Text as RNText, View } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import Svg, { Circle, Path, Text as SvgText } from 'react-native-svg';
import { ArrowRight, Check } from 'lucide-react-native';
import { Pressy } from '../ui';
import { colors, fonts } from '../theme';
import { LANGUAGES, t } from '../lib/i18n';
import { selectLanguage, setLanguage } from '../features/ui/uiSlice';
import { BrandLockup } from './BrandMark';

/**
 * The first-launch introduction (owner's picks from the 9 Dec 2026 concepts C, D and E).
 *
 *   1. Your language first — the logo, the promise, and English / हिंदी / తెలుగు as big cards. The
 *      headline switches the moment a language is tapped, so the choice proves itself.
 *   2–4. The three-step story — tonight, first light, breakfast — one photo and one idea each.
 *   5. The overnight clock — a 24-hour dial showing when each step happens, and "Get started".
 *
 * Shown once per phone by BrandIntro, which remembers it. "Skip" on the story jumps to the clock,
 * so the last thing anyone sees before signing in is always the same one button.
 */

const { width: W, height: H } = Dimensions.get('window');
/** Smaller phones get smaller artwork rather than a cut-off button. */
const COMPACT = H < 720;

/**
 * Headline leading. Telugu and Devanagari hang marks well below the line (the subscript in ఆర్డర్,
 * ఒక్క), and iOS clips anything below the last line's box, so those scripts get taller lines and a
 * little room under the last one.
 */
const headline = (size, lang) =>
  lang === 'en'
    ? { fontSize: size, lineHeight: Math.round(size * 1.15) }
    : {
        fontSize: size,
        lineHeight: Math.round(size * 1.45),
        paddingBottom: Math.round(size * 0.3),
      };

const INK2 = '#3F4F45';
const INK3 = '#56655B';
const EVENING = colors.leafDeep;
const DAWN = '#E08A1E';
const MORNING = '#7FB23A';

const STEPS = [
  {
    n: 1,
    label: 'introStep1Label',
    title: 'introStep1Title',
    body: 'introStep1Body',
    photo: require('../../assets/intro/coriander.jpg'),
    bg: '#F3F5EF',
  },
  {
    n: 2,
    label: 'introStep2Label',
    title: 'introStep2Title',
    body: 'introStep2Body',
    photo: require('../../assets/intro/beetroot.jpg'),
    bg: '#F4EFE3',
  },
  {
    n: 3,
    label: 'introStep3Label',
    title: 'introStep3Title',
    body: 'introStep3Body',
    photo: require('../../assets/intro/tomato.jpg'),
    bg: '#EEF3E4',
  },
];

/** Plain text with the app's scaling cap, so a large system font cannot push the button off screen. */
function T({ style, children, ...rest }) {
  return (
    <RNText allowFontScaling maxFontSizeMultiplier={1.3} style={style} {...rest}>
      {children}
    </RNText>
  );
}

/** The dark pill button with the lime arrow, used on every step. */
function Cta({ title, onPress, wide = true }) {
  return (
    <Pressy
      haptics="tap"
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={[styles.cta, wide ? { alignSelf: 'stretch' } : { paddingHorizontal: 26 }]}
    >
      <T style={styles.ctaText}>{title}</T>
      <ArrowRight size={18} color={colors.sprout} strokeWidth={2.4} />
    </Pressy>
  );
}

/** @param {{ onDone: () => void }} props */
export function FirstRunIntro({ onDone }) {
  const insets = useSafeAreaInsets();
  const lang = useSelector(selectLanguage);
  const [step, setStep] = useState(0); // 0 language · 1–3 story · 4 clock
  const pad = { paddingTop: insets.top + (COMPACT ? 12 : 24), paddingBottom: insets.bottom + 20 };

  let body;
  if (step === 0) body = <LanguageStep lang={lang} onNext={() => setStep(1)} />;
  else if (step <= 3)
    body = (
      <StoryStep
        lang={lang}
        index={step - 1}
        onNext={() => setStep(step + 1)}
        onSkip={() => setStep(4)}
      />
    );
  else body = <ClockStep lang={lang} onDone={onDone} />;

  const bg = step >= 1 && step <= 3 ? STEPS[step - 1].bg : colors.canvas;
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: bg }]}>
      {/* The sign-in screen underneath asks for light status-bar text (it is a night scene); on
          this pale screen that left the clock invisible. Unmounting hands the bar back. */}
      <StatusBar style="dark" />
      <Animated.View key={step} entering={FadeIn.duration(320)} style={[styles.page, pad]}>
        {body}
      </Animated.View>
    </View>
  );
}

function LanguageStep({ lang, onNext }) {
  const dispatch = useDispatch();
  const mark = COMPACT ? 92 : 120;
  return (
    <>
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(205,245,106,0.38)', 'rgba(205,245,106,0)']}
        style={styles.glow}
      />
      <View style={{ alignItems: 'center' }}>
        <BrandLockup markSize={mark} wordWidth={mark * 1.75} />
      </View>
      <T
        style={[
          styles.h1,
          styles.center,
          {
            marginTop: COMPACT ? 16 : 26,
            ...headline(COMPACT ? 26 : 30, lang),
          },
        ]}
      >
        {t('introHeadline', lang)}
      </T>
      <T style={[styles.sub, styles.center]}>{t('introSub', lang)}</T>

      <T style={[styles.kicker, styles.center, { marginTop: COMPACT ? 16 : 26 }]}>
        {t('chooseLanguage', lang)}
      </T>
      <View accessibilityRole="radiogroup" style={{ marginTop: 10, gap: 10 }}>
        {LANGUAGES.map((l) => {
          const on = l.code === lang;
          return (
            <Pressy
              key={l.code}
              haptics="select"
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={l.label}
              onPress={() => dispatch(setLanguage(l.code))}
              style={[styles.langCard, on ? styles.langOn : styles.langOff]}
            >
              <View>
                <T style={styles.langNative}>{l.native}</T>
                <T style={styles.langLabel}>{l.label}</T>
              </View>
              <View style={[styles.radio, on && styles.radioOn]}>
                {on ? <Check size={14} color="#FFFFFF" strokeWidth={3} /> : null}
              </View>
            </Pressy>
          );
        })}
      </View>
      <View style={{ flex: 1 }} />
      <Cta title={t('continue', lang)} onPress={onNext} />
    </>
  );
}

function StoryStep({ lang, index, onNext, onSkip }) {
  const s = STEPS[index];
  const size = Math.min(W - 90, COMPACT ? 230 : 300);
  return (
    <>
      <View style={styles.topRow}>
        <BrandLockup markSize={30} wordWidth={0} />
        <Pressy haptics="tap" accessibilityRole="button" onPress={onSkip} style={styles.skip}>
          <T style={styles.skipText}>{t('introSkip', lang)}</T>
        </Pressy>
      </View>
      <Animated.View
        entering={FadeInDown.duration(420)}
        style={[
          styles.photo,
          { width: size, height: size, borderRadius: size / 2, marginTop: COMPACT ? 8 : 20 },
        ]}
      >
        <Image
          source={s.photo}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          accessible={false}
        />
      </Animated.View>
      <T style={[styles.kicker, { marginTop: COMPACT ? 20 : 34, letterSpacing: 1.2 }]}>
        {t('introStepOf', lang, { n: s.n })} · {t(s.label, lang)}
      </T>
      <T style={[styles.h1, { marginTop: 8, ...headline(34, lang) }]} accessibilityRole="header">
        {t(s.title, lang)}
      </T>
      <T style={styles.sub}>{t(s.body, lang)}</T>
      <View style={{ flex: 1 }} />
      <View style={styles.storyFoot}>
        <View style={styles.dots} accessibilityLabel={t('introStepOf', lang, { n: s.n })}>
          {STEPS.map((x, k) => (
            <View key={x.n} style={[styles.dot, k === index ? styles.dotOn : null]} />
          ))}
        </View>
        <Cta title={t('introNext', lang)} onPress={onNext} wide={false} />
      </View>
    </>
  );
}

/** A point on the dial for an hour of the day (midnight at the top, clockwise). */
const at = (hour, r, c) => {
  const a = ((hour / 24) * 360 - 90) * (Math.PI / 180);
  return [c + r * Math.cos(a), c + r * Math.sin(a)];
};
const arc = (from, to, r, c) => {
  const [x1, y1] = at(from, r, c);
  const [x2, y2] = at(to, r, c);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
};

function ClockStep({ lang, onDone }) {
  const size = Math.min(W - 90, COMPACT ? 230 : 300);
  const c = size / 2;
  const r = c - 30;
  const stroke = Math.round(size * 0.06);
  const label = (hour, text, anchor, dx = 0) => {
    const [x, y] = at(hour, r - stroke - 12, c);
    return (
      <SvgText
        x={x + dx}
        y={y + 4}
        fontSize="11"
        fill={INK3}
        textAnchor={anchor}
        fontFamily={fonts.body}
      >
        {text}
      </SvgText>
    );
  };
  const cards = [
    [EVENING, 'introEvening', 'introYouOrder'],
    [DAWN, 'introFirstLight', 'introFarmersPick'],
    [MORNING, 'introBreakfast', 'introAtYourDoor'],
  ];
  return (
    <>
      <View style={{ alignSelf: 'flex-start' }}>
        <BrandLockup markSize={COMPACT ? 40 : 50} wordWidth={COMPACT ? 80 : 96} />
      </View>
      <T
        style={[
          styles.h1,
          {
            marginTop: COMPACT ? 12 : 20,
            ...headline(COMPACT ? 28 : 32, lang),
          },
        ]}
        accessibilityRole="header"
      >
        {t('introClockTitle', lang)}
      </T>
      <Animated.View
        entering={FadeInDown.duration(420)}
        style={{ alignSelf: 'center', marginTop: COMPACT ? 8 : 18, width: size, height: size }}
      >
        <Svg
          width={size}
          height={size}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Circle cx={c} cy={c} r={r} fill="none" stroke="#DDE5D3" strokeWidth={stroke} />
          <Path
            d={arc(17, 21, r, c)}
            fill="none"
            stroke={EVENING}
            strokeWidth={stroke}
            strokeLinecap="round"
          />
          <Path
            // Harvest runs overnight, 10 PM to 5 AM (hours past 24 wrap), not at dawn: "harvested at
            // dawn" is off the copy list (Rapture7 positioning, WP-5). Packing fills 5 to 7.
            d={arc(22, 29, r, c)}
            fill="none"
            stroke={DAWN}
            strokeWidth={stroke}
            strokeLinecap="round"
          />
          <Path
            d={arc(7, 11, r, c)}
            fill="none"
            stroke={MORNING}
            strokeWidth={stroke}
            strokeLinecap="round"
          />
          {label(0, '12 AM', 'middle')}
          {label(6, '6 AM', 'end')}
          {label(12, '12 PM', 'middle')}
          {label(18, '6 PM', 'start')}
        </Svg>
        <View
          style={[StyleSheet.absoluteFill, styles.center, { justifyContent: 'center' }]}
          pointerEvents="none"
        >
          <BrandLockup markSize={size * 0.2} wordWidth={0} />
          {/* A set width: Android measures shrink-to-fit text with the Latin font
              but draws Hindi/Telugu with a wider fallback, which wrapped and
              clipped the second line. */}
          <T
            style={[
              styles.clockCenter,
              { width: size * 0.55 },
              lang !== 'en' && { lineHeight: 30 },
            ]}
          >
            {t('introClockCenter', lang)}
          </T>
          <T
            numberOfLines={2}
            style={[styles.clockSub, { width: size * 0.5 }, lang !== 'en' && { lineHeight: 18 }]}
          >
            {t('introClockCenterSub', lang)}
          </T>
        </View>
      </Animated.View>
      <View style={[styles.cards, { marginTop: COMPACT ? 12 : 22 }]}>
        {cards.map(([tint, head, line]) => (
          <View key={head} style={styles.card}>
            <View style={[styles.cardBar, { backgroundColor: tint }]} />
            <T style={styles.cardHead}>{t(head, lang)}</T>
            <T style={styles.cardLine}>{t(line, lang)}</T>
          </View>
        ))}
      </View>
      <View style={{ flex: 1 }} />
      <Cta title={t('introGetStarted', lang)} onPress={onDone} />
      <T style={[styles.footer, styles.center]}>{t('introFooter', lang)}</T>
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: 24 },
  center: { textAlign: 'center', alignItems: 'center' },
  glow: { position: 'absolute', left: -60, right: -60, top: -40, height: 360 },
  h1: {
    fontFamily: fonts.display,
    fontSize: 34,
    lineHeight: 40,
    letterSpacing: -0.6,
    color: colors.ink,
  },
  sub: { marginTop: 10, fontFamily: fonts.body, fontSize: 15, lineHeight: 22, color: INK2 },
  kicker: { fontFamily: fonts.bodySemi, fontSize: 13, lineHeight: 18, color: colors.leafDeep },
  cta: {
    height: 56,
    borderRadius: 999,
    backgroundColor: colors.ink,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  ctaText: { fontFamily: fonts.bodySemi, fontSize: 16, color: colors.inkOnDark },
  langCard: {
    minHeight: 60,
    borderRadius: 18,
    borderWidth: 2,
    paddingHorizontal: 18,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  langOn: { backgroundColor: '#FFFFFF', borderColor: colors.leafDeep },
  langOff: { backgroundColor: 'rgba(255,255,255,0.55)', borderColor: 'rgba(14,27,20,0.12)' },
  langNative: { fontFamily: fonts.bodySemi, fontSize: 18, lineHeight: 26, color: colors.ink },
  langLabel: { fontFamily: fonts.body, fontSize: 12, lineHeight: 16, color: INK3 },
  radio: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: 'rgba(14,27,20,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { backgroundColor: colors.leafDeep, borderColor: colors.leafDeep },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  skip: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end' },
  skipText: { fontFamily: fonts.bodyMedium, fontSize: 14, color: INK2 },
  photo: {
    alignSelf: 'center',
    overflow: 'hidden',
    backgroundColor: '#E8EDE0',
    shadowColor: colors.ink,
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 18 },
    elevation: 8,
  },
  storyFoot: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  dots: { flex: 1, flexDirection: 'row', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: 'rgba(19,90,55,0.25)' },
  dotOn: { width: 28, backgroundColor: colors.leafDeep },
  clockCenter: {
    marginTop: 4,
    fontFamily: fonts.display,
    fontSize: 20,
    lineHeight: 26,
    color: colors.ink,
    textAlign: 'center',
  },
  clockSub: {
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 16,
    color: INK3,
    textAlign: 'center',
  },
  cards: { flexDirection: 'row', gap: 8 },
  card: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 12 },
  cardBar: { width: 22, height: 6, borderRadius: 3 },
  cardHead: {
    marginTop: 8,
    fontFamily: fonts.bodySemi,
    fontSize: 14,
    lineHeight: 19,
    color: colors.ink,
  },
  cardLine: { fontFamily: fonts.body, fontSize: 12, lineHeight: 16, color: INK2 },
  footer: { marginTop: 12, fontFamily: fonts.body, fontSize: 12, color: INK3 },
});
