-- Adds subscription tiers and draft organisations (saved from the setup form before provisioning).

-- CreateEnum
CREATE TYPE "SubscriptionTier" AS ENUM ('ENTERPRISE_PLUS', 'STANDARD', 'PILOT_TRIAL');

-- CreateEnum
CREATE TYPE "OrganisationStatus" AS ENUM ('DRAFT', 'ACTIVE');

-- AlterTable
ALTER TABLE "organisations" ADD COLUMN     "draft_admin_email" TEXT,
ADD COLUMN     "draft_admin_name" TEXT,
ADD COLUMN     "provisioned_at" TIMESTAMP(3),
ADD COLUMN     "status" "OrganisationStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN     "subscription_tier" "SubscriptionTier",
ALTER COLUMN "slug" DROP NOT NULL;

-- Organisations created before drafts existed were provisioned when created.
UPDATE "organisations" SET "provisioned_at" = "created_at" WHERE "status" = 'ACTIVE';

-- Only drafts may be missing a tenant URL slug.
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_active_slug_check" CHECK (
    "status" = 'DRAFT' OR "slug" IS NOT NULL
);
