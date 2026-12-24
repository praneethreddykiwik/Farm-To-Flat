/**
 * In-memory store for staff access grants: phone number -> role (+ AI-button access). Managed on
 * the admin panel; resolved by the app at login. The Prisma build backs this with a `staff` table.
 * One number maps to at most one role (unique mobile). Not the same as customer accounts.
 */
import { id } from './lib/ids.js';
import { IS_PROD } from './lib/env.js';
import { ROLE_META, isPhoneRole } from './lib/roles.js';
import { persist } from './persistence.js';

/** @type {Map<string, any>} id -> staff */
const staff = new Map();

/**
 * Canonicalise a mobile to the bare 10-digit form the customer login stores (strip +91 / leading 0 /
 * non-digits). Applied on BOTH sides of the lookup so a staff row saved with a country code — or an
 * older row already stored that way — still resolves at sign-in. Mirrors lib/validators.js `mobile`.
 */
const normMobile = (m) => {
  let d = String(m ?? '').replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
  if (d.length > 10 && d.startsWith('0')) d = d.replace(/^0+/, '');
  return d;
};

const byMobile = (mobile) => {
  const q = normMobile(mobile);
  return [...staff.values()].find((s) => normMobile(s.mobile) === q);
};

/** Replace the seeded staff with the rows loaded from Supabase at boot. */
export function hydrateStaff(rows) {
  if (!rows?.length) return;
  staff.clear();
  for (const r of rows) staff.set(r.id, { ...r });
}

// Seed example staff so every role works the moment the API boots in dev. NEVER in production: these
// are well-known numbers (they are in the repo) that map straight to SUPER_ADMIN, and they used to be
// live whenever the staff table was empty. Production staff come only from the database.
(function seed() {
  if (IS_PROD) return;
  const seeded = [
    { mobile: '9999900001', name: 'Owner (example)', role: 'SUPER_ADMIN', aiAccess: true },
    { mobile: '9848033333', name: 'Admin (example)', role: 'ADMIN', aiAccess: false },
    { mobile: '9848011111', name: 'Procurement (example)', role: 'PROCUREMENT', aiAccess: false },
    { mobile: '9848022222', name: 'Fulfilment (example)', role: 'FULFILMENT', aiAccess: false },
  ];
  for (const row of seeded) {
    const s = { id: id('stf', 8), ...row, createdAt: new Date().toISOString() };
    staff.set(s.id, s);
  }
})();

export const listStaff = () => [...staff.values()].sort((a, b) => a.role.localeCompare(b.role));
export const getStaff = (sid) => staff.get(sid) || null;
export const findStaffByMobile = (mobile) => byMobile(mobile) || null;

/** @returns {StoreResult<{ staff: any }>} */
export function addStaff({ mobile, role, name, aiAccess }) {
  const canonical = normMobile(mobile);
  if (!/^[6-9]\d{9}$/.test(canonical))
    return {
      error: { status: 422, code: 'VALIDATION', message: 'Enter a valid 10-digit mobile number.' },
    };
  // A Google-only role (View only) has no surface in the staff app, so it is never a phone's role.
  if (!isPhoneRole(role))
    return { error: { status: 422, code: 'VALIDATION', message: 'Choose a valid role.' } };
  if (byMobile(canonical))
    return {
      error: {
        status: 409,
        code: 'MOBILE_TAKEN',
        message: 'That number already has a role. Edit it instead.',
      },
    };
  const s = {
    id: id('stf', 8),
    mobile: canonical,
    name: name?.trim() || null,
    role,
    aiAccess: aiAccess ?? ROLE_META[role].ai,
    createdAt: new Date().toISOString(),
  };
  staff.set(s.id, s);
  persist.staffUpsert(s);
  return { staff: s };
}

export function updateStaff(sid, patch) {
  const s = staff.get(sid);
  if (!s) return null;
  if (patch.role && isPhoneRole(patch.role)) s.role = patch.role;
  if (patch.name !== undefined) s.name = patch.name?.trim() || null;
  if (patch.aiAccess !== undefined) s.aiAccess = !!patch.aiAccess;
  persist.staffUpsert(s);
  return s;
}

export function removeStaff(sid) {
  persist.staffDelete(sid);
  return staff.delete(sid);
}
