-- Every patient/staff account, catalog item and touch-base setting now belongs to one admin.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "ownerId" INTEGER;

-- AlterTable
ALTER TABLE "Medication" ADD COLUMN "ownerId" INTEGER;

-- AlterTable: was a single shared row (id = 1), now one row per admin
CREATE SEQUENCE "TouchBaseSettings_id_seq";
SELECT setval('"TouchBaseSettings_id_seq"', GREATEST((SELECT COALESCE(MAX("id"), 0) FROM "TouchBaseSettings"), 1));
ALTER TABLE "TouchBaseSettings" ADD COLUMN "ownerId" INTEGER,
ALTER COLUMN "id" SET DEFAULT nextval('"TouchBaseSettings_id_seq"');
ALTER SEQUENCE "TouchBaseSettings_id_seq" OWNED BY "TouchBaseSettings"."id";

-- Existing data stays with the current admin. This only happens automatically when there is
-- exactly one admin; otherwise there's no safe way to guess, so the data is left unowned
-- (hidden from everyone, nothing deleted) until `npm run admin -- claim-unowned` assigns it.
DO $$
DECLARE
  sole_admin INTEGER;
BEGIN
  IF (SELECT COUNT(*) FROM "User" WHERE "role" = 'ADMIN') = 1 THEN
    SELECT "id" INTO sole_admin FROM "User" WHERE "role" = 'ADMIN';
    UPDATE "User" SET "ownerId" = sole_admin WHERE "role" <> 'ADMIN';
    UPDATE "Medication" SET "ownerId" = sole_admin;
    UPDATE "TouchBaseSettings" SET "ownerId" = sole_admin WHERE "id" = 1;
  END IF;
END $$;

-- CreateIndex
CREATE INDEX "User_ownerId_idx" ON "User"("ownerId");

-- CreateIndex
CREATE INDEX "Medication_ownerId_idx" ON "Medication"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "TouchBaseSettings_ownerId_key" ON "TouchBaseSettings"("ownerId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Medication" ADD CONSTRAINT "Medication_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TouchBaseSettings" ADD CONSTRAINT "TouchBaseSettings_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
