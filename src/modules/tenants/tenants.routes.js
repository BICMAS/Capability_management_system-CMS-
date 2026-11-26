import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { AppError } from '../../utils/AppError.js';
import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';

// Public (no login): lets a tenant's login page at <slug>.bicmas.com check the tenant exists.
export const tenantRouter = Router();

// Limits guessing which tenants exist: 60 lookups per minute per IP.
const lookupLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => env.isTest,
  handler: (_req, _res, next) =>
    next(new AppError(429, 'TOO_MANY_REQUESTS', 'Too many requests. Try again in a minute.')),
});

const slugParams = z.object({ slug: z.string().trim().toLowerCase().min(1).max(60) });

// GET /api/v1/tenants/:slug
//   -> 200 { tenant: { slug, name, status: "active" | "suspended" } }
//   -> 404 TENANT_NOT_FOUND  (unknown slug, or an organisation still in draft)
tenantRouter.get('/:slug', lookupLimiter, validate({ params: slugParams }), async (req, res) => {
  const organisation = await prisma.organisation.findUnique({
    where: { slug: req.validated.params.slug },
    select: { slug: true, name: true, status: true, isActive: true },
  });

  // Drafts are not tenants yet, so they look the same as an unknown slug.
  if (!organisation || organisation.status !== 'ACTIVE') {
    throw new AppError(404, 'TENANT_NOT_FOUND', 'No organisation uses this address');
  }

  res.json({
    tenant: {
      slug: organisation.slug,
      name: organisation.name,
      status: organisation.isActive ? 'active' : 'suspended',
    },
  });
});
