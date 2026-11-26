import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { validate } from '../src/middleware/validate.js';
import { AppError } from '../src/utils/AppError.js';

describe('validate middleware', () => {
  const middleware = validate({ body: z.object({ title: z.string().min(1), level: z.coerce.number() }) });

  it('passes parsed values through on success', () => {
    const req = { body: { title: 'Head of Sales', level: '3' } };
    const next = vi.fn();
    middleware(req, {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.body).toEqual({ title: 'Head of Sales', level: 3 });
    expect(req.validated.body.level).toBe(3);
  });

  it('forwards a 400 AppError listing every issue', () => {
    const req = { body: { title: '' } };
    const next = vi.fn();
    middleware(req, {}, next);
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(400);
    expect(err.details.map((d) => d.path)).toEqual(expect.arrayContaining(['title', 'level']));
  });
});
