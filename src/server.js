import { createApp } from './app.js';
import { env } from './config/env.js';
import { checkAiSigningKeys } from './lib/aiTokens.js';
import { startAiEventSender, stopAiEventSender } from './lib/aiEvents.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { stopUsageMeter } from './lib/usageMeter.js';
import { startCvBankPurge, stopCvBankPurge } from './modules/recruitment/cvBank.service.js';

checkAiSigningKeys(); // a mistyped AI_SIGNING_KEY stops BCMS here, not on first use
const app = createApp();

const server = app.listen(env.PORT, () => {
  startCvBankPurge(); // deletes CV bank entries whose consent has expired (hourly)
  startAiEventSender(); // sends events to the AI service (BE-080), when AI_EVENTS_URL is set
  logger.info(`BICMAS API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');

  // Stop accepting new connections, then close the database pool.
  server.close(async () => {
    stopCvBankPurge();
    stopAiEventSender();
    await stopUsageMeter(); // write buffered API usage counts
    await prisma.$disconnect();
    logger.info('Shutdown complete');
    process.exit(0);
  });

  // Force exit if connections do not drain in time.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  shutdown('unhandledRejection');
});
