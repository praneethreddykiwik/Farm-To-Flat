/**
 * Role-based access catalog for the staff app experience. A phone number assigned one of these
 * roles on the admin panel opens the app straight into that role's surface instead of the normal
 * customer app. Managed on the admin "Access & roles" page; the app reads it via
 * GET /api/v1/access/resolve at login (NOT wired into the app yet — this is the ready seam).
 *
 * `sections` are the app surfaces the role may see (they map to the admin screens the operator
 * already knows: dashboard, products, pricing, communities, orders, procurement, fulfilment,
 * statistics — plus 'ai' for the planner button and 'customer' for the shopping side).
 */

/** @type {[string, ...string[]]} */
export const ROLES = ['SUPER_ADMIN', 'ADMIN', 'PROCUREMENT', 'FULFILMENT', 'GROWER'];

const ALL_OPERATOR = [
  'dashboard',
  'products',
  'pricing',
  'communities',
  'orders',
  'procurement',
  'fulfilment',
  'statistics',
];

export const ROLE_META = {
  SUPER_ADMIN: {
    label: 'Super admin',
    sections: [...ALL_OPERATOR, 'ai', 'customer'],
    ai: true,
    description:
      'Everything — all operator screens, the AI planner, and the customer shopping app.',
  },
  ADMIN: {
    label: 'Admin',
    sections: ALL_OPERATOR,
    ai: false,
    description:
      'All operator screens (dashboard, products, pricing, communities, orders, procurement, fulfilment, statistics).',
  },
  PROCUREMENT: {
    label: 'Procurement',
    sections: ['procurement'],
    ai: false,
    description: 'Only the procurement buy-list — for the purchasing team.',
  },
  FULFILMENT: {
    label: 'Fulfilment / delivery',
    sections: ['fulfilment'],
    ai: false,
    description:
      'Only the fulfilment board — packing + delivery details (flat, window) for the delivery team.',
  },
  // The microgreens grower (M15, R22). Its own surface in the app — today's sowing list, the next
  // 14 days of deliveries, tomorrow's harvest/pack list, label data — and NOTHING else: the single
  // 'grower' section matches no admin route, so this role can never reach the admin API (the grower
  // screens talk to the separate /api/v1/grower router, which admits GROWER only). The grower sees
  // pack, size, grams, dates, order code and community — never a household name, number, address,
  // payment or price (R29). Assigned to a phone number on the Access page, one grower at launch.
  GROWER: {
    label: 'Grower',
    sections: ['grower'],
    ai: false,
    description:
      'Only the grower screens — what to sow, harvest and hand over each day. No household names, numbers or prices.',
  },
  // Rapture7 (the launch agency) needs to read orders, households and the weekly numbers without
  // being able to change anything or see who the customers are (App Build List item 7, 1 Dec 2026).
  // Granted to a Google address only (ADMIN_GOOGLE_EMAILS or the console's "Who can access admin"
  // list), never to a phone number: the staff app has no read-only surface. What it may open is
  // decided in routes/admin/auth.js (viewerMayAccess) and what it sees in lib/viewer-mask.js.
  VIEWER: {
    label: 'View only',
    sections: [],
    ai: false,
    googleOnly: true,
    description:
      'Reads orders, households and reports. Cannot change anything; names, phone numbers and flats are hidden.',
  },
};

/** Roles that may be given to a phone number on the Access page (the staff app's roles). */
export const isPhoneRole = (role) => !!ROLE_META[role] && !ROLE_META[role].googleOnly;

/** Effective AI-button access = the role grants it, or the member is individually enabled. */
export const hasAi = (role, aiAccessFlag) => !!(ROLE_META[role]?.ai || aiAccessFlag);

/** What a staff member resolves to for the app: role, its screens, and AI visibility. */
export function resolveAccess(role, aiAccessFlag) {
  const meta = ROLE_META[role];
  if (!meta || meta.googleOnly)
    return { isStaff: false, role: null, sections: [], aiAccess: false };
  return {
    isStaff: true,
    role,
    roleLabel: meta.label,
    sections: meta.sections,
    aiAccess: hasAi(role, aiAccessFlag),
  };
}
