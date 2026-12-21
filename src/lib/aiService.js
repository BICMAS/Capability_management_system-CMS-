/**
 * Client for the AI service (built separately). Only role skills profile generation for now.
 *
 * Request we send (POST {AI_SERVICE_URL}{AI_PROFILE_GENERATE_PATH}):
 *   {
 *     tenant_id, role: { id, title, department, objective },
 *     job_description,
 *     knowledge_sources: { internal_framework: bool, industry_standards: bool }
 *   }
 *
 * Response we accept: { skills: [...] } or { requirements: [...] }, each item
 *   { skill_id?, name | skill_name, category?, description?, required_level?, weight?, source? },
 * and optionally a suggested `objective` and `job_description` for a role that has none yet.
 *
 * It is called with the signed-in user's own token: the AI service checks it against our
 * GET /api/v1/auth/me, so it knows who is asking and for which organisation.
 *
 * If the AI service settles on a different shape, only this file needs to change.
 */
import { z } from 'zod';

import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { logger } from './logger.js';

const looseNumber = z.coerce.number().finite().nullish();

const skillSchema = z
  .object({
    skill_id: z.union([z.string(), z.number()]).nullish(),
    name: z.string().trim().min(1).nullish(),
    skill_name: z.string().trim().min(1).nullish(),
    category: z.string().trim().nullish(),
    description: z.string().trim().nullish(),
    required_level: looseNumber,
    weight: looseNumber,
    source: z.string().trim().nullish(),
  })
  .refine((s) => s.name || s.skill_name, 'Each skill needs a name');

const responseSchema = z
  .object({
    skills: z.array(skillSchema).optional(),
    requirements: z.array(skillSchema).optional(),
    objective: z.string().trim().nullish(),
    job_description: z.string().trim().nullish(),
  })
  .refine((r) => r.skills || r.requirements, 'Response has no skills');

function unavailable() {
  return new AppError(503, 'AI_UNAVAILABLE', 'Skills profile generation is not available yet');
}

function failed(message) {
  return new AppError(502, 'AI_GENERATION_FAILED', message);
}

/** The profile generation endpoint is configured. */
export const aiProfileGenerationEnabled = Boolean(env.AI_SERVICE_URL);

/**
 * Asks the AI service for a skills profile. Returns
 * { skills: [{ skillRef, name, category, description, requiredLevel, weight, source }],
 *   objective, jobDescription }, the last two null when the AI service suggests none.
 */
export async function generateRoleProfile({
  organisationId,
  role,
  jobDescription,
  sources,
  requestId,
  accessToken,
}) {
  if (!env.AI_SERVICE_URL) throw unavailable();
  const url = new URL(`${env.AI_SERVICE_URL.replace(/\/+$/, '')}${env.AI_PROFILE_GENERATE_PATH}`);

  const bearer = accessToken ?? env.AI_SERVICE_KEY;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(bearer && { Authorization: `Bearer ${bearer}` }),
        ...(requestId && { 'X-Request-Id': requestId }),
      },
      body: JSON.stringify({
        tenant_id: organisationId,
        role,
        job_description: jobDescription,
        knowledge_sources: {
          internal_framework: sources.internalFramework,
          industry_standards: sources.industryStandards,
        },
      }),
      signal: AbortSignal.timeout(env.AI_TIMEOUT_MS),
    });
  } catch (err) {
    logger.error({ err, url: url.origin }, 'AI service request failed');
    throw failed(
      err.name === 'TimeoutError'
        ? 'The AI service took too long to respond'
        : 'Could not reach the AI service',
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    logger.error({ status: response.status, detail: detail.slice(0, 500) }, 'AI service returned an error');
    throw failed(`The AI service returned an error (${response.status})`);
  }

  const parsed = responseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    logger.error({ issues: parsed.error.issues.slice(0, 5) }, 'AI service response not understood');
    throw failed('The AI service returned a response that could not be read');
  }

  const skills = parsed.data.skills ?? parsed.data.requirements;
  return {
    objective: parsed.data.objective || null,
    jobDescription: parsed.data.job_description || null,
    skills: skills.map((s) => ({
      skillRef: typeof s.skill_id === 'number' || s.skill_id ? String(s.skill_id) : null,
      name: s.name ?? s.skill_name,
      category: s.category || null,
      description: s.description || null,
      requiredLevel: typeof s.required_level === 'number' ? Math.round(s.required_level) : null,
      weight: s.weight ?? null,
      source: s.source || null,
    })),
  };
}
