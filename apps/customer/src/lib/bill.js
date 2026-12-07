/**
 * The lines of a bill between the subtotal and the total: every fee the shop has set, and the tax.
 *
 * The server sends them ready to print — labels as the owner typed them in the console, amounts as
 * they were charged — for a basket being priced and for an order already placed alike. Nothing here
 * works a figure out; it only decides how the rows read.
 */

const pct = (bps) => `${Number((Number(bps) / 100).toFixed(2))}%`;

/**
 * The tax row's label, saying what the figure is a percentage of:
 * "GST 18%", "GST 18% on fees", "GST 5% on items, 18% on fees".
 * @param {string} [label]
 * @param {{goodsBps?:number, feeBps?:number, goodsPaise?:string|number, feesPaise?:string|number}|null} [rates]
 */
export function taxRowLabel(label, rates) {
  const name = label || 'GST';
  if (!rates) return name;
  const goods = Number(rates.goodsPaise) > 0;
  const fees = Number(rates.feesPaise) > 0;
  if (goods && fees)
    return Number(rates.goodsBps) === Number(rates.feeBps)
      ? `${name} ${pct(rates.goodsBps)}`
      : `${name} ${pct(rates.goodsBps)} on items, ${pct(rates.feeBps)} on fees`;
  if (goods) return `${name} ${pct(rates.goodsBps)} on items`;
  if (fees) return `${name} ${pct(rates.feeBps)} on fees`;
  return name;
}

/**
 * A placed order's fee and tax rows, in the order to print them. Delivery, when it was charged, is
 * one of the fee lines.
 * @param {any} order
 * @returns {{ key: string, label: string, paise: string|number }[]}
 */
export function orderBillRows(order) {
  if (!order) return [];
  let lines = order.chargeLines;
  // An order from a server that does not send the lines yet: delivery is the one fee it does name.
  if (!Array.isArray(lines))
    lines =
      Number(order.deliveryChargePaise) > 0
        ? [{ id: 'delivery', label: 'Delivery fee', amountPaise: order.deliveryChargePaise }]
        : [];
  const rows = lines
    .filter((l) => Number(l?.amountPaise) > 0)
    .map((l, i) => ({ key: String(l.id || `l${i}`), label: l.label, paise: l.amountPaise }));
  if (Number(order.taxPaise) > 0)
    rows.push({
      key: 'tax',
      label: taxRowLabel(order.taxLabel, order.taxRates),
      paise: order.taxPaise,
    });
  return rows;
}

/**
 * The row that says how a placed order is settled, or null when there is nothing true to say.
 *
 * It used to read "Paid via Razorpay ₹X" on every order that was not cash: over an order still
 * waiting for its payment (where X is what is asked for, not what was paid), and as "Paid via
 * Razorpay ₹0" over one the wallet covered in full. `gatewayAmountPaise` is the amount INTENDED for
 * the gateway (apps/api serialize.js `orderCustomer`), so the status decides the wording.
 * @param {any} order
 * @returns {{ label: string, paise: string|number } | null}
 */
export function orderPaymentRow(order) {
  if (!order) return null;
  if (order.paymentMethod === 'COD') return { label: 'Pay at the door', paise: order.codDuePaise };
  const amount = Number(order.gatewayAmountPaise);
  if (!(amount > 0)) return null;
  // A payment that failed bought nothing; whatever did arrive late is in the wallet, not here.
  if (order.status === 'PAYMENT_FAILED') return null;
  if (order.status === 'PENDING_PAYMENT')
    return { label: 'To pay', paise: order.gatewayAmountPaise };
  return { label: 'Paid via Razorpay', paise: order.gatewayAmountPaise };
}

/**
 * The lines of a past order to put back in the basket. A coupon's free gift is a ₹0 line on the
 * order (`free: true`); re-adding it would turn the gift into something the customer pays for.
 * @param {any[]} items
 */
export const reorderLines = (items) => (items || []).filter((it) => it && it.productId && !it.free);
