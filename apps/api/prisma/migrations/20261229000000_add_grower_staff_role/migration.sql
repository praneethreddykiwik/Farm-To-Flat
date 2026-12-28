-- Add the GROWER value to the StaffRole enum (microgreens grower app, M15 / R22).
--
-- The grower feature is OFF until an admin adds a grower phone number on the Access page, and adding
-- one writes a staff row with role = 'GROWER'. That write needs this enum value to exist in Postgres
-- first, so the OWNER must apply this before adding the first grower number. Nothing else in the app
-- depends on it, so applying it early is harmless and changes nothing visible.
--
-- Postgres runs `ALTER TYPE ... ADD VALUE` outside a transaction. Prisma's `migrate deploy` handles
-- that; if applying by hand with `prisma db push`, the schema change is picked up the same way.
ALTER TYPE "StaffRole" ADD VALUE IF NOT EXISTS 'GROWER';
