import { z } from 'zod';

import { countryName } from '../../lib/countries.js';
import { SKILL_CATEGORIES } from '../../lib/levels.js';
import { emailField } from '../auth/auth.schemas.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

const booleanQuery = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

// A draft is kept out of profiles and records until it is published; a retired skill is no longer used.
export const SKILL_STATUSES = ['draft', 'published', 'retired'];

const skillFields = {
  name: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(z.string().min(2, 'Name must be at least 2 characters').max(120)),
  category: z.enum(SKILL_CATEGORIES, { error: `Category must be one of: ${SKILL_CATEGORIES.join(', ')}` }),
  description: z.string().trim().max(2000),
  ref: z
    .string()
    .trim()
    .max(40)
    .nullable()
    .transform((v) => v || null),
  isActive: z.boolean(),
  status: z.enum(SKILL_STATUSES, { error: `Status must be one of: ${SKILL_STATUSES.join(', ')}` }),
  // What each level looks like for this skill. Replaces the skill's levels when sent.
  levels: z
    .array(
      z.object({
        level: z.number().int().min(1).max(7),
        label: z.string().trim().max(60).default(''),
        description: z.string().trim().min(1, 'Describe the level').max(1000),
        indicators: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
      }),
    )
    .max(7)
    .refine((l) => new Set(l.map((x) => x.level)).size === l.length, 'Each level appears once')
    .transform((l) => [...l].sort((a, b) => a.level - b.level)),
};

export const createSkillSchema = z.object({
  name: skillFields.name,
  category: skillFields.category,
  description: skillFields.description.default(''),
  ref: skillFields.ref.optional(),
  levels: skillFields.levels.optional(),
  status: z.enum(['draft', 'published'], { error: 'A new skill is draft or published' }).default('published'),
});

export const updateSkillSchema = z
  .object(Object.fromEntries(Object.entries(skillFields).map(([k, f]) => [k, f.optional()])))
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export const listSkillsQuery = z.object({
  search: z.string().trim().max(120).optional(),
  category: z.enum(SKILL_CATEGORIES).optional(),
  includeInactive: booleanQuery,
  // Only skills with this status (instead of active ones, or all with includeInactive).
  status: z.enum(SKILL_STATUSES).optional(),
});

export const frameworkSchema = z.object({
  levels: z
    .array(
      z.object({
        level: z.number().int().min(1).max(7),
        label: z.string().trim().min(1, 'Give the level a name').max(60),
        description: z.string().trim().max(500).default(''),
      }),
    )
    .min(1)
    .max(7)
    .refine((l) => new Set(l.map((x) => x.level)).size === l.length, 'Each level appears once'),
});

const colour = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1d3a8a')
  .transform((v) => v.toLowerCase())
  .nullable();

const isCountryCode = (code) => countryName(code) !== null;

export const settingsSchema = z
  .object({
    legalName: z.string().trim().min(1, 'Legal entity name is required').max(200).optional(),
    adminEmail: emailField.nullable().optional(),
    primaryColour: colour.optional(),
    accentColour: colour.optional(),
    profileVerification: z.enum(['approval_required', 'auto_publish']).optional(),
    skillAddition: z.enum(['library_or_custom', 'library_only']).optional(),
    industry: z.string().trim().min(2, 'Name the industry').max(100).nullable().optional(),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .refine(isCountryCode, 'Use a 2-letter country code, like NG or GB')
      .nullable()
      .optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one setting');
