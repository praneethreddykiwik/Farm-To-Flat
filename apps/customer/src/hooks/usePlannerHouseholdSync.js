import { useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useMealHouseholdQuery, useMealHouseholdSaveMutation } from '../api/api';
import { selectAuth } from '../features/auth/authSlice';
import { selectHousehold, setHousehold } from '../features/household/householdSlice';
import { selectPlannerAllowed } from '../features/role/roleSlice';

const same = (a, b) => !!a && !!b && a.adults === b.adults && a.children === b.children;

/**
 * Keeps the phone's "Who's eating at home?" counts and the meal planner's family counts in step
 * (Rapture7 row 8). Only while the planner is set to "My family" — "Just me" leaves the phone's
 * counts alone, and so does everyone who cannot see the planner (super admin only, for now).
 *
 *   - when the account's family counts arrive (sign-in, another phone changed them), the phone
 *     takes them: the account is the copy every phone shares;
 *   - when the counts are changed on this phone afterwards (Profile, basket), they are sent up.
 *
 * Mounted once, at the root, beside usePlanSync.
 */
export function usePlannerHouseholdSync() {
  const dispatch = useDispatch();
  const signedIn = useSelector(selectAuth).status === 'signedIn';
  const enabled = useSelector(selectPlannerAllowed) && signedIn;
  const phone = useSelector(selectHousehold);
  const { data } = useMealHouseholdQuery(undefined, { skip: !enabled });
  const [save] = useMealHouseholdSaveMutation();
  const server = data?.household;
  const family = server?.mode === 'family' && server.adults ? server : null;
  /** The counts the two copies last agreed on. */
  const agreed = useRef(/** @type {{adults:number, children:number}|null} */ (null));

  // 1. The account's counts arrive or change: the phone follows.
  useEffect(() => {
    if (!enabled || !family) {
      agreed.current = null;
      return;
    }
    const counts = { adults: family.adults, children: family.children || 0 };
    agreed.current = counts;
    if (!same(phone, counts)) dispatch(setHousehold(counts));
    // Only when the server's copy changes; phone edits go out through effect 2.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, family?.adults, family?.children, family?.updatedAt]);

  // 2. Changed on this phone after that: send it up.
  useEffect(() => {
    if (!enabled || !family || !phone || !agreed.current) return undefined;
    if (same(phone, agreed.current)) return undefined;
    const counts = { adults: phone.adults, children: phone.children };
    const timer = setTimeout(async () => {
      try {
        await save({ mode: 'family', ...counts }).unwrap();
        agreed.current = counts;
      } catch {
        // Offline or refused: the next change, or the next launch, tries again.
      }
    }, 1000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, phone?.adults, phone?.children, save]);
}
