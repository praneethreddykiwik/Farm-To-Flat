import { useEffect, useState } from 'react';
import { InteractionManager } from 'react-native';

// Renders nothing on the first commit, then flips to true once the first frame has painted and
// touch interactions have settled. Wrap the heavy, below-the-fold part of a screen in it so the
// first frame stays cheap and the screen becomes interactive fast — the rest hydrates a tick later,
// off the critical path, before the user has scrolled to it. The initial paint is what a cold-open
// hang timer measures, so moving work out of it is what brings that number down.
export function useDeferredMount() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => setReady(true));
    return () => task.cancel();
  }, []);
  return ready;
}
