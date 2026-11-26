import { z } from 'zod';
import { emailField } from '../auth/auth.schemas.js';
import { SUBSCRIPTION_TIER_KEYS, FEATURE_KEYS } from '../../lib/subscriptionTiers.js';

// Subdomains BICMAS needs for itself (slug -> <slug>.bicmas.com).
export const RESERVED_SLUGS = Object.freeze([
  'www',
  'app',
  'api',
  'admin',
  'auth',
  'login',
  'mail',
  'email',
  'smtp',
  'ftp',
  'static',
  'assets',
  'cdn',
  'docs',
  'help',
  'support',
  'status',
  'blog',
  'dev',
  'staging',
  'test',
  'demo',
  'bicmas',
  'portal',
  'dashboard',
  'billing',
  'security',
]);

const isBlank = (v) => typeof v === 'string' && v.trim() === '';

// Form inputs left blank arrive as "". When creating, blank means "not provided".
const blankToUndefined = (schema) => z.preprocess((v) => (isBlank(v) ? undefined : v), schema);

// When editing a draft, a field the user emptied should be cleared, so blank means null.
const blankToNull = (schema) => z.preprocess((v) => (isBlank(v) ? null : v), schema);

const nameField = z.string().trim().min(1, 'Legal entity name is required').max(200);

export const slugField = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, 'Slug must be at least 2 characters')
  .max(60, 'Slug must be at most 60 characters')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens')
  .refine((slug) => !RESERVED_SLUGS.includes(slug), 'This slug is reserved');

const tierField = z.enum(SUBSCRIPTION_TIER_KEYS, {
  error: `Subscription tier must be one of: ${SUBSCRIPTION_TIER_KEYS.join(', ')}`,
});
const adminNameField = z.string().trim().min(1, 'Admin name is required').max(200);

// The ticked feature boxes. Omit to use the tier's defaults.
const featuresField = z.array(
  z.enum(FEATURE_KEYS, { error: `Feature must be one of: ${FEATURE_KEYS.join(', ')}` }),
);

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
export const adminParams = idParams.extend({ userId: z.uuid({ error: 'Invalid user id' }) });

// "Provision Resources" on a new form: everything is required.
export const createOrganisationSchema = z.object({
  name: nameField,
  // Generated from the name when omitted.
  slug: blankToUndefined(slugField.optional()),
  subscriptionTier: tierField,
  features: featuresField.optional(),
  admin: z.object({ name: adminNameField, email: emailField }),
});

// "Save Draft" on a new form: only the name is required.
export const createDraftSchema = z.object({
  name: nameField,
  slug: blankToUndefined(slugField.optional()),
  subscriptionTier: blankToUndefined(tierField.optional()),
  features: featuresField.optional(),
  admin: z
    .object({
      name: blankToUndefined(adminNameField.optional()),
      email: blankToUndefined(emailField.optional()),
    })
    .optional(),
});

// Editing a draft (all fields) or an active organisation (name, tier, isActive).
// The service rejects fields that do not apply to the organisation's status.
// For drafts, send null or "" to clear a field; omit it to leave it unchanged.
export const updateOrganisationSchema = z
  .object({
    name: nameField.optional(),
    slug: blankToNull(slugField.nullable().optional()),
    subscriptionTier: blankToNull(tierField.nullable().optional()),
    features: featuresField.optional(),
    isActive: z.boolean().optional(),
    admin: z
      .object({
        name: blankToNull(adminNameField.nullable().optional()),
        email: blankToNull(emailField.nullable().optional()),
      })
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');

export const listQuery = z.object({
  status: z.enum(['draft', 'active', 'suspended']).optional(),
});

export const slugAvailabilityQuery = z.object({ slug: z.string({ error: 'slug is required' }) });
