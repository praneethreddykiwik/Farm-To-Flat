/**
 * What to do when the payment sheet closes with an error (tracker 15 Dec 2026, rows 167 and 169).
 *
 * The gateway's error says "cancelled", "declined", or something the app cannot read (Android's
 * Back, a UPI app closed, a dropped connection). The unreadable case used to mean "the money may
 * have gone" every time: the order sat waiting for payment, the wallet money stayed held for up to
 * half an hour, and the customer landed on the order page — while the very same action, worded a
 * little differently by the gateway, put them back on their basket with the wallet returned.
 *
 * Now the server is asked (POST /payments/release). It checks the gateway's own record and releases
 * the payment only when no attempt is paid or still in progress. The customer then gets exactly
 * what a cancel gives. Anything else keeps the careful "checking your payment" path.
 */

/**
 * @param {'cancelled'|'failed'|'unknown'} kind  what classifyGatewayError made of the error
 * @param {(paymentId: string) => Promise<{ released?: boolean }>} release  calls the server
 * @param {string} paymentId
 * @returns {Promise<'cancelled'|'declined'|'checking'>}
 */
export async function outcomeAfterSheetError(kind, release, paymentId) {
  if (kind === 'cancelled') return 'cancelled';
  if (kind === 'failed') return 'declined';
  try {
    const r = await release(paymentId);
    return r?.released ? 'cancelled' : 'checking';
  } catch {
    // The server could not be asked: say nothing is decided yet, and let it settle by itself.
    return 'checking';
  }
}
