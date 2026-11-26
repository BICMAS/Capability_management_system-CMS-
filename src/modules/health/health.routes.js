import { Router } from 'express';
import { liveness, readiness } from './health.controller.js';

export const healthRouter = Router();

// Liveness: the process is up. Does not touch the database.
healthRouter.get('/', liveness);

// Readiness: the API can serve traffic (database reachable).
healthRouter.get('/ready', readiness);
