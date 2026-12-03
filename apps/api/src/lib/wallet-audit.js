/**
 * Where a wallet's money came from. READ-ONLY.
 *
 * A wallet balance is a promise to deliver goods. Some of it was paid for through Razorpay; some
 * was given (a referral reward, a goodwill credit by staff) and some is left over from testing.
 * Before launch the owner needs to tell these apart, because a test balance spent on a real order
 * is goods given away. This sorts every credit by its source and never changes anything.
 */

/** @param {any} e a wallet entry  @returns {'GATEWAY'|'MOCK'|'REFERRAL'|'STAFF'|'ORDER_REFUND'|'UNKNOWN'} */
export function creditKind(e) {
  const ref = String(e.reference || '');
  if (e.source === 'TOPUP') return ref.startsWith('pay_rzp_') ? 'MOCK' : 'GATEWAY';
  if (e.source === 'REFUND')
    // A late Razorpay payment handed back as credit is cash; an order's own wallet spend coming
    // back is not new money.
    return ref.endsWith(':gateway') || ref.includes(':addition:') ? 'GATEWAY' : 'ORDER_REFUND';
  if (e.source === 'REFERRAL') return 'REFERRAL';
  if (e.source === 'ADJUSTMENT') return 'STAFF';
  return 'UNKNOWN';
}

/**
 * @param {any[]} ledger entries, any order
 * @returns {{ gatewayPaise:number, mockPaise:number, referralPaise:number, staffCreditPaise:number,
 *   staffDebitPaise:number, unknownPaise:number, spentPaise:number, orderRefundPaise:number,
 *   firstGatewayAt:string|null, lastAt:string|null, backing:'CASH'|'NO_CASH'|'MIXED' }}
 */
export function summariseWallet(ledger) {
  const s = {
    gatewayPaise: 0,
    mockPaise: 0,
    referralPaise: 0,
    staffCreditPaise: 0,
    staffDebitPaise: 0,
    unknownPaise: 0,
    spentPaise: 0,
    orderRefundPaise: 0,
    firstGatewayAt: null,
    lastAt: null,
  };
  for (const e of ledger || []) {
    const amount = Number(e.amountPaise) || 0;
    const at = e.createdAt ? String(e.createdAt) : null;
    if (at && (!s.lastAt || at > s.lastAt)) s.lastAt = at;
    if (e.direction === 'DEBIT') {
      if (e.source === 'ADJUSTMENT') s.staffDebitPaise += amount;
      else s.spentPaise += amount;
      continue;
    }
    const kind = creditKind(e);
    if (kind === 'GATEWAY') {
      s.gatewayPaise += amount;
      if (at && (!s.firstGatewayAt || at < s.firstGatewayAt)) s.firstGatewayAt = at;
    } else if (kind === 'MOCK') s.mockPaise += amount;
    else if (kind === 'REFERRAL') s.referralPaise += amount;
    else if (kind === 'STAFF') s.staffCreditPaise += amount;
    else if (kind === 'ORDER_REFUND') s.orderRefundPaise += amount;
    else s.unknownPaise += amount;
  }
  const given = s.mockPaise + s.referralPaise + s.staffCreditPaise + s.unknownPaise;
  const backing = s.gatewayPaise === 0 ? 'NO_CASH' : given === 0 ? 'CASH' : 'MIXED';
  return { ...s, backing };
}
