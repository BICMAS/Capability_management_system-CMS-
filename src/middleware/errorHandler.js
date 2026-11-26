import { AppError } from '../utils/AppError.js';
import { logger } from '../lib/logger.js';

export function notFoundHandler(req, _res, next) {
  next(AppError.notFound(`Route ${req.method} ${req.originalUrl} not found`));
}

// Express recognises error handlers by their four arguments, so `_next` must stay.
export function errorHandler(err, req, res, _next) {
  // Malformed JSON body from express.json()
  if (err?.type === 'entity.parse.failed') {
    err = AppError.badRequest('Malformed JSON in request body');
  }

  if (err instanceof AppError) {
    if (err.statusCode >= 500) (req.log ?? logger).error({ err }, err.message);
    return res.status(err.statusCode).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
      requestId: req.id,
    });
  }

  (req.log ?? logger).error({ err }, 'Unhandled error');
  return res.status(500).json({
    error: { code: 'INTERNAL_SERVER_ERROR', message: 'An unexpected error occurred' },
    requestId: req.id,
  });
}
