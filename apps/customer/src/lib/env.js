import Constants from 'expo-constants';

// The API port the dev server listens on (apps/api). Kept here so the LAN fallback below and any
// explicit override agree on one number.
const DEV_API_PORT = 4000;

/**
 * Resolve the API base URL.
 *
 * A real device can't reach `localhost` — there, `localhost` is the phone itself, not the Mac
 * running the API, which is why "Send code" failed with "No connection". When the configured URL
 * points at localhost we instead derive the dev machine's LAN IP from the Metro host that already
 * served this bundle (the same address Expo connected to), so it works on any Wi-Fi with no
 * hardcoded IP. An explicit LAN or production URL in EXPO_PUBLIC_API_URL always wins as-is.
 */
function resolveApiUrl() {
  const explicit = (process.env.EXPO_PUBLIC_API_URL || '').replace(/\/$/, '');
  const isLocalhost = !explicit || /(localhost|127\.0\.0\.1)/.test(explicit);
  if (!isLocalhost) return explicit;

  // A release build must NEVER silently fall back to localhost/LAN — that ships a dead app pointed at a
  // machine that isn't there. Fail loud so a misconfigured production build is caught immediately.
  if (!__DEV__) {
    throw new Error(
      'EXPO_PUBLIC_API_URL must be set to the production API for a release build (got none/localhost).',
    );
  }

  const hostUri =
    Constants.expoConfig?.hostUri ||
    Constants.expoGoConfig?.debuggerHost ||
    Constants.manifest2?.extra?.expoClient?.hostUri ||
    '';
  const host = hostUri.split('/')[0].split(':')[0];
  if (host && host !== 'localhost' && host !== '127.0.0.1') {
    return `http://${host}:${DEV_API_PORT}`;
  }
  return explicit || `http://localhost:${DEV_API_PORT}`;
}

/** Everything here is public and ships in the bundle. Secrets never appear in this file. */
export const env = {
  apiUrl: resolveApiUrl(),
  /**
   * MOCKS ARE OPT-IN. The default must be the real API.
   *
   * This read `!== '0'`, so ANY build where the variable was merely absent ran entirely on the
   * in-app mock server — a different catalogue, Unsplash stock photographs instead of the real
   * ones, three communities instead of eight, payments that succeed without touching a bank.
   *
   * That is not hypothetical. `eas update` reads the EAS *environment*, not the eas.json build
   * profile, and EXPO_PUBLIC_USE_MOCKS was missing from the preview environment — so builds were
   * correct (eas.json supplied it) while every over-the-air update silently shipped a fully mocked
   * app to real testers, who then reported the mock data as bugs.
   *
   * A missing variable now means the real API, which is the only safe direction for this default
   * to fail in. Turning mocks on takes a deliberate `=1`.
   */
  useMocks: process.env.EXPO_PUBLIC_USE_MOCKS === '1',
  /**
   * Which staff role the mock session has — read ONLY when mocks are on, and ignored otherwise.
   * Empty means an ordinary customer. Set EXPO_PUBLIC_MOCK_ROLE=SUPER_ADMIN to work on the screens
   * that only a super admin can open (the meal planner and the calorie tracker).
   */
  mockRole:
    process.env.EXPO_PUBLIC_USE_MOCKS === '1' ? process.env.EXPO_PUBLIC_MOCK_ROLE || null : null,
  /**
   * Weekly microgreens subscription module — OFF by default. The screens are built, but payment
   * capture is phase 2, so the household entry (the Home banner and the /subscription flow) stays
   * hidden until a deliberate EXPO_PUBLIC_MICROGREENS=1 build ships. Fails closed: a missing or any
   * other value keeps it hidden, so an over-the-air update can never surface an unfinished flow.
   */
  microgreens: process.env.EXPO_PUBLIC_MICROGREENS === '1',
  /**
   * The business's FSSAI licence / registration number — 14 digits. A food business selling online
   * must show it to the customer; the app shows it under About once this is set, and shows nothing
   * (rather than a placeholder) until then. Anything that is not exactly 14 digits is ignored, so a
   * typo cannot put a wrong licence number in front of customers.
   */
  fssaiLicence: /^\d{14}$/.test(process.env.EXPO_PUBLIC_FSSAI_LICENCE || '')
    ? process.env.EXPO_PUBLIC_FSSAI_LICENCE
    : null,
  aiProvider: (process.env.EXPO_PUBLIC_AI_PROVIDER || 'groq').toLowerCase(),
  // The direct-from-device provider keys are a DEV-ONLY convenience (the planner can call Groq/Gemini
  // straight from Metro without the server). A release build forces them to null, so an
  // EXPO_PUBLIC_*_API_KEY that ever slips into a build environment can neither ship inside the bundle
  // nor send a customer's diet/health profile straight to a third party. Production always routes AI
  // through the server (/api/v1/ai), which holds the real key behind auth + rate limits + a spend cap.
  groqKey: __DEV__ ? process.env.EXPO_PUBLIC_GROQ_API_KEY || null : null,
  groqModel: process.env.EXPO_PUBLIC_GROQ_MODEL || 'openai/gpt-oss-120b',
  geminiKey: __DEV__ ? process.env.EXPO_PUBLIC_GEMINI_API_KEY || null : null,
  geminiModel: process.env.EXPO_PUBLIC_GEMINI_MODEL || 'gemini-3.6-flash',
  // Public Supabase values. Auth and user management stay server-side behind /api/v1 (per the
  // technical design); the client uses these only to resolve read-only Storage image URLs.
  supabaseUrl: (process.env.EXPO_PUBLIC_SUPABASE_URL || '').replace(/\/$/, ''),
  supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || null,
  isExpoGo: Constants.executionEnvironment === 'storeClient',
  appVersion: Constants.expoConfig?.version ?? '0.0.0',
  easProjectId: Constants.expoConfig?.extra?.eas?.projectId || Constants.easConfig?.projectId || '',
};

export const API_BASE = `${env.apiUrl}/api/v1`;

/**
 * One line at startup, in EVERY build, saying which API this bundle talks to and whether the mock
 * server is in play.
 *
 * It used to be __DEV__ only, and that cost a long investigation: a release build on a real device
 * was showing three communities while the API, polled at the same moment, returned eight — and
 * there was no way to ask the app which of those two sentences it disagreed with. A tester can now
 * be asked for one line of logcat instead.
 *
 * Nothing here is a secret: the API URL ships in the bundle and is visible in any request, and the
 * mocks flag is a build setting. No token, no customer, no address.
 */
// eslint-disable-next-line no-console
console.log(
  `[f2f] API → ${API_BASE}  mocks=${env.useMocks ? 'ON' : 'off'}  expoGo=${env.isExpoGo ? 'yes' : 'no'}`,
);
