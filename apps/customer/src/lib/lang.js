/**
 * The reading language, for helper code that runs outside a screen — a reminder being scheduled,
 * a notification button being registered. Screens use the store (`selectLanguage`); the ui slice
 * keeps this copy in step with it whenever the language is chosen, restored at startup or cleared.
 *
 * Deliberately free of imports (no storage, no React Native) so any helper, and any test, can use
 * it. English until the app says otherwise, so a helper can never fail because of it.
 */
let current = 'en';

/** @returns {'en'|'hi'|'te'} */
export const deviceLang = () => /** @type {'en'|'hi'|'te'} */ (current);

/** @param {string|null|undefined} code  anything but 'hi' or 'te' means English */
export const setDeviceLang = (code) => {
  current = code === 'hi' || code === 'te' ? code : 'en';
};
