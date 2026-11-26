import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { env } from '../config/env.js';

// Prisma 7 connects through a driver adapter; this one uses node-postgres (pg).
const adapter = new PrismaPg({ connectionString: env.DATABASE_URL });

// Reuse one client across hot reloads in development to avoid exhausting connections.
const globalForPrisma = globalThis;

export const prisma =
  globalForPrisma.__bicmasPrisma ??
  new PrismaClient({
    adapter,
    log: env.isProduction ? ['error'] : ['warn', 'error'],
  });

if (!env.isProduction) globalForPrisma.__bicmasPrisma = prisma;
