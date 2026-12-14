import { useEffect, useState } from 'react';
import { Dimensions, Keyboard, Platform } from 'react-native';

/**
 * The on-screen keyboard's height, or 0 when it is closed.
 *
 * KeyboardAvoidingView is not enough in two places we have: it does not measure inside an
 * absolutely-positioned overlay (the delivery door panel), and on a plain ScrollView it resizes the
 * frame without giving the content anywhere further to scroll — so whatever sits below the focused
 * field, including the button that submits the form, simply cannot be reached. Both cases need the
 * real height so the layout can make room for it.
 *
 * iOS gets `willShow` (and `willChangeFrame`) so the lift animates with the keyboard; Android only
 * fires `didShow`.
 */
export function useKeyboardHeight() {
  // Start from a keyboard that is ALREADY up. Going from the number screen to the code screen keeps
  // the keypad open, so Android sends no new `didShow` there: the code screen read 0 and left
  // "Verify" under the keypad (15 Dec 2026).
  const [height, setHeight] = useState(() =>
    Keyboard.isVisible() ? (Keyboard.metrics()?.height ?? 0) : 0,
  );
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => setHeight(e.endCoordinates?.height ?? 0),
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setHeight(0),
    );
    // A hide that iOS starts and then cancels (the field is focused again in the same moment) sends
    // `willHide` but never another `willShow`: the keyboard stays up while this reads 0. Where the
    // keyboard's frame is about to end up settles it either way.
    const frame =
      Platform.OS === 'ios'
        ? Keyboard.addListener('keyboardWillChangeFrame', (e) => {
            const top = e.endCoordinates?.screenY;
            if (typeof top !== 'number') return;
            setHeight(Math.max(0, Dimensions.get('screen').height - top));
          })
        : null;
    return () => {
      show.remove();
      hide.remove();
      frame?.remove();
    };
  }, []);
  return height;
}
