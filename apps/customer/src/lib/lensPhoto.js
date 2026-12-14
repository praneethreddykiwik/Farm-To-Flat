/**
 * Photo search (the camera button marked AI): where a photo may come from, and what the server
 * will take. Kept apart from LensButton so it is tested without React Native.
 */

/** The choices offered when the button is tapped (owner, 15 Dec 2026: "provide option to upload images"). */
export const LENS_SOURCES = /** @type {const} */ ([
  // `key` is the translation the menu shows; `label` is the English, kept for tests and logs.
  { key: 'buyTakePhoto', label: 'Take a photo', source: 'camera' },
  { key: 'libLensGallery', label: 'Choose from gallery', source: 'library' },
]);

/** What the server takes for photo search (apps/api/src/routes/ai.js, IdentifyBody). */
export const LENS_MAX_BASE64 = 4 * 1024 * 1024;
export const LENS_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * A gallery photo can be something the camera never makes: a large screenshot, or a type the
 * server does not read. Said plainly here rather than as the server's generic refusal. Returned in
 * English; the screen shows it through `tMsg` (i18n.js), which finds the Hindi or Telugu line.
 * @param {{ contentType?: string, dataBase64?: string } | null | undefined} shot
 * @returns {string} empty when the photo can be sent
 */
export function lensPhotoProblem(shot) {
  if (!LENS_TYPES.includes(String(shot?.contentType || '')))
    return 'That kind of file can’t be read. Choose a JPEG or PNG photo, or take one.';
  if ((shot?.dataBase64?.length || 0) > LENS_MAX_BASE64)
    return 'That photo is too large. Choose a smaller one, or take a photo instead.';
  return '';
}
