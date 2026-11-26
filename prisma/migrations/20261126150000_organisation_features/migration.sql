-- Per-tenant feature switches. Each organisation starts with its subscription tier's defaults.

-- AlterTable
ALTER TABLE "organisations" ADD COLUMN     "features" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Give existing organisations their tier's default features (see src/lib/subscriptionTiers.js).
UPDATE "organisations" SET "features" = CASE "subscription_tier"
    WHEN 'ENTERPRISE_PLUS' THEN ARRAY['ai_coaching', 'ld_library', 'assessments', 'talent_assessment', 'reports', 'multi_bu', 'saml']
    WHEN 'STANDARD' THEN ARRAY['ld_library', 'assessments', 'reports']
    WHEN 'PILOT_TRIAL' THEN ARRAY['ai_coaching', 'assessments', 'reports']
    ELSE ARRAY[]::TEXT[]
END;
