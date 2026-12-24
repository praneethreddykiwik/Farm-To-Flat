/**
 * RTK Query surface of the frozen /api/v1 contract (docs/api-contract.md).
 * Screens import hooks from here and never call fetch directly.
 */
import { createApi } from '@reduxjs/toolkit/query/react';
import { baseQuery } from './baseQuery';
import { KV_KEYS, kv } from '../lib/kv';
import { forgetSettledLines } from '../lib/cartWrites';

export const api = createApi({
  reducerPath: 'api',
  baseQuery,
  tagTypes: [
    'Consent',
    'Me',
    'Addresses',
    'Demand',
    'Catalog',
    'Cart',
    'Windows',
    'Orders',
    'Wallet',
    'Notifications',
    'Meals',
    'Growth',
    'Waitlist',
    'Review',
    'Tickets',
    'Onboarding',
    'Leaderboard',
    'Nudges',
    'StandingOrders',
    'Subscriptions',
  ],
  endpoints: (b) => ({
    // ---- auth ----
    requestOtp: b.mutation({
      query: (body) => ({ url: '/auth/otp/request', method: 'POST', body }),
    }),
    verifyOtp: b.mutation({ query: (body) => ({ url: '/auth/otp/verify', method: 'POST', body }) }),
    // DPDP: has this account agreed to the current privacy notice (and said it is 18+)?
    consentStatus: b.query({ query: () => '/me/consent', providesTags: ['Consent'] }),
    consentSave: b.mutation({
      query: (body) => ({ url: '/me/consent', method: 'POST', body }),
      invalidatesTags: ['Consent'],
    }),
    // `expoPushToken`: this phone stops getting the signed-out account's notifications (review #42).
    logout: b.mutation({
      query: (/** @type {{ expoPushToken?: string|null } | undefined} */ arg) => ({
        url: '/auth/logout',
        method: 'POST',
        body: arg?.expoPushToken ? { expoPushToken: arg.expoPushToken } : {},
      }),
    }),

    // ---- profile & address ----
    getMe: b.query({ query: () => '/me', providesTags: ['Me'] }),
    updateMe: b.mutation({
      query: (body) => ({ url: '/me', method: 'PATCH', body }),
      invalidatesTags: ['Me'],
    }),
    // Right-to-erasure: anonymises the account server-side and revokes the session. The caller
    // signs out immediately after; the returned walletBalancePaise lets us warn first.
    deleteAccount: b.mutation({ query: () => ({ url: '/me', method: 'DELETE' }) }),
    // Support requests: problems or complaints about using the app, answered by the team.
    getTickets: b.query({ query: () => '/support/tickets', providesTags: ['Tickets'] }),
    getTicket: b.query({
      query: (id) => `/support/tickets/${encodeURIComponent(id)}`,
      providesTags: ['Tickets'],
    }),
    createTicket: b.mutation({
      query: (body) => ({ url: '/support/tickets', method: 'POST', body }),
      invalidatesTags: ['Tickets'],
    }),
    replyTicket: b.mutation({
      query: ({ id, text }) => ({
        url: `/support/tickets/${encodeURIComponent(id)}/messages`,
        method: 'POST',
        body: { text },
      }),
      invalidatesTags: ['Tickets'],
    }),
    // Deletion with a 60-day grace period, confirmed by a code to the account's own number.
    getDeletionStatus: b.query({ query: () => '/me/deletion', keepUnusedDataFor: 0 }),
    requestDeletionCode: b.mutation({
      query: () => ({ url: '/me/deletion/request', method: 'POST', body: {} }),
    }),
    confirmDeletion: b.mutation({
      // `consent`: the tick-box ("I have read what is deleted and kept, and I agree"), recorded
      // on the server with the request. Accepts the old plain-code call too.
      query: (arg) => ({
        url: '/me/deletion/confirm',
        method: 'POST',
        body: typeof arg === 'string' ? { otp: arg } : arg,
      }),
    }),
    // Changing the number keeps the same account — see apps/api/src/routes/me.js. Invalidating Me
    // and Addresses is what makes the profile show the new number without a sign-out.
    requestMobileChange: b.mutation({
      query: (body) => ({ url: '/me/mobile/request', method: 'POST', body }),
    }),
    verifyMobileChange: b.mutation({
      query: (body) => ({ url: '/me/mobile/verify', method: 'POST', body }),
      invalidatesTags: ['Me', 'Addresses'],
    }),
    getCommunities: b.query({ query: () => '/communities' }),
    getAddresses: b.query({ query: () => '/addresses', providesTags: ['Addresses'] }),
    createAddress: b.mutation({
      query: (body) => ({ url: '/addresses', method: 'POST', body }),
      invalidatesTags: ['Addresses', 'Me', 'Windows'],
    }),
    setDefaultAddress: b.mutation({
      query: (id) => ({ url: `/addresses/${id}/default`, method: 'POST', body: {} }),
      invalidatesTags: ['Addresses', 'Me', 'Windows'],
    }),
    // Editing changes where FUTURE orders go; an order already placed keeps its own snapshot.
    updateAddress: b.mutation({
      query: ({ id, ...body }) => ({ url: `/addresses/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Addresses', 'Me', 'Windows'],
    }),
    // The server refuses to remove the last address (409 LAST_ADDRESS) and hands the default on.
    deleteAddress: b.mutation({
      query: (id) => ({ url: `/addresses/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Addresses', 'Me', 'Windows'],
    }),

    // ---- "come and deliver here" ----
    // An out-of-area location check. Counted with NO identity attached: the server stores a
    // rounded area and nothing about who asked.
    checkDemand: b.mutation({
      query: (body) => ({ url: '/demand/checks', method: 'POST', body }),
    }),
    // The opt-in half: "tell me when you deliver here". This one does carry the account.
    getDemandSubscriptions: b.query({
      query: () => '/demand/subscriptions',
      providesTags: ['Demand'],
    }),
    subscribeDemand: b.mutation({
      query: (body) => ({ url: '/demand/subscriptions', method: 'POST', body }),
      invalidatesTags: ['Demand'],
    }),
    removeDemandSubscription: b.mutation({
      query: (id) => ({ url: `/demand/subscriptions/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Demand'],
    }),

    // ---- catalog ----
    getCatalog: b.query({
      query: () => '/catalog',
      providesTags: ['Catalog'],
      keepUnusedDataFor: 600,
      transformResponse: (res) => {
        kv.setJSON(KV_KEYS.catalog, res);
        return res;
      },
    }),
    searchCatalog: b.query({ query: (q) => `/catalog/search?q=${encodeURIComponent(q)}` }),
    getProduct: b.query({ query: (id) => `/catalog/${id}` }),
    // What we say about a product beyond its price: computed nutrition statements, its story, how to
    // keep it, a recipe. Changes only when we publish new content, so it is held for an hour.
    getProductKnowledge: b.query({
      query: (id) => `/catalog/${id}/knowledge`,
      // Five minutes, not an hour: the words are edited in the admin console, and a phone that
      // held yesterday's recipe for an hour would make a correction look like it had not saved.
      keepUnusedDataFor: 300,
    }),
    // Available coupons + their terms. Pass the cart subtotal (paise) so each carries an accurate
    // "Add ₹X more to unlock" line.
    getCoupons: b.query({ query: (subtotalPaise = 0) => `/coupons?subtotal=${subtotalPaise}` }),
    // Support contact the app shows (email/phone, each only if the admin enabled it).
    getSupport: b.query({ query: () => '/support' }),

    // ---- cart ----
    getCart: b.query({ query: () => '/cart', providesTags: ['Cart'] }),
    // What a list of items would cost, fees and tax included, without touching the basket
    // (tomorrow's plan, before it is ordered). Re-asked when the coupon or wallet changes.
    quoteItems: b.query({
      query: (items) => ({ url: '/cart/quote', method: 'POST', body: { items } }),
      providesTags: ['Cart', 'Wallet'],
    }),
    setCartItem: b.mutation({
      query: (body) => ({ url: '/cart/items', method: 'PUT', body }),
      invalidatesTags: ['Cart'],
      async onQueryStarted(body, { dispatch, queryFulfilled }) {
        // optimistic quantity so the stepper feels instant; server response wins on settle
        const patch = dispatch(
          api.util.updateQueryData('getCart', undefined, (draft) => {
            const cart = draft?.cart;
            if (!cart) return;
            const line = cart.items.find((i) => i.productId === body.productId);
            if (line) {
              if (Number(body.quantity) === 0)
                cart.items = cart.items.filter((i) => i.productId !== body.productId);
              else {
                line.quantity = Number(body.quantity).toFixed(3);
                line.lineTotalPaise = String(
                  Math.round(Number(line.unitPricePaise) * Number(body.quantity)),
                );
              }
            }
          }),
        );
        try {
          // The reply IS the basket after this change. Use it, rather than showing the old one
          // until a second request has fetched the same thing: that is one round trip sooner for
          // every tap, and it is what lets a newly added line appear without a refetch at all.
          // (The basket is still refetched once everything in flight has landed, as the check.)
          const { data } = await queryFulfilled;
          if (data?.cart) dispatch(api.util.updateQueryData('getCart', undefined, () => data));
        } catch {
          patch.undo();
        }
      },
    }),
    removeCartItem: b.mutation({
      query: (id) => ({ url: `/cart/items/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Cart'],
      // A line taken out by its own button: any figure still being held for it would put it back
      // on screen for a moment.
      //
      // And it goes at once (21 Nov 2026). Removing used to wait for the DELETE and then a fresh
      // GET of the basket — two round trips to the server before the line moved, about a second
      // from Hyderabad — so it felt broken. Now the line leaves the cached basket immediately and
      // the totals follow when the server answers (they are its to work out: coupons, fees, tax);
      // if the server refuses, the line comes back.
      async onQueryStarted(id, { dispatch, queryFulfilled }) {
        forgetSettledLines();
        const patch = dispatch(
          api.util.updateQueryData('getCart', undefined, (draft) => {
            const cart = draft?.cart;
            if (!cart?.items) return;
            const line = cart.items.find((i) => i.id === id);
            if (!line) return;
            cart.items = cart.items.filter((i) => i.id !== id);
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
    }),
    applyCoupon: b.mutation({
      query: (code) => ({ url: '/cart/coupon', method: 'POST', body: { code } }),
      invalidatesTags: ['Cart'],
    }),
    removeCoupon: b.mutation({
      query: () => ({ url: '/cart/coupon', method: 'DELETE' }),
      invalidatesTags: ['Cart'],
    }),

    // ---- windows & orders ----
    // Ask for the schedule of the customer's OWN community. communityId is the direct hint; addressId
    // is resolved server-side from the signed-in customer's addresses. (Without either the server
    // used to fall back to the first community, so everyone saw the wrong delivery days.)
    getWindows: b.query({
      query: (/** @type {any} */ { addressId, communityId, date } = {}) =>
        `/delivery-windows?${new URLSearchParams({
          ...(communityId ? { communityId } : {}),
          ...(addressId ? { addressId } : {}),
          ...(date ? { date } : {}),
        }).toString()}`,
      providesTags: ['Windows'],
      // The schedule is live in two ways: the countdown to each cut-off is ticking, and the
      // operator can change a community's delivery days at any moment. A cached copy therefore goes
      // stale on its own — which is why changing the days on the website appeared to have no effect
      // in the app. Refetch whenever the picker is opened, and keep the cached copy only briefly so
      // an app left open overnight is not still offering yesterday's slots.
      keepUnusedDataFor: 60,
    }),
    placeOrder: b.mutation({
      // The key goes in the header (baseQuery) AND the body: API builds before 21 Nov 2026 read only
      // the body, so the header alone never reached them (review #2).
      query: ({ idempotencyKey, ...body }) => ({
        url: '/orders',
        method: 'POST',
        body: { ...body, idempotencyKey },
        idempotencyKey,
      }),
      invalidatesTags: ['Cart', 'Orders', 'Wallet', 'Windows', 'Me'],
    }),
    getOrders: b.query({ query: () => '/orders', providesTags: ['Orders'] }),
    getOrder: b.query({
      query: (id) => `/orders/${id}`,
      providesTags: (r, e, id) => [{ type: 'Orders', id }, 'Orders'],
    }),
    /** Report a problem with a delivered order — photos as base64, uploaded by the API. */
    reportOrderIssue: b.mutation({
      query: ({ id, ...body }) => ({ url: `/orders/${id}/issue`, method: 'POST', body }),
      invalidatesTags: (r, e, { id }) => [{ type: 'Orders', id }, 'Orders'],
    }),
    cancelOrder: b.mutation({
      query: (id) => ({ url: `/orders/${id}/cancel`, method: 'POST', body: {} }),
      // Cancelling an order that never got paid for hands the basket back too — same reason.
      invalidatesTags: ['Orders', 'Wallet', 'Me', 'Cart'],
    }),
    /**
     * Add items to an order still inside its edit window. COD grows the door amount and the response
     * carries the updated order; PREPAID returns a paymentIntent for the delta ONLY, settled through
     * the same /payments/verify leg as a new order. We don't invalidate here — the caller refetches
     * the order once the delta (if any) is paid, so the list never flashes a half-applied total.
     */
    /** WP-2: take items off (quantity 0) before the cut-off. The server says how much came back. */
    removeItemsFromOrder: b.mutation({
      query: ({ id, items }) => ({
        url: `/orders/${id}/remove-items`,
        method: 'POST',
        body: { items },
      }),
      invalidatesTags: (r, e, { id }) => [{ type: 'Orders', id }, 'Orders', 'Wallet'],
    }),
    addItemsToOrder: b.mutation({
      query: ({ id, items }) => ({
        url: `/orders/${id}/add-items`,
        method: 'POST',
        body: { items },
      }),
    }),

    // ---- wallet & payments ----
    getWallet: b.query({ query: () => '/wallet', providesTags: ['Wallet'] }),
    createTopup: b.mutation({
      query: (amountPaise) => ({
        url: '/wallet/topup',
        method: 'POST',
        body: { amountPaise: String(amountPaise) },
      }),
    }),
    verifyPayment: b.mutation({
      query: (body) => ({ url: '/payments/verify', method: 'POST', body }),
      // 'Cart' matters on the FAILURE path: the server gives the basket back when a payment is
      // abandoned, and without this the app kept serving the emptied cart it had cached at
      // checkout — the customer saw an empty bag and had to pick everything out again.
      // 'Subscriptions' so a microgreens enrolment payment refreshes "Your subscription" once the
      // capture has created it (the same verify leg settles orders, top-ups and subscriptions).
      invalidatesTags: ['Wallet', 'Orders', 'Me', 'Cart', 'Subscriptions'],
    }),
    // The sheet closed with an error the app cannot read: the server checks the gateway and
    // releases the payment (wallet, coupon and basket back) only if nothing was paid or is pending.
    releasePayment: b.mutation({
      query: (paymentId) => ({ url: '/payments/release', method: 'POST', body: { paymentId } }),
      invalidatesTags: ['Wallet', 'Orders', 'Me', 'Cart'],
    }),
    registerDevice: b.mutation({ query: (body) => ({ url: '/devices', method: 'POST', body }) }),

    // ---- notifications (the in-app notification centre) ----
    getNotifications: b.query({ query: () => '/notifications', providesTags: ['Notifications'] }),
    getUnreadCount: b.query({
      query: () => '/notifications/unread-count',
      providesTags: ['Notifications'],
    }),
    markNotificationRead: b.mutation({
      query: (id) => ({ url: `/notifications/${id}/read`, method: 'POST', body: {} }),
      invalidatesTags: ['Notifications'],
    }),
    markAllNotificationsRead: b.mutation({
      query: () => ({ url: '/notifications/read-all', method: 'POST', body: {} }),
      invalidatesTags: ['Notifications'],
    }),

    // ---- ai planner (production path; keeps the provider key server-side) ----
    aiPlan: b.mutation({ query: (body) => ({ url: '/ai/plan', method: 'POST', body }) }),

    // ---- lens: a photograph in, a product from our catalogue out ----
    aiIdentify: b.mutation({ query: (body) => ({ url: '/ai/identify', method: 'POST', body }) }),

    // ---- meal tracking (super-admin only server-side, for now) ----
    // One meal in, by photo, by picking foods, as "had my planned meal", or as skipped.
    mealDay: b.query({
      query: (date) => `/meals/day?date=${encodeURIComponent(date)}`,
      providesTags: ['Meals'],
    }),
    mealLog: b.mutation({
      query: (body) => ({ url: '/meals/log', method: 'POST', body }),
      invalidatesTags: ['Meals'],
    }),
    // "Bigger portion", "how much oil", "that item is wrong".
    mealCorrect: b.mutation({
      query: ({ id, ...body }) => ({ url: `/meals/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Meals'],
    }),
    mealDelete: b.mutation({
      query: (id) => ({ url: `/meals/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Meals'],
    }),
    // Per day: the plan's figures, everything logged and the photo-only estimate — the charts.
    mealRange: b.query({
      query: ({ from, to }) =>
        `/meals/range?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      providesTags: ['Meals'],
    }),
    // The diet plan + profile, saved on the server so the calendar survives a reinstall.
    mealPlan: b.query({ query: () => '/meals/plan', keepUnusedDataFor: 0 }),
    mealPlanSave: b.mutation({
      query: (body) => ({ url: '/meals/plan', method: 'PUT', body }),
      invalidatesTags: ['Meals'],
    }),
    // Rapture7 row 8: the planner's "Just me" / "My family" choice, per account (numbers only).
    // The save's reply is written straight into the cached copy: one source for every screen.
    mealHousehold: b.query({ query: () => '/meals/household' }),
    mealHouseholdSave: b.mutation({
      query: (body) => ({ url: '/meals/household', method: 'PUT', body }),
      async onQueryStarted(_body, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          if (data && 'household' in data)
            dispatch(api.util.updateQueryData('mealHousehold', undefined, () => data));
        } catch {
          /* the screen shows the failure; the cached copy stays what the server last said */
        }
      },
    }),
    mealStreak: b.query({
      query: (today) => `/meals/streak?today=${encodeURIComponent(today)}`,
      providesTags: ['Meals'],
    }),
    mealFoods: b.query({
      query: (q = '') => `/meals/foods?q=${encodeURIComponent(q)}`,
      keepUnusedDataFor: 3600,
    }),
    // the original two-step flow, still used by the plan-adherence card
    mealCheckin: b.mutation({
      query: (body) => ({ url: '/meals/checkin', method: 'POST', body }),
      invalidatesTags: ['Meals'],
    }),
    mealPhoto: b.mutation({
      query: ({ id, ...body }) => ({ url: `/meals/${id}/photo`, method: 'POST', body }),
      invalidatesTags: ['Meals'],
    }),
    mealAdherence: b.query({
      /** @param {{ from?: string, to?: string }} [range]  both ends optional, as is the range itself */
      query: ({ from, to } = {}) => {
        const q = new URLSearchParams();
        if (from) q.set('from', from);
        if (to) q.set('to', to);
        const s = q.toString();
        return `/meals/adherence${s ? `?${s}` : ''}`;
      },
      providesTags: ['Meals'],
    }),

    // ---- community leaderboard (WP-17) ----
    getLeaderboard: b.query({ query: () => '/leaderboard', providesTags: ['Leaderboard'] }),
    getLeaderboardCompare: b.query({
      query: () => '/leaderboard/compare',
      providesTags: ['Leaderboard'],
    }),
    getLeaderboardProfile: b.query({
      query: () => '/leaderboard/me',
      providesTags: ['Leaderboard'],
    }),
    saveLeaderboardProfile: b.mutation({
      query: (body) => ({ url: '/leaderboard/me', method: 'PUT', body }),
      invalidatesTags: ['Leaderboard'],
    }),
    // ---- standing orders: a recurring weekly basket, filled into the cart on the chosen days ----
    getStandingOrder: b.query({
      query: () => '/standing-orders',
      providesTags: ['StandingOrders'],
    }),
    saveStandingOrder: b.mutation({
      query: (body) => ({ url: '/standing-orders', method: 'PUT', body }),
      invalidatesTags: ['StandingOrders'],
    }),
    pauseStandingOrder: b.mutation({
      query: (body = {}) => ({ url: '/standing-orders/pause', method: 'POST', body }),
      invalidatesTags: ['StandingOrders'],
    }),
    resumeStandingOrder: b.mutation({
      query: () => ({ url: '/standing-orders/resume', method: 'POST', body: {} }),
      invalidatesTags: ['StandingOrders'],
    }),
    removeStandingOrder: b.mutation({
      query: () => ({ url: '/standing-orders', method: 'DELETE' }),
      invalidatesTags: ['StandingOrders'],
    }),
    // ---- growth (17 Nov 2026 review): invites, promoter codes, waitlist, ratings ----
    getInvite: b.query({ query: () => '/growth/invite', providesTags: ['Growth'] }),
    checkCode: b.mutation({
      query: (code) => ({ url: '/growth/check-code', method: 'POST', body: { code } }),
    }),
    // Tracking brief (Rapture7, 19 Nov 2026): the Play install referrer, and the few events only
    // the phone can see. Fire-and-forget — see src/lib/tracking.js.
    postInstallSource: b.mutation({
      query: (referrer) => ({ url: '/growth/install-source', method: 'POST', body: { referrer } }),
    }),
    trackEvent: b.mutation({
      query: ({ name, props }) => ({ url: '/events', method: 'POST', body: { name, props } }),
    }),
    // ---- Build List rows 2 and 25 (9 Dec 2026): sign-up answers ----
    // Notification permission + WhatsApp consent, stored on the server; changeable in Profile.
    getContactPrefs: b.query({ query: () => '/me/contact-prefs', providesTags: ['Onboarding'] }),
    saveContactPrefs: b.mutation({
      query: (body) => ({ url: '/me/contact-prefs', method: 'PUT', body }),
      invalidatesTags: ['Onboarding'],
    }),
    // "Where do you buy vegetables today?" — asked once after joining a community.
    getCurrentSource: b.query({ query: () => '/me/current-source', providesTags: ['Onboarding'] }),
    answerCurrentSource: b.mutation({
      // A key (or null for the X), or { answer, otherText } when "Somewhere else" came with words.
      query: (arg) => ({
        url: '/me/current-source',
        method: 'POST',
        body: arg && typeof arg === 'object' ? arg : { answer: arg },
      }),
      invalidatesTags: ['Onboarding'],
    }),
    getFirstOrder: b.query({
      query: () => '/growth/first-order',
      providesTags: ['Growth', 'Orders'],
    }),
    getWaitlist: b.query({
      query: (q = '') => `/growth/waitlist${q ? `?q=${encodeURIComponent(q)}` : ''}`,
      providesTags: ['Waitlist'],
    }),
    joinWaitlist: b.mutation({
      query: (id) => ({ url: `/growth/waitlist/${id}/join`, method: 'POST', body: {} }),
      invalidatesTags: ['Waitlist'],
    }),
    leaveWaitlist: b.mutation({
      query: (id) => ({ url: `/growth/waitlist/${id}/join`, method: 'DELETE' }),
      invalidatesTags: ['Waitlist'],
    }),
    requestCommunity: b.mutation({
      query: (body) => ({ url: '/growth/community-requests', method: 'POST', body }),
      invalidatesTags: ['Waitlist'],
    }),
    // ---- Rapture7 rows 9, 10, 22 (9 Dec 2026): second-order offer, reminder mute, tomorrow's
    // basket. The server alone decides the offer; the app only shows what comes back.
    getNudges: b.query({ query: () => '/nudges', providesTags: ['Nudges', 'Orders'] }),
    offerPopupSeen: b.mutation({
      query: () => ({ url: '/nudges/offer-popup-seen', method: 'POST', body: {} }),
      invalidatesTags: ['Nudges'],
    }),
    setNudgePrefs: b.mutation({
      query: (body) => ({ url: '/nudges/prefs', method: 'PUT', body }),
      invalidatesTags: ['Nudges'],
    }),
    getTomorrowBasket: b.query({
      query: (/** @type {string|undefined} */ date) =>
        `/nudges/tomorrow-basket${date ? `?date=${encodeURIComponent(date)}` : ''}`,
      providesTags: ['Nudges', 'Orders'],
    }),
    getReview: b.query({
      query: (orderId) => `/orders/${orderId}/review`,
      providesTags: (_r, _e, id) => [{ type: 'Review', id }],
    }),
    saveReview: b.mutation({
      query: ({ orderId, ...body }) => ({ url: `/orders/${orderId}/review`, method: 'PUT', body }),
      invalidatesTags: (_r, _e, { orderId }) => [{ type: 'Review', id: orderId }],
    }),
    // ---- microgreens weekly subscriptions (mirrors apps/api/src/routes/subscriptions.js) ----
    subPlans: b.query({ query: () => '/subscriptions/plans', providesTags: ['Subscriptions'] }),
    subPlan: b.query({
      query: (id) => `/subscriptions/plans/${id}`,
      providesTags: (_r, _e, id) => [{ type: 'Subscriptions', id }],
    }),
    mySubscriptions: b.query({
      query: () => '/subscriptions/mine',
      providesTags: ['Subscriptions'],
    }),
    enrollSubscription: b.mutation({
      query: (body) => ({ url: '/subscriptions', method: 'POST', body }),
      invalidatesTags: ['Subscriptions', 'Wallet'],
    }),
    // One-tap renewal (M9): mints a payment intent for next month, settled through the same
    // /payments/verify leg as enrol; capture extends the subscription.
    renewSubscription: b.mutation({
      query: (id) => ({ url: `/subscriptions/${id}/renew`, method: 'POST', body: {} }),
      invalidatesTags: ['Subscriptions', 'Wallet'],
    }),
    // skip | pause | resume | changeSize — the route switches on body.action.
    updateSubscription: b.mutation({
      query: ({ id, ...body }) => ({ url: `/subscriptions/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Subscriptions', 'Wallet'],
    }),
    cancelSubscription: b.mutation({
      query: (id) => ({ url: `/subscriptions/${id}`, method: 'DELETE' }),
      // A cancel refunds un-sown boxes to the wallet, so the wallet is stale too.
      invalidatesTags: ['Subscriptions', 'Wallet'],
    }),
    subFeedback: b.mutation({
      query: ({ id, ...body }) => ({ url: `/subscriptions/${id}/feedback`, method: 'POST', body }),
      invalidatesTags: ['Subscriptions'],
    }),
  }),
});

export const {
  useGetLeaderboardQuery,
  useGetLeaderboardCompareQuery,
  useGetLeaderboardProfileQuery,
  useSaveLeaderboardProfileMutation,
  useGetStandingOrderQuery,
  useSaveStandingOrderMutation,
  usePauseStandingOrderMutation,
  useResumeStandingOrderMutation,
  useRemoveStandingOrderMutation,
  useGetNudgesQuery,
  useOfferPopupSeenMutation,
  useSetNudgePrefsMutation,
  useGetTomorrowBasketQuery,
  useLazyGetTomorrowBasketQuery,
  useGetDeletionStatusQuery,
  useRequestDeletionCodeMutation,
  useConfirmDeletionMutation,
  useGetTicketsQuery,
  useGetTicketQuery,
  useCreateTicketMutation,
  useReplyTicketMutation,
  useGetInviteQuery,
  useCheckCodeMutation,
  usePostInstallSourceMutation,
  useTrackEventMutation,
  useGetFirstOrderQuery,
  useGetContactPrefsQuery,
  useSaveContactPrefsMutation,
  useGetCurrentSourceQuery,
  useAnswerCurrentSourceMutation,
  useGetWaitlistQuery,
  useJoinWaitlistMutation,
  useLeaveWaitlistMutation,
  useRequestCommunityMutation,
  useGetReviewQuery,
  useSaveReviewMutation,
  useSubPlansQuery,
  useSubPlanQuery,
  useMySubscriptionsQuery,
  useEnrollSubscriptionMutation,
  useRenewSubscriptionMutation,
  useUpdateSubscriptionMutation,
  useCancelSubscriptionMutation,
  useSubFeedbackMutation,
  useRequestOtpMutation,
  useVerifyOtpMutation,
  useLogoutMutation,
  useConsentStatusQuery,
  useConsentSaveMutation,
  useGetMeQuery,
  useUpdateMeMutation,
  useDeleteAccountMutation,
  useRequestMobileChangeMutation,
  useVerifyMobileChangeMutation,
  useGetCommunitiesQuery,
  useGetAddressesQuery,
  useCreateAddressMutation,
  useSetDefaultAddressMutation,
  useUpdateAddressMutation,
  useDeleteAddressMutation,
  useCheckDemandMutation,
  useGetDemandSubscriptionsQuery,
  useSubscribeDemandMutation,
  useRemoveDemandSubscriptionMutation,
  useGetCatalogQuery,
  useGetCouponsQuery,
  useGetSupportQuery,
  useSearchCatalogQuery,
  useLazySearchCatalogQuery,
  useGetProductQuery,
  useGetProductKnowledgeQuery,
  useGetCartQuery,
  useQuoteItemsQuery,
  useSetCartItemMutation,
  useRemoveCartItemMutation,
  useApplyCouponMutation,
  useRemoveCouponMutation,
  useGetWindowsQuery,
  usePlaceOrderMutation,
  useGetOrdersQuery,
  useGetOrderQuery,
  useCancelOrderMutation,
  useAddItemsToOrderMutation,
  // WP-2: take items off an order before the cut-off (used by the order screen).
  useRemoveItemsFromOrderMutation,
  useReportOrderIssueMutation,
  useGetWalletQuery,
  useCreateTopupMutation,
  useVerifyPaymentMutation,
  useReleasePaymentMutation,
  useRegisterDeviceMutation,
  useGetNotificationsQuery,
  useGetUnreadCountQuery,
  useMarkNotificationReadMutation,
  useMarkAllNotificationsReadMutation,
  useAiPlanMutation,
  useAiIdentifyMutation,
  useMealDayQuery,
  useMealRangeQuery,
  useMealPlanQuery,
  useLazyMealPlanQuery,
  useMealPlanSaveMutation,
  useMealHouseholdQuery,
  useMealHouseholdSaveMutation,
  useMealLogMutation,
  useMealCorrectMutation,
  useMealDeleteMutation,
  useMealStreakQuery,
  useMealFoodsQuery,
  useMealCheckinMutation,
  useMealPhotoMutation,
  useMealAdherenceQuery,
} = api;
