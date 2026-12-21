import React, { useEffect, useState } from 'react';
import { Dimensions, PixelRatio, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle, Path } from 'react-native-svg';
import { Text } from './Text';
import { fonts, tintOf } from '../theme';
import { resolveStorageImage } from '../lib/supabase';

/** Constant so every <Image> shares one object and React does not re-fetch on identity change. */
const ACCEPT_WEBP = { Accept: 'image/webp,image/avif,image/*,*/*' };

/** Width a 'fill' (grid card) image is drawn at: about half the screen. */
const FILL_PT = Dimensions.get('window').width / 2;

/**
 * Product photograph with a designed fallback. When the admin has not uploaded a photo yet
 * (or it fails to load) we render a botanical tile: category tint, a leaf mark and the initial.
 * Never a broken image, never a grey box.
 *
 * @param {{ uri?: string|null, blurhash?: string|null, tint?: string, name?: string, size?: number|'fill', radius?: number, style?: any, recyclingKey?: string, priority?: 'low'|'normal'|'high', renderWidth?: number, transition?: number, onDisplay?: () => void }} props
 */
export function ProductImage({
  uri,
  blurhash,
  tint = 'mint',
  name = '',
  size = 'fill',
  radius = 20,
  style,
  recyclingKey,
  priority = 'normal',
  // How wide the image is actually drawn, in device pixels, so Storage can send that size instead
  // of the original. A numeric `size` knows its own width; 'fill' does not, so it takes a default
  // suited to a card and the few places that draw bigger (the product hero) pass their own.
  renderWidth,
  // Cross-fade in from the placeholder. 0 for something that must be there on its first frame.
  transition = 260,
  // Called once the photograph is actually on screen (not merely fetched).
  onDisplay,
}) {
  // A transient blip (image proxy cold-start, a dropped frame on a flaky mobile connection) makes
  // expo-image fire onError exactly once and never retry — which is why a photo would render one
  // time and show the letter tile the next. Retry a couple of times with a short backoff before
  // giving up, cache-busting each attempt so the loader refetches instead of serving the miss.
  const MAX_RETRY = 2;
  const [retry, setRetry] = useState(0);
  const [errored, setErrored] = useState(false);
  // Adjust on render when the source changes: a tile that failed once kept showing the fallback for
  // every later product that landed in the same recycled view.
  const [failedFor, setFailedFor] = useState(uri);
  if (failedFor !== uri) {
    setFailedFor(uri);
    setRetry(0);
    setErrored(false);
  }
  // Schedule a backed-off retry on error; deferred inside the timeout so no state is set directly
  // in the effect body. Once we've used up the retries, `giveUp` (derived below) shows the tile.
  useEffect(() => {
    if (!errored || retry >= MAX_RETRY) return undefined;
    const id = setTimeout(
      () => {
        setRetry((r) => r + 1);
        setErrored(false);
      },
      350 * (retry + 1),
    );
    return () => clearTimeout(id);
  }, [errored, retry]);
  const giveUp = errored && retry >= MAX_RETRY;
  const t = tintOf(tint);
  const dim = size === 'fill' ? { width: '100%', height: '100%' } : { width: size, height: size };
  // Absolute URLs pass through unchanged; a Supabase Storage path becomes a public URL. Either way
  // we ask Storage for the width we draw, not the width that was uploaded.
  // A 'fill' image is a grid card, about half the screen wide. Asking for a fixed 480 px left cards
  // soft on 3x phones (half of a 393 pt screen is ~590 device px), so size it from the screen.
  const wanted =
    renderWidth ||
    (size === 'fill'
      ? PixelRatio.getPixelSizeForLayoutSize(FILL_PT)
      : PixelRatio.getPixelSizeForLayoutSize(size));
  const src = resolveStorageImage(uri, undefined, wanted);
  // Cache-bust each retry so expo-image refetches rather than replaying the cached failure.
  const srcKey = src && retry > 0 ? `${src}${src.includes('?') ? '&' : '?'}retry=${retry}` : src;
  // A cheap preview to paint UNDER the full image so a view is never blank while it loads — the lag
  // the hero shows is exactly this: the grid cached the card at w=960, the hero draws at w=1536, a
  // different URL, so opening a product was a cold fetch over empty space. Prefer an embedded
  // blurhash (no network). Otherwise reuse a SMALLER ladder width of the SAME image: a large draw
  // (the product hero) falls back to the grid width the catalogue already cached — so tapping a card
  // shows the photo at once and sharp — and a card falls back to the 120 px thumbnail, a few KB that
  // Cloudflare serves from the edge after anyone's first load. Only when it is genuinely smaller than
  // what we draw (so it is skipped for absolute non-proxied URLs, which resolve to the same string).
  const previewWidth = wanted >= 1200 ? 960 : 120;
  const rawPreview = !blurhash && src ? resolveStorageImage(uri, undefined, previewWidth) : null;
  const preview = rawPreview && rawPreview !== src ? rawPreview : null;

  if (!src || giveUp) {
    const initial = (name || '?').trim().charAt(0).toUpperCase();
    const fs = size === 'fill' ? 46 : Math.max(18, Math.round(size * 0.42));
    return (
      <View
        style={[dim, { borderRadius: radius, overflow: 'hidden', backgroundColor: t.bg }, style]}
      >
        <LinearGradient
          colors={[t.bg, t.accent]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        <Svg
          style={StyleSheet.absoluteFill}
          viewBox="0 0 100 100"
          preserveAspectRatio="xMidYMid slice"
        >
          <Circle cx="82" cy="18" r="30" fill="rgba(255,255,255,0.28)" />
          <Path
            d="M20 88 C 30 50, 60 40, 92 36 C 78 66, 52 84, 20 88 Z"
            fill="rgba(255,255,255,0.35)"
          />
          <Path
            d="M20 88 C 44 70, 60 58, 80 44"
            stroke="rgba(255,255,255,0.6)"
            strokeWidth="1.6"
            fill="none"
          />
        </Svg>
        <View style={styles.center}>
          <Text
            allowFontScaling={false}
            style={{
              fontFamily: fonts.displayItalic,
              fontSize: fs,
              lineHeight: Math.round(fs * 1.3),
              includeFontPadding: false,
              textAlign: 'center',
              color: t.fg,
              opacity: 0.85,
            }}
          >
            {initial}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[dim, { borderRadius: radius, overflow: 'hidden', backgroundColor: t.bg }, style]}>
      <Image
        // Ask for WebP explicitly.
        //
        // Supabase's image transform negotiates format from the Accept header, and with no header
        // it falls back to PNG — which is the wrong format for a photograph by an order of
        // magnitude. Measured on a real product image: at the 480px a card draws, PNG is 268 KB
        // and WebP is 27 KB; at the 960px the product hero draws, PNG is 952 KB against 77 KB.
        // Fifty-odd products on the home screen were pulling megabytes of PNG to paint thumbnails,
        // which is what the lag was.
        source={{ uri: srcKey, headers: ACCEPT_WEBP }}
        placeholder={blurhash ? { blurhash } : preview ? { uri: preview } : undefined}
        placeholderContentFit="cover"
        contentFit="cover"
        transition={transition}
        cachePolicy="memory-disk"
        recyclingKey={recyclingKey}
        priority={priority}
        onError={() => setErrored(true)}
        onDisplay={onDisplay}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
