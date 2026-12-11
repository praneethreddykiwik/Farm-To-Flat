/**
 * The seed sells meat and eggs (section cat_meat). The real app keeps that section shut until its
 * checks are ticked (lib/category-gates.js, build list row 40); tests that are about something
 * else — carts, orders, payments — tick them first so the seed items stay on sale.
 */
import { GATE_KINDS, saveGate } from '../../src/lib/category-gates.js';

export async function openMeatSection() {
  const checks = Object.fromEntries(GATE_KINDS.MEAT.checks.map(([k]) => [k, true]));
  await saveGate('MEAT', { checks });
}
