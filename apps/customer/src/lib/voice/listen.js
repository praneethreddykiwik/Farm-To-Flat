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

/**
 * @param {{ lang: string, words?: string[], onHeard: (text: string, final: boolean) => void, onLevel?: (level: number) => void }} opts
 *   words: names the recogniser should expect (product names and aliases)
 *   onLevel: how loud the voice is, 0 (silence) to 1, about ten times a second while listening
 */
export function useListener({ lang, words = [], onHeard, onLevel }) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));
  const cb = useRef(onHeard);
  const levelCb = useRef(onLevel);
  useEffect(() => {
    cb.current = onHeard;
    levelCb.current = onLevel;
  }, [onHeard, onLevel]);

  // The recogniser reports -2 (nothing) to 10 (loud); below 0 is inaudible.
  useEvent('volumechange', (e) => {
    const v = Number(e?.value);
    if (Number.isFinite(v)) levelCb.current?.(Math.max(0, Math.min(1, v / 10)));
  });

  useEvent('result', (e) => {
    const text = e?.results?.[0]?.transcript ?? '';
    if (text) cb.current?.(text, !!e.isFinal);
  });
  useEvent('error', (e) => {
    if (e?.error && e.error !== 'no-speech' && e.error !== 'aborted') setError(e.error);
    setListening(false);
  });
  useEvent('end', () => {
    setListening(false);
    levelCb.current?.(0);
  });
  useEvent('start', () => setListening(true));

  const start = useCallback(async () => {
    setError(null);
    if (!canHear) {
      setError('no-mic');
      return;
    }
    const perm = await Module.requestPermissionsAsync();
    if (!perm.granted) {
      setError('not-allowed');
      return;
    }
    Module.start({
      lang: RECOGNISER_LANG[lang] || 'en-IN',
      interimResults: true,
      continuous: true,
      // Not forced on-device: Telugu and Hindi are not on-device on most phones, so the phone may
      // send the audio to Apple or Google to transcribe — the same as the voice search already live.
      requiresOnDeviceRecognition: false,
      // The voice level, for the moving rings on the mic.
      volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
      addsPunctuation: false,
      // iOS takes up to 100 hints; the produce names it would otherwise mishear.
      contextualStrings: words.slice(0, 100),
    });
    setListening(true);
  }, [lang, words]);

  const stop = useCallback(() => {
    try {
      Module?.stop();
    } catch {
      /* already stopped */
    }
    setListening(false);
  }, []);

  return { listening, error, start, stop };
}
