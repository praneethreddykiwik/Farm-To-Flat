/**
 * Who may use the meal planner and the meal tracker (Rapture7 WP-6).
 *
 * Until now: AI-enabled staff only (super admin). The feature was written for everyone, but two
 * things had to exist before customers could use it (see routes/meals.js):
 *   1. the customer's consent to keeping their meal history and photos, and to those photos being
 *      sent to the vision provider — stored on the server, specific and withdrawable (DPDP Act
 *      2023). Kept here as OpsRecord kind `plannerConsent`, id = customerId;
 *   2. a nutrition professional's review of the dish table and wording — an owner step, not code.
 *
 * So customers get in only when BOTH:
 *   - the owner has switched it on: settings `planner.openToCustomers` (default OFF), and
 *   - this customer has accepted the current consent text (CONSENT_VERSION).
 * Staff with AI access keep the access they have today, consent or not.
 */
import { getCustomer } from '../customer-store.js';
import { findStaffByMobile } from '../access-store.js';
import { getOps, getSettings, putOps } from '../ops-store.js';
import { hasAi } from './roles.js';

/** Raise this when the consent wording changes: everyone is asked again. */
export const CONSENT_VERSION = 1;

/** @returns {{ allowed: boolean, needsConsent: boolean, open: boolean, staff: boolean }} */
export function plannerAccessFor(customerId) {
  const cust = customerId ? getCustomer(customerId) : null;
  const staff = cust ? findStaffByMobile(cust.mobile) : null;
  const isAiStaff = !!(staff && hasAi(staff.role, staff.aiAccess));
  const open = getSettings('planner').openToCustomers === true;
  if (isAiStaff) return { allowed: true, needsConsent: false, open, staff: true };
  if (!cust || !open) return { allowed: false, needsConsent: false, open, staff: false };
  const c = getOps('plannerConsent', customerId);
  const consented = !!(c && c.accepted === true && Number(c.version) >= CONSENT_VERSION);
  return { allowed: consented, needsConsent: !consented, open, staff: false };
}

/** Store the customer's answer. A withdrawal is kept as a record too, with its time. */
export async function recordPlannerConsent(customerId, accepted) {
  const doc = {
    accepted: !!accepted,
    version: CONSENT_VERSION,
    at: new Date().toISOString(),
  };
  await putOps('plannerConsent', customerId, doc);
  return doc;
}
