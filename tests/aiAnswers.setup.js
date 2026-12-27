// Checks every /api/ai/v1 answer BCMS's tests get against the OpenAPI document's schemas (BE-090),
// so the published document stays true to what BCMS sends. Runs after tests/setup.js.
import express from 'express';
import { afterAll, expect } from 'vitest';
import { z } from 'zod';

import { answerSchemaFor } from '../src/modules/ai/ai.openapi.js';

const wrong = [];
const json = express.response.json;
express.response.json = function (body) {
  const url = this.req?.originalUrl ?? '';
  if (url.startsWith('/api/ai/v1/') && !url.startsWith('/api/ai/v1/openapi.json') && this.statusCode < 300) {
    const schema = answerSchemaFor(this.req.method, url);
    if (!schema) wrong.push(`${this.req.method} ${url}: not described in the OpenAPI document`);
    else {
      // As the client receives it: dates become strings, undefined fields disappear.
      const checked = schema.safeParse(JSON.parse(JSON.stringify(body)));
      if (!checked.success) wrong.push(`${this.req.method} ${url}:\n${z.prettifyError(checked.error)}`);
    }
  }
  return json.call(this, body);
};

afterAll(() => {
  expect(wrong, 'AI answers that do not match the OpenAPI document (src/modules/ai/ai.openapi.js)').toEqual(
    [],
  );
});
