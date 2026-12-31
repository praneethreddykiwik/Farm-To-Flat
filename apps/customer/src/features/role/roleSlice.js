import { createSelector, createSlice } from '@reduxjs/toolkit';

/**
 * Staff role for the app experience. Mirrors apps/api/src/lib/roles.js. A phone number assigned a
 * role on the admin panel opens the app into that role's tools instead of the customer shopping app.
 * `role: null` = a normal customer. `devRole` is a local preview override (Profile → Preview as).
 */
const ALL_OPERATOR = ['dashboard', 'orders', 'procurement', 'fulfilment', 'statistics'];
export const ROLE_META = {
  SUPER_ADMIN: { label: 'Super admin', sections: [...ALL_OPERATOR, 'ai', 'customer'], ai: true },
  ADMIN: { label: 'Admin', sections: ALL_OPERATOR, ai: false },
  PROCUREMENT: { label: 'Procurement', sections: ['procurement'], ai: false },
  FULFILMENT: { label: 'Fulfilment', sections: ['fulfilment'], ai: false },
  // The microgreens grower (M15): its own surface, nothing else. Mirrors apps/api/src/lib/roles.js.
  GROWER: { label: 'Grower', sections: ['grower'], ai: false },
};

const initialState = {
  resolved: false,
  role: null, // from the server for the signed-in number
  roleLabel: null,
  sections: [],
  aiAccess: false,
  // WP-6: the meal planner, from the server — allowed, or allowed once the consent is accepted.
  planner: { allowed: false, needsConsent: false },
  devRole: null, // local preview override
};

const roleSlice = createSlice({
  name: 'role',
  initialState,
  reducers: {
    roleResolved(state, action) {
      const r = action.payload || {};
      state.resolved = true;
      state.role = r.isStaff ? r.role : null;
      state.roleLabel = r.roleLabel || null;
      state.sections = r.sections || [];
      state.aiAccess = !!r.aiAccess;
      state.planner = {
        allowed: !!r.planner?.allowed,
        needsConsent: !!r.planner?.needsConsent,
      };
    },
    plannerUpdated(state, action) {
      const p = action.payload || {};
      state.planner = { allowed: !!p.allowed, needsConsent: !!p.needsConsent };
    },
    roleResolveFailed(state) {
      state.resolved = true; // treat as a normal customer if we can't resolve
    },
    setDevRole(state, action) {
      state.devRole = action.payload; // 'SUPER_ADMIN' | ... | null
    },
    roleCleared() {
      return initialState;
    },
  },
  // Any sign-in / sign-out resets the role so it re-resolves for the new number. String action
  // types avoid a circular import with authSlice.
  extraReducers: (builder) => {
    builder.addCase('auth/signedIn', (state) => ({ ...initialState, devRole: state.devRole }));
    builder.addCase('auth/signedOut', () => initialState);
  },
});

export const { roleResolved, roleResolveFailed, setDevRole, roleCleared, plannerUpdated } =
  roleSlice.actions;
export default roleSlice.reducer;

export const selectRoleState = (s) => s.role;
/**
 * Effective role: a local preview override wins, else the resolved server role.
 *
 * Memoised. It used to build a fresh object on every call, so every component reading it — the
 * route guard included — re-rendered on EVERY store update, cart taps and all, whether or not the
 * role had changed. The same slice in now gives the same object out.
 */
export const selectEffectiveRole = createSelector([selectRoleState], (r) => {
  const dev = r.devRole;
  if (dev) return { role: dev, ...ROLE_META[dev], resolved: true, aiAccess: ROLE_META[dev].ai };
  return {
    role: r.role,
    label: r.roleLabel,
    sections: r.sections,
    ai: ROLE_META[r.role]?.ai,
    aiAccess: r.aiAccess,
    resolved: r.resolved,
  };
});
export const selectIsStaff = (s) => !!selectEffectiveRole(s).role;
// AI is super-admin only. Customers never see it, and neither do admin / procurement / fulfilment —
// the whole AI planner (Dietitian tab, profile entry, plan features) is hidden for everyone else.
export const selectAiVisible = (s) => selectEffectiveRole(s).role === 'SUPER_ADMIN';
/**
 * WP-6: the meal planner and tracker. Super admin as before, plus customers the server allows
 * (the owner opened it and they accepted the consent). The server checks the same on every call.
 */
export const selectPlannerAllowed = (s) => selectAiVisible(s) || !!s.role?.planner?.allowed;
/** Asked for the consent: the tab shows, and the planner screen asks first. */
export const selectPlannerNeedsConsent = (s) =>
  !selectPlannerAllowed(s) && !!s.role?.planner?.needsConsent;
/** The Plan tab is shown to anyone allowed, or anyone who could be once they accept. */
export const selectPlannerTab = (s) => selectPlannerAllowed(s) || selectPlannerNeedsConsent(s);
