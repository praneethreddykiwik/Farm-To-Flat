import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { env } from './env';
import { kv } from './kv';
import { CATEGORY_ACTIONS } from './notificationRoutes';
import { LIVE_STEPS, isLiveStatus } from './liveOrder';
import { t, tMsg } from './i18n';
import { deviceLang } from './lang';

// Remembers that we have already shown the OS notification prompt once and been turned down, so a
// cold start doesn't ask again. Android only stops offering the dialog after two refusals, which
// meant a declined tester saw "Allow Fooducia to send you notifications?" on EVERY launch.
const ASKED_KEY = 'notifications.prompted';

let configured = false;

export function configureNotifications() {
  if (configured) return;
  configured = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
  // Create the Android channels up front so the live-order card can be presented before the user has
  // gone through push registration. Fire-and-forget; no-op off Android.
  ensureAndroidChannels().catch(() => {});
  registerCategories().catch(() => {});
}

/**
 * Action buttons under a notification: "Snap my plate" on a meal reminder, "Confirm & pay" / "Skip
 * this day" on the evening-before prompt, "Rate" / "Something wrong?" once an order is delivered.
 * A notification opts in by carrying the category id. Every action opens the app on the right
 * screen (lib/notificationRoutes.js) — none acts silently in the background.
 */
export async function registerCategories() {
  // In the language saved on the phone; English is exactly the titles in notificationRoutes.js.
  const lang = deviceLang();
  for (const [id, actions] of Object.entries(CATEGORY_ACTIONS)) {
    await Notifications.setNotificationCategoryAsync(
      id,
      actions.map((a) => ({
        identifier: a.identifier,
        buttonTitle: tMsg(a.buttonTitle, lang),
        options: { opensAppToForeground: true, isDestructive: !!a.destructive },
      })),
    );
  }
}

/**
 * Registers for push and returns the Expo push token, or null when unavailable
 * (Expo Go on Android cannot receive remote push since SDK 53; a dev build can).
 * @returns {Promise<string|null>}
 */
// The stable id for the single "live" order notification. Re-presenting with the SAME id replaces
// the notification in place (Android coalesces by id), which is what makes it read like a Live
// Activity — one card that advances Confirmed → Packing → On the road rather than a new buzz each time.
const ORDER_LIVE_ID = 'order-live';
const ORDER_LIVE_CHANNEL = 'order-live';

/** Ensure the Android channels exist. Safe to call repeatedly; no-op off Android. */
export async function ensureAndroidChannels() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('orders', {
    name: t('libChanOrders', deviceLang()),
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 200, 120, 200],
    lightColor: '#1E7A4C',
  });
  // Low importance + no vibration: the live card sits quietly in the shade and updates silently as
  // the order advances, instead of buzzing on every step.
  await Notifications.setNotificationChannelAsync(ORDER_LIVE_CHANNEL, {
    name: t('libChanLive', deviceLang()),
    importance: Notifications.AndroidImportance.LOW,
    vibrationPattern: [0],
    lightColor: '#1E7A4C',
    showBadge: false,
  });
}

/** This phone's push token, once registered — sent with sign-out so the server forgets it. */
let lastPushToken = /** @type {string|null} */ (null);
export const currentPushToken = () => lastPushToken;

/**
 * The phone's notification permission, without asking: 'granted', 'denied' or 'undetermined', and
 * whether the OS would still show its dialog.
 * @returns {Promise<{ status: string, canAskAgain: boolean }>}
 */
export async function notificationPermission() {
  try {
    const p = await Notifications.getPermissionsAsync();
    return { status: p.status, canAskAgain: p.canAskAgain !== false };
  } catch {
    return { status: 'undetermined', canAskAgain: false };
  }
}

/**
 * Registers for push and returns the Expo push token, or null.
 *
 * Build List row 2 (9 Dec 2026): the OS prompt is no longer fired straight after sign-in with no
 * reason given. By default this only registers a phone that ALREADY allows notifications. The
 * dialog is shown only when `ask` is set — by the "Allow notifications" button on the sign-up
 * reason screen, or by the switch in Profile — and still at most once per phone unless the
 * customer asks from Profile (`fromUser`), and never once the OS has stopped offering it.
 * @param {{ ask?: boolean, fromUser?: boolean }} [opts]
 */
export async function registerForPush({ ask = false, fromUser = false } = {}) {
  try {
    if (Platform.OS === 'android') {
      await ensureAndroidChannels();
    }
    const perms = await Notifications.getPermissionsAsync();
    let status = perms.status;
    if (status !== 'granted') {
      // Ask only when the customer pressed a button that says so, and only while the OS is still
      // willing to show the dialog. Re-prompting a shopper who already said no is nagging, not
      // onboarding — Profile offers it again, or the phone's settings.
      if (!ask || perms.canAskAgain === false) return null;
      if (!fromUser && kv.getString(ASKED_KEY)) return null;
      kv.setString(ASKED_KEY, '1');
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== 'granted') return null;
    if (env.isExpoGo && Platform.OS === 'android') return null;
    if (!env.easProjectId) return null;
    const token = await Notifications.getExpoPushTokenAsync({ projectId: env.easProjectId });
    lastPushToken = token.data;
    return token.data;
  } catch {
    return null;
  }
}

/** Local notification used for in-app confirmations while the server push is not wired. */
export async function notifyLocal(title, body, data = {}) {
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title, body, data },
      trigger: null,
    });
  } catch {}
}

// The four steps of a live order, in order, so the card can show "step 2 of 4" progress. PENDING and
// terminal states are handled by the caller (the card only exists for an order that's actually moving).
const LIVE_COPY = {
  CONFIRMED: ['Order confirmed 🌱', 'We’ll harvest it fresh for your window.'],
  PACKING: ['Packing your order 📦', 'Weighed and bagged this morning.'],
  OUT_FOR_DELIVERY: ['On its way 🛵', 'Your order is heading to your block.'],
};

/** "●●○○" — where the order is, at a glance, even in a collapsed notification. */
export const progressDots = (step, total = 4) =>
  '●'.repeat(Math.max(0, Math.min(total, step))) + '○'.repeat(Math.max(0, total - step));

// Which statuses are "live", and their order, live in lib/liveOrder.js — shared with the home
// screen's live card so the two can never disagree. Re-exported for the callers that import it
// from here.
export { isLiveStatus };

/**
 * Android's closest thing to an iOS Live Activity: one ongoing (sticky) notification that updates in
 * place as the order advances. Re-presented with a fixed id, so Confirmed → Packing → On the road all
 * land on the SAME card instead of stacking. Low-importance channel keeps updates silent. No-op off
 * Android (iOS gets real Live Activities later, once there's an Apple Developer account).
 *
 * @param {{orderId:string, orderNumber:string, status:string, windowLabel?:string}} order
 */
export async function presentOrderLive(order) {
  if (Platform.OS !== 'android' || !order || !isLiveStatus(order.status)) return;
  try {
    await ensureAndroidChannels();
    const step = LIVE_STEPS.indexOf(order.status) + 1;
    // The saved language; English reads exactly as LIVE_COPY above.
    const lang = deviceLang();
    const known = !!LIVE_COPY[order.status];
    const title = known ? t(`libNote_${order.status}`, lang) : t('libNoteYourOrder', lang);
    const body = known ? t(`libNoteBody_${order.status}`, lang) : '';
    await Notifications.scheduleNotificationAsync({
      identifier: ORDER_LIVE_ID,
      content: {
        title: `${title}`,
        body: order.windowLabel ? `${body} · ${order.windowLabel}` : body,
        subtitle: `${progressDots(step)}  ${order.orderNumber} · ${t('libNoteStep', lang, { step })}`,
        data: { orderId: order.orderId, status: order.status },
        color: '#1E7A4C',
        sticky: true, // ongoing — the customer can't swipe it away while the order is live
        autoDismiss: false,
        priority: 'low',
      },
      trigger: { channelId: ORDER_LIVE_CHANNEL }, // Android: channel lives on the trigger, not content
    });
    // The server also pushes each status change (so the customer hears about it with the app
    // closed). While the app is open the live card says the same thing, so clear those pushed
    // copies for this order rather than showing the same news twice.
    const shown = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(
      shown
        .filter(
          (n) =>
            n.request.identifier !== ORDER_LIVE_ID &&
            n.request.content?.data?.orderId === order.orderId &&
            n.request.content?.data?.status !== 'DELIVERED',
        )
        .map((n) => Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})),
    );
  } catch {}
}

/** Remove the live order card (order delivered, cancelled, or no active order). No-op off Android. */
export async function dismissOrderLive() {
  if (Platform.OS !== 'android') return;
  try {
    await Notifications.dismissNotificationAsync(ORDER_LIVE_ID);
  } catch {}
}
