/**
 * Where every link from a Dynamic Island card arrives (f2f://island?kind=…&id=…&k=…&to=…).
 *
 * A card can only ask for a screen on the short list in lib/islandCard.js, and only a link that
 * carries the token of a card this phone put up may make that screen DO something (open the
 * camera, say). Anything else opens the screen plainly, or the home screen. Nothing here can open
 * an outside address.
 */
import { useEffect } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { resolveIslandLink } from '../src/lib/islandCard';
import { savedCards } from '../src/lib/islandCardNative';
import { colors } from '../src/theme';

export default function IslandLink() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const { kind, id, k, to } = params;

  useEffect(() => {
    const one = (v) => (Array.isArray(v) ? v[0] : v);
    const target = resolveIslandLink(
      { kind: one(kind), id: one(id), k: one(k), to: one(to) },
      savedCards(),
    );
    router.replace(/** @type {any} */ (target || '/(tabs)'));
  }, [router, kind, id, k, to]);

  return <View style={{ flex: 1, backgroundColor: colors.canvas }} />;
}
