import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { getLogo, logoUrlOf } from '../settings/settings.service.js';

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
//   -> 200 { tenant: { slug, name, status: "active" | "suspended", signIn: { microsoft }, branding } }
//   -> 404 TENANT_NOT_FOUND  (unknown slug, or an organisation still in draft)
tenantRouter.get('/:slug', lookupLimiter, validate({ params: slugParams }), async (req, res) => {
  const organisation = await prisma.organisation.findUnique({
    where: { slug: req.validated.params.slug },
    select: {
      slug: true,
      name: true,
      status: true,
      isActive: true,
      microsoftSso: true,
      microsoftTenantId: true,
      logoMimeType: true,
      primaryColour: true,
      accentColour: true,
      updatedAt: true,
    },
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
      // Whether the sign-in page shows the Microsoft button.
      signIn: { microsoft: Boolean(organisation.microsoftSso && organisation.microsoftTenantId) },
      // Branding for the sign-in page.
      branding: {
        logoUrl: logoUrlOf(organisation),
        primaryColour: organisation.primaryColour,
        accentColour: organisation.accentColour,
      },
    },
  });
});

// GET /api/v1/tenants/:slug/logo -> the image (public, for <img> tags)
tenantRouter.get('/:slug/logo', lookupLimiter, validate({ params: slugParams }), async (req, res) => {
  const { data, mimeType } = await getLogo(req.validated.params.slug);
  res.set('Content-Type', mimeType);
  res.set('Cache-Control', 'public, max-age=86400');
  // An uploaded SVG must not run scripts if opened directly.
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.send(data);
});
