-- Portal passwords encrypted at rest (src/lib/secret-box.ts, docs/GSTR9.md §5).
-- An encrypted password is longer than the 100 characters staff can type, so
-- the column is widened. Existing values are kept as they are; they are
-- encrypted by scripts/encrypt-credentials.mjs once CREDENTIALS_KEY is set.

-- AlterTable
ALTER TABLE "Credential" ALTER COLUMN "password" SET DATA TYPE VARCHAR(255);
