/**
 * Listening for the voice assistant: one long session that keeps listening while the shopper
 * talks, sending every partial sentence as it grows.
 *
 * Today the words come from the phone's own recogniser (Apple's on iPhone, Google's on Android),
 * on the device where the phone supports it, through expo-speech-recognition, which is already in
 * the app. Understanding them is ours (parse.js). The recogniser sits behind this one hook so that
 * Fooducia's own speech model can replace it later without touching anything else.
 *
 * Also: the open/closed state of the voice panel, kept outside Redux so any screen can open it.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import * as Device from 'expo-device';

/** @type {any} */
let Speech = null;
try {
  Speech = require('expo-speech-recognition');
} catch {
  Speech = null;
}
const Module = Speech?.ExpoSpeechRecognitionModule ?? null;
const useEvent = Speech?.useSpeechRecognitionEvent ?? (() => {});

/** The panel can open wherever the app runs; the microphone needs a real phone. */
export const canHear = !!Module && Device.isDevice;

/** Recogniser language for the app language. */
export const RECOGNISER_LANG = { en: 'en-IN', hi: 'hi-IN', te: 'te-IN' };

/**
 * Not every phone can listen in every language: Apple's recogniser has no Telugu at all (an iPhone
 * refuses "te-IN"), and some Android phones lack one. Then the mic listens in Indian English, which
 * writes Telugu or Hindi speech in Latin letters ("rendu kilolu tomato", "do kilo tamatar") — and
 * the engine reads those as well as the scripts. These words are given to the recogniser as hints
 * so it spells them the way the engine knows them.
 */
const SPOKEN_HINTS = {
  te: [
    'okati',
    'oka',
    'rendu',
    'moodu',
    'naalugu',
    'aidu',
    'ara kilo',
    'paavu kilo',
    'kilolu',
    'kavali',
    'veyyi',
    'vaddu',
    'teeseyi',
    'inka',
    'inko',
    'penchu',
    'tagginchu',
    'cheyyi',
    'chaalu',
    'katta',
    'dozenlu',
  ],
  hi: [
    'ek',
    'do',
    'teen',
    'chaar',
    'paanch',
    'aadha',
    'dedh',
    'dhai',
    'paav',
    'kilo',
    'chahiye',
    'daalo',
    'hatao',
    'aur',
    'badhao',
    'kam karo',
    'kar do',
    'gaddi',
    'darjan',
  ],
};
/** Recogniser languages this phone has said it cannot do (for as long as the app is open). */
const unsupported = new Set();
/** The phone's own list, asked once; iOS answers at once, Android 12 and older say nothing. */
let localesAsked = /** @type {Promise<void> | null} */ (null);
function askLocales() {
  if (localesAsked || !Module?.getSupportedLocales) return localesAsked || Promise.resolve();
  localesAsked = Promise.resolve()
    .then(() => Module.getSupportedLocales({}))
    .then((r) => learnLocales(r?.locales))
    .catch(() => {});
  return localesAsked;
}

/** The phone's list of recogniser languages: any of ours missing from it is noted. Empty: unknown. */
export function learnLocales(locales) {
  const have = new Set((locales || []).map((l) => String(l).replace('_', '-').toLowerCase()));
  if (!have.size) return;
  for (const want of Object.values(RECOGNISER_LANG))
    if (!have.has(want.toLowerCase())) unsupported.add(want);
}

/** The phone refused to listen in this language. */
export function markUnsupported(lang) {
  if (RECOGNISER_LANG[lang] && lang !== 'en') unsupported.add(RECOGNISER_LANG[lang]);
}

/**
 * What to listen with for a voice language: its own recogniser, or Indian English (with that
 * language's everyday words as hints) on a phone that does not have it.
 * @returns {{ locale: string, instead: boolean, hints: string[] }}
 */
export function recogniserFor(lang) {
  const want = RECOGNISER_LANG[lang] || 'en-IN';
  const instead = unsupported.has(want);
  return {
    locale: instead ? 'en-IN' : want,
    instead,
    hints: instead ? SPOKEN_HINTS[lang] || [] : [],
  };
}

// ---------------------------------------------------------------- panel open / closed

let open = false;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn());
export const openVoice = () => {
  open = true;
  emit();
};
export const closeVoice = () => {
  open = false;
  emit();
};
export function useVoiceOpen() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => open,
  );
}

// ---------------------------------------------------------------- listening

/** Restarts in a row with nothing heard before the mic gives up and waits for a tap. */
const MAX_QUIET_RESTARTS = 3;

/**
 * @param {{ lang: string, words?: string[], onHeard: (text: string, final: boolean) => void, onLevel?: (level: number) => void, onEnd?: () => void }} opts
 *   words: names the recogniser should expect (product names and aliases)
 *   onLevel: how loud the voice is, 0 (silence) to 1, about ten times a second while listening
 *   onEnd: one run of the recogniser ended (whatever it said last is done)
 *
 * The phone's recogniser stops on its own after about a minute (Apple's limit for one request), or
 * after a long silence. While the shopper has not tapped the mic off, it is started again at once,
 * so the panel keeps listening for as long as it is open. Three runs in a row that heard nothing
 * and it stops, to spare the battery; a tap starts it again.
 */
export function useListener({ lang, words = [], onHeard, onLevel, onEnd }) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));
  /** The language asked for is not on this phone: listening in Indian English instead. */
  const [fallback, setFallback] = useState(false);
  const cb = useRef(onHeard);
  const levelCb = useRef(onLevel);
  const endCb = useRef(onEnd);
  const langRef = useRef(lang);
  /** The shopper wants the mic on (true between start() and stop()). */
  const wanted = useRef(false);
  const quietRuns = useRef(0);
  /** A run of the recogniser this hook started is going (the search mic shares the recogniser). */
  const running = useRef(false);
  const heardThisRun = useRef(false);
  const restartTimer = useRef(/** @type {any} */ (null));
  const startRef = useRef(/** @type {() => void} */ (() => {}));
  useEffect(() => {
    cb.current = onHeard;
    levelCb.current = onLevel;
    endCb.current = onEnd;
    langRef.current = lang;
  }, [onHeard, onLevel, onEnd, lang]);

  // The recogniser reports -2 (nothing) to 10 (loud); below 0 is inaudible.
  useEvent('volumechange', (e) => {
    if (!running.current) return;
    const v = Number(e?.value);
    if (Number.isFinite(v)) levelCb.current?.(Math.max(0, Math.min(1, v / 10)));
  });

  useEvent('result', (e) => {
    // iOS puts a space before the text after its first pause; it is the same sentence.
    const text = String(e?.results?.[0]?.transcript ?? '').trim();
    // After a tap on the mic (stop) the last words still come, and count; after cancel they don't.
    if (!text || !running.current) return;
    heardThisRun.current = true;
    quietRuns.current = 0;
    cb.current?.(text, !!e.isFinal);
  });
  useEvent('error', (e) => {
    if (!running.current) return;
    // This phone cannot listen in that language: listen in Indian English instead, straight away.
    if (e?.error === 'language-not-supported' && langRef.current !== 'en') {
      markUnsupported(langRef.current);
      running.current = false;
      setListening(false);
      clearTimeout(restartTimer.current);
      restartTimer.current = setTimeout(() => {
        if (wanted.current) startRef.current();
      }, 300);
      return;
    }
    const quiet = !e?.error || e.error === 'no-speech' || e.error === 'aborted';
    if (!quiet) {
      // Mic refused, no network for the recogniser…: say so, and do not try again on our own.
      setError(e.error);
      wanted.current = false;
    }
    setListening(false);
  });
  useEvent('end', () => {
    if (!running.current) return;
    running.current = false;
    setListening(false);
    levelCb.current?.(0);
    endCb.current?.();
    if (!wanted.current) return;
    if (!heardThisRun.current) quietRuns.current += 1;
    if (quietRuns.current >= MAX_QUIET_RESTARTS) {
      wanted.current = false;
      return;
    }
    // Straight back on: a short gap so the audio session is released first.
    clearTimeout(restartTimer.current);
    restartTimer.current = setTimeout(() => {
      if (wanted.current) startRef.current();
    }, 250);
  });
  useEvent('start', () => setListening(true));

  // Never leave a restart pending once the screen using this is gone.
  useEffect(
    () => () => {
      wanted.current = false;
      clearTimeout(restartTimer.current);
    },
    [],
  );

  const run = useCallback(async () => {
    if (!canHear) {
      setError('no-mic');
      return;
    }
    const perm = await Module.requestPermissionsAsync();
    if (!perm.granted) {
      setError('not-allowed');
      wanted.current = false;
      return;
    }
    await askLocales();
    // Tapped off (or the panel closed) while permission was being asked.
    if (!wanted.current) return;
    const { locale, instead, hints } = recogniserFor(lang);
    setFallback(instead);
    heardThisRun.current = false;
    running.current = true;
    try {
      Module.start({
        lang: locale,
        interimResults: true,
        continuous: true,
        // Not forced on-device: Telugu and Hindi are not on-device on most phones, so the phone may
        // send the audio to Apple or Google to transcribe — the same as the voice search already live.
        requiresOnDeviceRecognition: false,
        // The voice level, for the moving rings on the mic.
        volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
        addsPunctuation: false,
        // iOS takes up to 100 hints; the produce names it would otherwise mishear, and when it
        // listens in English for Telugu or Hindi, the everyday words of that language first.
        contextualStrings: [...hints, ...words].slice(0, 100),
      });
    } catch {
      running.current = false;
      setError('start');
      wanted.current = false;
      return;
    }
    setListening(true);
  }, [lang, words]);
  useEffect(() => {
    startRef.current = run;
  }, [run]);

  const start = useCallback(() => {
    wanted.current = true;
    quietRuns.current = 0;
    clearTimeout(restartTimer.current);
    setError(null);
    return run();
  }, [run]);

  /** The shopper tapped the mic off: finish the sentence being said, then stop. */
  const stop = useCallback(() => {
    wanted.current = false;
    clearTimeout(restartTimer.current);
    try {
      Module?.stop();
    } catch {
      /* already stopped */
    }
    setListening(false);
  }, []);

  /** The panel is closing: stop at once, and send nothing more. */
  const cancel = useCallback(() => {
    wanted.current = false;
    running.current = false;
    clearTimeout(restartTimer.current);
    try {
      (Module?.abort ?? Module?.stop)?.call(Module);
    } catch {
      /* already stopped */
    }
    setListening(false);
  }, []);

  return { listening, error, fallback, start, stop, cancel };
}
