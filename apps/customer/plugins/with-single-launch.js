/**
 * One app, whichever icon opened it (tracker row 139, 11 Dec 2026).
 *
 * Opening Fooducia from the Play Store's "Open" button and then from the home-screen icon showed two
 * different screens. That is a long-standing Android behaviour: an app first started by an installer
 * or a store keeps that launch's intent, so the launcher icon does not recognise the running task and
 * starts a SECOND copy of the activity on top of it — a fresh start, with the intro and the splash,
 * while the first copy sits underneath.
 *
 * The usual remedy: when the activity is not the root of its task and was started by the launcher
 * (ACTION_MAIN + CATEGORY_LAUNCHER), it is that stray second copy, so it closes at once and the app
 * already running comes back to the front. Deep links, notifications and shares never carry that
 * pair, so they are untouched.
 *
 * Native code: ships with the next store build, not with an over-the-air update.
 */
const { withMainActivity } = require('expo/config-plugins');

const MARK = 'fooducia:single-launch';

/** @param {string} src @param {'kt'|'java'} language */
function addSingleLaunchGuard(src, language) {
  if (src.includes(MARK)) return src; // idempotent
  const kotlin = language === 'kt';
  const guard = kotlin
    ? `\n    // ${MARK}: a launcher tap on an app the store started opens a second copy; close it.\n` +
      `    if (!isTaskRoot && intent?.action == android.content.Intent.ACTION_MAIN &&\n` +
      `        intent?.hasCategory(android.content.Intent.CATEGORY_LAUNCHER) == true) {\n` +
      `      finish()\n      return\n    }`
    : `\n    // ${MARK}: a launcher tap on an app the store started opens a second copy; close it.\n` +
      `    if (!isTaskRoot() && getIntent() != null &&\n` +
      `        android.content.Intent.ACTION_MAIN.equals(getIntent().getAction()) &&\n` +
      `        getIntent().hasCategory(android.content.Intent.CATEGORY_LAUNCHER)) {\n` +
      `      finish();\n      return;\n    }`;
  // After super.onCreate(...) — finish() before it would leave the activity half made.
  const anchor = /super\.onCreate\([^)]*\);?/;
  if (!anchor.test(src)) {
    console.warn('[with-single-launch] could not find super.onCreate() in MainActivity');
    return src;
  }
  return src.replace(anchor, (m) => m + guard);
}

const withSingleLaunch = (config) =>
  withMainActivity(config, (cfg) => {
    cfg.modResults.contents = addSingleLaunchGuard(
      cfg.modResults.contents,
      cfg.modResults.language === 'kt' ? 'kt' : 'java',
    );
    return cfg;
  });

module.exports = withSingleLaunch;
module.exports.addSingleLaunchGuard = addSingleLaunchGuard;
