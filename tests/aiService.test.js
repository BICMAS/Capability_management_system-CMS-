import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

// env is read once at import, so configure the AI service before loading it.
process.env.AI_SERVICE_URL = 'https://ai.example.test/';
process.env.AI_SERVICE_KEY = 'test-service-key';

let generateRoleProfile;
beforeAll(async () => {
  ({ generateRoleProfile } = await import('../src/lib/aiService.js'));
});
afterEach(() => vi.unstubAllGlobals());

const call = {
  organisationId: 'org-1',
  role: { id: 'r1', title: 'Cyber Security Analyst', department: 'IT', objective: 'Monitors threats' },
  jobDescription: 'SOC monitoring',
  sources: { internalFramework: true, industryStandards: false },
  requestId: 'req-1',
};

function stubFetch(response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('generateRoleProfile', () => {
  it('sends the role, job description and sources, and maps the skills', async () => {
    const fetchMock = stubFetch(
      json({
        skills: [
          {
            skill_id: 'SCTY',
            name: 'Information security',
            category: 'Security',
            required_level: 4.4,
            weight: 0.8,
            source: 'industry_standards',
          },
          { skill_name: 'Incident response', required_level: '3' },
        ],
      }),
    );
    const { skills, objective, jobDescription } = await generateRoleProfile(call);
    expect(objective).toBeNull();
    expect(jobDescription).toBeNull();

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://ai.example.test/v1/role-profiles/generate');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer test-service-key',
      'X-Request-Id': 'req-1',
    });
    expect(JSON.parse(init.body)).toEqual({
      tenant_id: 'org-1',
      role: call.role,
      job_description: 'SOC monitoring',
      knowledge_sources: { internal_framework: true, industry_standards: false },
    });
    expect(skills).toEqual([
      {
        skillRef: 'SCTY',
        name: 'Information security',
        category: 'Security',
        description: null,
        requiredLevel: 4,
        weight: 0.8,
        source: 'industry_standards',
      },
      {
        skillRef: null,
        name: 'Incident response',
        category: null,
        description: null,
        requiredLevel: 3,
        weight: null,
        source: null,
      },
    ]);
  });

  it("sends the signed-in user's token in place of the service key", async () => {
    const fetchMock = stubFetch(json({ skills: [{ name: 'Risk management' }] }));
    await generateRoleProfile({ ...call, accessToken: 'user-token' });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer user-token');
  });

  it('accepts "requirements" instead of "skills"', async () => {
    stubFetch(json({ requirements: [{ skill_id: 7, name: 'Risk management' }] }));
    const {
      skills: [skill],
    } = await generateRoleProfile(call);
    expect(skill).toMatchObject({ skillRef: '7', name: 'Risk management' });
  });

  it('passes on a suggested objective and job description', async () => {
    stubFetch(
      json({
        skills: [{ name: 'Risk management' }],
        objective: '  Keeps the organisation safe from cyber threats. ',
        job_description: 'Monitors alerts and leads incident response.',
      }),
    );
    const result = await generateRoleProfile(call);
    expect(result.objective).toBe('Keeps the organisation safe from cyber threats.');
    expect(result.jobDescription).toBe('Monitors alerts and leads incident response.');
  });

  it('reports an error status as 502', async () => {
    stubFetch(json({ detail: 'boom' }, 500));
    await expect(generateRoleProfile(call)).rejects.toMatchObject({
      statusCode: 502,
      code: 'AI_GENERATION_FAILED',
    });
  });

  it('reports an unreadable response as 502', async () => {
    stubFetch(json({ result: 'ok' }));
    await expect(generateRoleProfile(call)).rejects.toMatchObject({ statusCode: 502 });
  });

  it('reports a network failure as 502', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(generateRoleProfile(call)).rejects.toMatchObject({
      statusCode: 502,
      message: 'Could not reach the AI service',
    });
  });
});
