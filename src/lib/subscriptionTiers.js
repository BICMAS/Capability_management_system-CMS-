/**
 * Features a tenant can have switched on. Each tier comes with a default set, and a super admin
 * can add or remove features for an individual customer. Routes for a feature are guarded with
 * requireFeature('<key>') (src/middleware/auth.js).
 *
 * Order here is the order shown in the setup form.
 */
export const FEATURES = Object.freeze({
  ai_coaching: {
    label: 'AI Coaching',
    description: 'AI Coaching workspace with the talking avatar coach',
  },
  ld_library: {
    label: 'L&D Library',
    description: 'Capability resource library and development plans',
  },
  assessments: {
    label: 'Assessments',
    description: 'Capability assessment cycles and evidence verification for employees',
  },
  talent_assessment: {
    label: 'Talent Assessment',
    description: 'Recruitment: vacancies, candidate assessments and AI-avatar interviews',
  },
  reports: {
    label: 'Reports',
    description: 'Insights dashboards and exportable reports',
  },
  multi_bu: {
    label: 'Multi-BU',
    description: 'Several business units inside one tenant',
  },
  saml: {
    label: 'SAML',
    description: "Sign-in through the customer's own identity provider (configured after provisioning)",
  },
});

export const FEATURE_KEYS = Object.freeze(Object.keys(FEATURES));

/**
 * Subscription tiers. Keys match the SubscriptionTier enum in prisma/schema.prisma;
 * order here is the order shown in the dropdown.
 */
export const SUBSCRIPTION_TIERS = Object.freeze({
  ENTERPRISE_PLUS: {
    label: 'Enterprise Plus',
    defaultFeatures: [...FEATURE_KEYS],
  },
  STANDARD: {
    label: 'Standard',
    defaultFeatures: ['ld_library', 'assessments', 'reports'],
  },
  PILOT_TRIAL: {
    label: 'Pilot / Trial',
    defaultFeatures: ['ai_coaching', 'assessments', 'reports'],
  },
});

export const SUBSCRIPTION_TIER_KEYS = Object.freeze(Object.keys(SUBSCRIPTION_TIERS));

/** The default features for a tier (empty when no tier is chosen yet). */
export function defaultFeaturesFor(tier) {
  return tier ? [...SUBSCRIPTION_TIERS[tier].defaultFeatures] : [];
}

/** Removes duplicates and unknown keys, and puts features in catalogue order. */
export function normaliseFeatures(features) {
  return FEATURE_KEYS.filter((key) => features.includes(key));
}

/** The tier list for the dropdown, with each tier's default features. */
export function listSubscriptionTiers() {
  return SUBSCRIPTION_TIER_KEYS.map((value) => ({
    value,
    label: SUBSCRIPTION_TIERS[value].label,
    defaultFeatures: [...SUBSCRIPTION_TIERS[value].defaultFeatures],
  }));
}

/** The feature checklist for the setup form. */
export function listFeatures() {
  return FEATURE_KEYS.map((key) => ({ key, ...FEATURES[key] }));
}
