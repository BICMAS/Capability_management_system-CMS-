import { prisma } from '../../lib/prisma.js';

/** Runs a trivial query and reports whether the database and pgvector are available. */
export async function checkDatabase() {
  const started = Date.now();
  try {
    const rows = await prisma.$queryRaw`SELECT extversion FROM pg_extension WHERE extname = 'vector'`;
    return {
      status: 'ok',
      latencyMs: Date.now() - started,
      pgvector: rows.length > 0 ? rows[0].extversion : 'not installed',
    };
  } catch (err) {
    return { status: 'error', latencyMs: Date.now() - started, message: err.message.split('\n')[0] };
  }
}
