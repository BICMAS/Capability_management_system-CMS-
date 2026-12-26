-- AlterTable
ALTER TABLE "skills" ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'published';


-- The app showed inactive skills as drafts, so they become drafts.
UPDATE "skills" SET "status" = 'draft' WHERE "is_active" = false;
