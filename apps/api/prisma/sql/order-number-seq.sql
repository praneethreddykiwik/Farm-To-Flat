-- Collision-proof order numbers across API instances (slice 1 of the multi-server move).
--
-- The app formats every order number as F2F-<n>. That <n> used to come from a single server's
-- in-memory counter — fine on one box, but with a second server each would hand out the same <n>,
-- so two different orders could print the same F2F-####. This moves the source of truth into one
-- Postgres SEQUENCE: nextval() is atomic, so no two instances can ever draw the same number.
--
-- Idempotent and safe to re-run on every schema push: it only ever raises the sequence, never lowers
-- it below the highest F2F-<n> already issued (or below the historical base of 4210). Statements are
-- separated by the `--;;` markers that apply-order-seq.mjs splits on.
--;;
CREATE SEQUENCE IF NOT EXISTS order_number_seq AS bigint;
--;;
-- Seed the sequence above the highest order number already stored (and above the base of 4210), so a
-- freshly created sequence can never reissue a number a real order already holds. GREATEST(...,
-- last_value) makes a re-run a no-op once the sequence has moved past those. is_called = true means
-- the next nextval() returns the seeded value + 1.
SELECT setval(
  'order_number_seq',
  GREATEST(
    4210,
    COALESCE(
      (SELECT MAX(CAST(substring("orderNumber" FROM 5) AS bigint))
         FROM "Order"
        WHERE "orderNumber" ~ '^F2F-[0-9]+$'),
      0
    ),
    (SELECT last_value FROM order_number_seq)
  ),
  true
);
