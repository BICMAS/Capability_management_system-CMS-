import { checkDatabase } from './health.service.js';

export function liveness(_req, res) {
  res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
}

export async function readiness(req, res) {
  const database = await checkDatabase();
  if (database.status !== 'ok') req.log.warn({ database }, 'Readiness check failed');
  const ready = database.status === 'ok';
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'unavailable',
    checks: { database },
  });
}
