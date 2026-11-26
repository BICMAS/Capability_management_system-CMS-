import { AppError } from '../utils/AppError.js';

/**
 * Validates request parts against Zod schemas and replaces them with the parsed values.
 *
 * Usage: router.post('/roles', validate({ body: createRoleSchema }), controller.create)
 *
 * @param {{ body?: import('zod').ZodType, query?: import('zod').ZodType, params?: import('zod').ZodType }} schemas
 */
export function validate(schemas) {
  return (req, _res, next) => {
    const issues = [];
    const parsed = {};

    for (const part of ['params', 'query', 'body']) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part]);
      if (result.success) {
        parsed[part] = result.data;
      } else {
        issues.push(
          ...result.error.issues.map((issue) => ({
            location: part,
            path: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }
    }

    if (issues.length > 0) {
      return next(AppError.badRequest('Request validation failed', issues));
    }

    // Express 5 makes req.query a getter, so parsed values are exposed on req.validated.
    req.validated = parsed;
    if (parsed.body !== undefined) req.body = parsed.body;
    return next();
  };
}
