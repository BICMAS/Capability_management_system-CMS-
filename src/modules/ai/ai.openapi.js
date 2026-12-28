import { z } from 'zod';

import { plansQuery } from '../developmentPlans/developmentPlans.schemas.js';
import {
  catalogueQuery,
  idParams,
  insightsQuery,
  libraryQuery,
  orgUnitsQuery,
  profileQuery,
  rolesQuery,
  skillParams,
  skillsQuery,
} from './ai.schemas.js';

/**
 * BE-090: the OpenAPI 3.1 description of /api/ai/v1, served at GET /api/ai/v1/openapi.json.
 *
 * The answers are described here once, with Zod, and turned into JSON Schema for the document.
 * BCMS's tests check every /api/ai/v1 answer they get against these same schemas
 * (tests/aiAnswers.setup.js), so the document cannot drift from what BCMS really sends. Objects
 * are strict: a field added to an answer must be added here too.
 *
 * The AI service checks this document against its own types with
 * `python -m cfp_ai.integrations.backend.openapi_check openapi.json`.
 */

const str = z.string();
const maybe = (schema) => schema.nullable();
const time = z.string().describe('Date and time, ISO 8601');
const date = z.string().describe('Date, YYYY-MM-DD');
const int = z.number().int();
const level = int.min(1).max(10);
const ids = z.array(str);
const object = z.strictObject;

/** A list answer: one page of items and the cursor for the next (null on the last page). */
const page = (item) => object({ items: z.array(item), next_cursor: maybe(str) });

const department = object({ id: str, name: str });
const category = z.enum(['technical', 'behavioural', 'knowledge']);

const Me = object({
  user_id: str,
  employee_id: maybe(str),
  tenant_id: str,
  roles: z.array(str).describe("The caller's access role names"),
});

const Entitlements = object({
  ai_coaching: z.boolean().describe('The AI Coaching feature'),
  ai_dev_plans: z.boolean().describe('The L&D Library feature, which includes development plans'),
  ai_talent_assessment: z.boolean().describe('The Talent Assessment feature'),
  ai_monthly_token_budget: z.null().describe('BCMS keeps no AI token budget'),
});

const Employee = object({
  id: str,
  user_id: maybe(str),
  tenant_id: str,
  name: str,
  job_title: maybe(str),
  department: maybe(department),
  role_id: maybe(str).describe('A job role id'),
  role_profile_version: maybe(str),
  manager_id: maybe(str),
  joined_at: maybe(time),
});

const Capability = object({
  skill_id: str.describe('A skill key, as in role profiles: "ref:<code>" or "name:<name>"'),
  name: str,
  verified_level: maybe(int),
  verified_at: maybe(time),
  verified_by: maybe(str),
  self_assessed_level: maybe(int),
  self_assessed_at: maybe(time),
  evidence_ids: ids,
});

const DirectReport = object({ employee_id: str, name: str, role_id: maybe(str) });

const OrgUnit = object({
  id: str,
  name: str,
  type: z.enum(['organisation', 'department']),
  parent_id: maybe(str),
  manager_employee_id: maybe(str),
  headcount: int,
  updated_at: time,
});

const FrameworkLevel = object({ level: int, label: str, description: maybe(str) });

const Skill = object({
  id: str.describe('The skill key'),
  name: str,
  description: maybe(str),
  category,
  status: z.enum(['draft', 'published', 'archived']),
  version: str.describe('Changes when the skill or the level framework changes'),
  levels: z.array(
    object({
      level: int,
      label: str,
      description: maybe(str),
      indicators: z.array(object({ id: str, text: str })),
    }),
  ),
  updated_at: time,
});

const Role = object({
  id: str,
  title: str,
  department: maybe(department),
  status: str,
  current_profile_version: maybe(str),
  overview: maybe(str),
  job_description: maybe(object({ text: str, source: str, file_id: maybe(str), updated_at: time })),
  employee_count: int,
  updated_at: time,
});

const RoleProfile = object({
  role_id: str,
  title: str,
  version: str.describe('When the agreed profile was generated (a role without one answers 404)'),
  status: str,
  requirements: z.array(
    object({ skill_id: str, name: str, required_level: level, category, weight: maybe(z.number()) }),
  ),
});

const AssessmentHistory = object({
  cycle_id: str,
  skill_id: str,
  skill_name: str,
  self_rating: maybe(level),
  manager_rating: maybe(level),
  final_level: maybe(level),
  completed_at: maybe(time),
});

const PerformanceSummary = object({
  employee_id: str,
  period: str,
  visibility: str,
  goals: z.array(
    object({
      title: str,
      status: z.enum(['achieved', 'at_risk', 'on_track', 'not_started']),
      rating: z.null(),
    }),
  ),
  overall_rating: z.null().describe('BCMS keeps no performance ratings'),
  withheld_fields: z.array(str),
  as_of: time,
});

const CatalogueItem = object({
  id: str,
  title: str,
  description: maybe(str),
  kind: str.describe(
    'course, article, video, book, workshop or mentoring; ai_coaching when it opens a scenario',
  ),
  provider: maybe(str),
  format: maybe(str),
  duration_minutes: maybe(int),
  skill_ids: ids,
  target_levels: z.array(int),
  tags: z.array(str),
  status: z.enum(['active', 'retired']),
  scenario_id: maybe(str).describe('The AI coaching scenario, for kind ai_coaching (BE-082)'),
  updated_at: time,
});

const LibraryItem = object({
  id: str.describe('The question id'),
  title: str,
  type: z
    .enum(['situational_judgement', 'scenario', 'ai_roleplay'])
    .describe('scenario: a written answer; ai_roleplay: an AI role-play (BE-082)'),
  skill_id: str.describe('The competency\'s name key, "name:<competency>"'),
  skill_name: str,
  target_level: z.null(),
  content: z.union([
    object({ stem: str, options: z.array(object({ option_key: str, text: str })) }),
    object({ stem: str, rubric: maybe(str) }),
  ]),
  reusable_role_ids: ids.describe('The job roles its assessment is linked to'),
  scenario_id: maybe(str).describe("An AI role-play's scenario in the AI service"),
  assessment_id: str,
  assessment_status: str,
  updated_at: time,
});

const LearningRecord = object({
  id: str,
  record_type: z.enum(['course', 'workshop', 'external']),
  source: z.enum(['catalogue', 'external']),
  catalogue_item_id: maybe(str),
  title: str,
  provider: maybe(str),
  skill_ids: ids,
  status: z.enum(['enrolled', 'in_progress', 'completed', 'withdrawn']),
  progress_pct: maybe(int),
  started_at: maybe(time),
  completed_at: maybe(time),
  expires_at: maybe(time),
  due_date: maybe(date),
});

const DevelopmentPlan = object({
  id: str,
  employee_id: str,
  status: str,
  owner_id: maybe(str),
  role_id: maybe(str),
  role_profile_version: maybe(str),
  start_date: maybe(date),
  end_date: maybe(date),
  objectives: z.array(str),
  goals: z.array(
    object({
      id: str,
      skill_id: maybe(str),
      skill_name: maybe(str),
      status: str,
      from_level: int,
      to_level: maybe(int),
      priority: maybe(str),
      objective: str,
      due_date: maybe(date),
      progress_pct: int,
      expected_outcomes: z.array(str),
      success_indicator_ids: ids,
      milestones: z.array(
        object({ title: str, due_date: maybe(date).optional(), measure: maybe(str).optional() }),
      ),
      actions: z.array(
        object({
          id: str,
          type: str,
          title: str,
          description: str,
          catalogue_item_id: maybe(str),
          scenario_id: maybe(str),
          status: str,
          due_date: maybe(date),
        }),
      ),
    }),
  ),
  source: maybe(
    object({
      type: z.enum(['manual', 'ai', 'ai_edited']),
      draft_id: maybe(str).optional(),
      model: maybe(str).optional(),
      prompt_version: maybe(str).optional(),
    }),
  ),
  created_at: time,
  updated_at: time,
});

const TalentAssessment = object({
  id: str,
  type: str.describe('development or promotion; recruitment for a candidate (their attempt id)'),
  subject: object({ type: z.enum(['employee', 'candidate']), id: str }).describe(
    "A candidate's id is their application",
  ),
  role_id: str,
  role_profile_version: str,
  status: str,
  rubric_version: time.describe('The rubric is fixed when the assessment is given'),
  rubric: z.array(
    object({
      row_id: str,
      skill_id: str,
      required_level: maybe(int),
      score: maybe(z.number()),
      score_source: maybe(str),
    }),
  ),
  library_item_ids: ids,
  created_by: maybe(str).describe("Null once the assessor's account is deleted"),
  title: str,
  objectives: z.array(str),
});

const itemType = z.enum(['situational_judgement', 'scenario']);

const AssessmentResponse = object({
  item_id: str,
  library_item_id: str,
  item_type: itemType,
  response_text: maybe(str),
  file_ids: ids,
  submitted_at: time,
  respondent: z.literal('subject'),
  selected_option_key: maybe(str),
  rating: maybe(z.number()),
});

const AssessmentItem = object({
  library_item_id: str,
  type: itemType,
  title: str,
  stem: str,
  skill_ids: ids,
  target_level: maybe(int),
  expected_indicator_ids: ids,
  options: maybe(z.array(object({ option_key: str, text: str, score: int, indicator_ids: ids }))).describe(
    'Null for a written question. A correct option scores 5, the others 1.',
  ),
  marking_guide: z.array(z.unknown()).describe('Always empty: a written question has its rubric as text'),
  rubric: str.optional().describe("A written question's marking guide, as text"),
  respondent: z.literal('subject'),
});

const evidenceFile = object({ id: str, name: str, mime: str, size: int });

const Evidence = object({
  id: str,
  employee_id: str,
  assessment_id: str,
  skill_id: maybe(str).describe('The first of skill_ids; null if every skill it backed was removed'),
  skill_ids: ids,
  title: str,
  kind: str,
  note: maybe(str),
  file: maybe(evidenceFile),
  files: z.array(evidenceFile),
  status: z.enum(['verified', 'more_evidence', 'not_verified', 'awaiting_review']),
  submitted_at: time,
});

const Jwks = object({
  keys: z.array(
    object({
      kty: z.literal('EC'),
      crv: z.literal('P-256'),
      x: str,
      y: str,
      kid: str.describe('RFC 7638 thumbprint'),
      use: z.literal('sig'),
      alg: z.literal('ES256'),
    }),
  ),
});

const TokenAnswer = object({
  access_token: str,
  token_type: z.literal('Bearer'),
  expires_in: int.describe("Seconds: at most 900, and never past the user's own token"),
  issued_token_type: z.literal('urn:ietf:params:oauth:token-type:access_token').optional(),
  scope: str.optional().describe('Service tokens: the scopes granted'),
});

/** POST /oauth/token's form (application/x-www-form-urlencoded, or JSON). */
const TokenRequest = z.object({
  grant_type: z.enum(['urn:ietf:params:oauth:grant-type:token-exchange', 'client_credentials']),
  client_id: str.optional().describe('Or HTTP Basic'),
  client_secret: str.optional().describe('Or HTTP Basic'),
  subject_token: str.optional().describe("Token exchange: the user's BCMS token"),
  subject_token_type: z.literal('urn:ietf:params:oauth:token-type:access_token').optional(),
  audience: str.optional().describe('Token exchange: AI_API_AUDIENCE (default "bcms")'),
  tenant_id: str.optional().describe('Client credentials: the organisation id'),
  scope: str.optional().describe('Client credentials: ai.reference.read and/or ai.events.write'),
});

const counts = z.record(z.string(), int);
const results = {
  applications: int,
  assessments_sent: int.describe('Applications sent an assessment'),
  assessments_submitted: int,
  assessments_scored: int,
  average_score: maybe(z.number()).describe('0-100; null under min_group_size scored'),
  pass_rate: maybe(z.number()).describe('Percent at or above the pass mark; null under min_group_size'),
};
const Insights = object({
  period: object({ from: time, to: time }),
  filters: object({ vacancy_id: maybe(str), role_id: maybe(str) }),
  min_group_size: int.describe('Averages and rates over fewer people are null'),
  recruitment: maybe(
    object({
      ...results,
      by_status: counts,
      vacancies: z.array(
        object({
          vacancy_id: str,
          title: str,
          role_id: maybe(str),
          status: str,
          pass_mark: maybe(int),
          ...results,
        }),
      ),
    }),
  ).describe('Null without recruitment.view or .manage'),
  talent_assessments: maybe(object({ given: int, by_status: counts, by_type: counts })).describe(
    'Null without assessments.view or .manage, or with vacancy_id',
  ),
  skill_gaps: maybe(
    z.array(
      object({
        skill_id: str,
        skill_name: str,
        scored: int,
        below_required: maybe(int),
        average_gap: maybe(z.number()).describe('Required level minus score; above 0 is a gap'),
      }),
    ),
  ),
});

const InboundEvent = z.object({
  event_id: str.describe('Also sent as Idempotency-Key; repeats are answered 202 and not kept twice'),
  type: z.enum(['coaching.session.completed', 'ai.recommendation.available', 'ai.job.failed']),
  tenant_id: str.describe("The service token's organisation"),
  occurred_at: time,
  subject: z.record(z.string(), z.string()),
  data: z
    .record(z.string(), z.unknown())
    .describe(
      'coaching.session.completed: { employee_id, session_id, scenario_id, skill_ids, practice_score 0-100, ' +
        'duration_s, completed_at }, for an employee of the organisation',
    ),
});

const EventAccepted = object({ accepted: z.literal(true), duplicate: z.boolean() });

const CandidateSession = object({
  access_token: str,
  token_type: z.literal('Bearer'),
  expires_in: int.describe("Until the attempt's time runs out, an hour at most"),
  assessment_id: str.describe("The attempt; the token's scope is assessment:{assessment_id}"),
});

const RoleplayTranscript = z.object({
  library_item_id: str.describe('The AI_ROLEPLAY question'),
  item_type: z.literal('ai_roleplay'),
  transcript: z.array(z.object({ role: str, text: str, created_at: time })),
  roleplay_id: str,
  started_at: time,
  ended_at: time,
  source: z.record(z.string(), z.unknown()).describe("The AI service's provenance"),
});

const RoleplayAccepted = object({ library_item_id: str, roleplay_id: str, received_at: time });

const OAuthErrorAnswer = object({
  error: z.enum([
    'invalid_request',
    'invalid_client',
    'invalid_grant',
    'invalid_scope',
    'invalid_target',
    'unsupported_grant_type',
    'temporarily_unavailable',
  ]),
  error_description: str,
});

const ErrorAnswer = object({
  error: object({ code: str, message: str, details: z.unknown().optional() }),
});

/**
 * Every route of the AI router, in its order there. `answer` names the schema of a 200 answer;
 * `feature` is the organisation feature the route needs.
 */
export const AI_OPERATIONS = [
  { id: 'BE-090', path: '/openapi.json', summary: 'This document', public: true },
  {
    id: 'BE-001',
    path: '/.well-known/jwks.json',
    summary: 'Public keys of the tokens BCMS issues for the AI service (ES256; empty until a key is set)',
    public: true,
    answer: ['Jwks', Jwks],
  },
  {
    id: 'BE-002, BE-003',
    method: 'post',
    path: '/oauth/token',
    summary:
      "Tokens for the AI service: a user's token exchanged for one that acts as them (RFC 8693), or a " +
      "service token for one organisation (client credentials). Needs the AI service's client id and secret.",
    public: true,
    oauth: true,
    body: TokenRequest,
    answer: ['Token', TokenAnswer],
  },
  { id: 'BE-004', path: '/me', summary: 'The caller', answer: ['Me', Me] },
  {
    id: 'BE-081',
    method: 'post',
    path: '/integrations/ai/events',
    summary:
      'Events from the AI service (a finished coaching session, a recommendation ready, a failed job), kept ' +
      'once per event_id. Only a service token with ai.events.write.',
    serviceScope: 'ai.events.write',
    body: InboundEvent,
    status: 202,
    errors: {
      422: 'A coaching session for someone who is not an employee of the organisation (UNKNOWN_EMPLOYEE)',
    },
    answer: ['EventAccepted', EventAccepted],
  },
  {
    id: 'BE-006',
    method: 'post',
    path: '/talent/invites/{invite_token}/session',
    summary:
      "A candidate's assessment link token, while their attempt is running, exchanged for a token the AI " +
      'service accepts (sub candidate:{attempt}, roles [candidate], scope assessment:{attempt}). It may ' +
      'call only BE-060 and BE-062 for that attempt.',
    public: true,
    params: z.object({ invite_token: str }),
    errors: {
      409: 'The attempt has not started (NOT_STARTED) or is submitted (ALREADY_SUBMITTED)',
      410: "The attempt's time is over (LINK_EXPIRED)",
      503: 'AI_SIGNING_KEY is not set (AI_TOKENS_UNAVAILABLE)',
    },
    answer: ['CandidateSession', CandidateSession],
  },
  {
    id: 'BE-005',
    path: '/tenants/{id}/entitlements',
    params: idParams,
    summary:
      "The AI features in the organisation's plan (only for the caller's own organisation; 403 TENANT_MISMATCH otherwise)",
    serviceScope: 'ai.reference.read',
    answer: ['Entitlements', Entitlements],
  },
  {
    id: 'BE-010',
    path: '/employees/{id}',
    params: idParams,
    summary: 'An employee',
    answer: ['Employee', Employee],
  },
  {
    id: 'BE-030',
    path: '/employees/{id}/capabilities',
    params: idParams,
    feature: 'assessments',
    summary: "An employee's skill levels",
    answer: ['CapabilityPage', page(Capability)],
  },
  {
    id: 'BE-031',
    path: '/employees/{id}/assessment-history',
    params: idParams,
    feature: 'assessments',
    summary: "An employee's capability assessments, one row per skill",
    answer: ['AssessmentHistoryPage', page(AssessmentHistory)],
  },
  {
    id: 'BE-032',
    path: '/employees/{id}/performance-summary',
    params: idParams,
    summary: "An employee's goals",
    answer: ['PerformanceSummary', PerformanceSummary],
  },
  {
    id: 'BE-070',
    path: '/evidence/{id}',
    params: idParams,
    feature: 'assessments',
    summary: 'Capability assessment evidence',
    answer: ['Evidence', Evidence],
  },
  {
    id: 'BE-071',
    path: '/files/{id}/content',
    params: idParams,
    feature: 'assessments',
    summary: 'An evidence file, streamed',
    file: true,
  },
  {
    id: 'BE-011',
    path: '/managers/{id}/direct-reports',
    params: idParams,
    summary: "A manager's direct reports (the id is the manager's employee id)",
    answer: ['DirectReportPage', page(DirectReport)],
  },
  {
    id: 'BE-012',
    path: '/org/units',
    query: orgUnitsQuery,
    permission: 'structure.view',
    summary: 'The organisation and its departments',
    answer: ['OrgUnitPage', page(OrgUnit)],
  },
  {
    id: 'BE-020',
    path: '/framework/levels',
    summary: "The organisation's level framework",
    answer: ['FrameworkLevelPage', page(FrameworkLevel)],
  },
  {
    id: 'BE-021, BE-026',
    path: '/skills',
    query: skillsQuery,
    summary: 'The skills library',
    serviceScope: 'ai.reference.read',
    answer: ['SkillPage', page(Skill)],
  },
  {
    id: 'BE-022',
    path: '/skills/{skillId}',
    params: skillParams,
    summary: 'A skill, with what each level looks like (the skill key, URL-encoded)',
    answer: ['Skill', Skill],
  },
  {
    id: 'BE-050',
    path: '/development-plans',
    query: plansQuery,
    feature: 'ld_library',
    summary: "An employee's development plans",
    answer: ['DevelopmentPlanPage', page(DevelopmentPlan)],
  },
  {
    id: 'BE-051',
    path: '/development-plans/{id}',
    params: idParams,
    feature: 'ld_library',
    summary: 'A development plan',
    answer: ['DevelopmentPlan', DevelopmentPlan],
  },
  {
    id: 'BE-040',
    path: '/learning/catalogue',
    query: catalogueQuery,
    feature: 'ld_library',
    summary: 'The learning library',
    answer: ['CatalogueItemPage', page(CatalogueItem)],
  },
  {
    id: 'BE-041',
    path: '/learning/catalogue/{id}',
    params: idParams,
    feature: 'ld_library',
    summary: 'A learning library resource',
    answer: ['CatalogueItem', CatalogueItem],
  },
  {
    id: 'BE-042',
    path: '/employees/{id}/learning-records',
    params: idParams,
    feature: 'ld_library',
    summary: "An employee's training",
    answer: ['LearningRecordPage', page(LearningRecord)],
  },
  {
    id: 'BE-064',
    path: '/talent/library',
    query: libraryQuery,
    feature: 'talent_assessment',
    summary:
      'The recruitment assessment library, one item per question, without answer keys (recruitment.view or .manage)',
    serviceScope: 'ai.reference.read',
    answer: ['LibraryItemPage', page(LibraryItem)],
  },
  {
    id: 'BE-066',
    path: '/talent/insights',
    query: insightsQuery,
    feature: 'talent_assessment',
    summary:
      'Summary figures for talent-insights questions in a period (default the last 90 days): recruitment ' +
      'results overall and per vacancy, and employee assessments and skill gaps. Counts and averages only.',
    answer: ['TalentInsights', Insights],
  },
  {
    id: 'BE-025',
    path: '/roles',
    query: rolesQuery,
    summary: 'Job roles',
    serviceScope: 'ai.reference.read',
    answer: ['RolePage', page(Role)],
  },
  { id: 'BE-024', path: '/roles/{id}', params: idParams, summary: 'A job role', answer: ['Role', Role] },
  {
    id: 'BE-023',
    path: '/roles/{id}/profile',
    params: idParams,
    query: profileQuery,
    summary: "A job role's skills profile",
    answer: ['RoleProfile', RoleProfile],
  },
  {
    id: 'BE-060',
    path: '/talent/assessments/{id}',
    params: idParams,
    feature: 'talent_assessment',
    summary:
      "A talent assessment and its rubric; with a candidate token (BE-006), the candidate's own " +
      'recruitment attempt, with the vacancy role as rubric and no scores',
    errors: { 409: 'A candidate attempt whose vacancy has no job role (NO_JOB_ROLE)' },
    answer: ['TalentAssessment', TalentAssessment],
  },
  {
    id: 'BE-062',
    method: 'post',
    path: '/talent/assessments/{id}/responses',
    params: idParams,
    feature: 'talent_assessment',
    summary:
      "An AI role-play's transcript for an AI_ROLEPLAY question, with the candidate's token (BE-006) or the " +
      "employee's own token, while the attempt is open. A later one for the same question replaces it.",
    body: RoleplayTranscript,
    status: 201,
    errors: {
      409: 'Not started, or already submitted',
      410: "The candidate's time is over",
      422: 'The question is not in the assessment, or not an AI role-play',
    },
    answer: ['RoleplayAccepted', RoleplayAccepted],
  },
  {
    id: 'BE-061',
    path: '/talent/assessments/{id}/responses',
    params: idParams,
    feature: 'talent_assessment',
    summary: "A talent assessment's submitted responses",
    answer: ['AssessmentResponsePage', page(AssessmentResponse)],
  },
  {
    id: 'BE-068',
    path: '/talent/assessments/{id}/items',
    params: idParams,
    feature: 'talent_assessment',
    summary: "A talent assessment's questions, with the answer key",
    answer: ['AssessmentItemPage', page(AssessmentItem)],
  },
];

function jsonSchema(schema, io = 'output') {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { target: 'draft-2020-12', io });
  return rest;
}

function parameters(op) {
  return [
    ['path', op.params],
    ['query', op.query],
  ].flatMap(([where, schema]) => {
    if (!schema) return [];
    const { properties = {}, required = [] } = jsonSchema(schema, 'input');
    return Object.entries(properties).map(([name, s]) => ({
      name,
      in: where,
      required: where === 'path' || required.includes(name),
      schema: s,
    }));
  });
}

const errorReply = (description) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

function operation(op) {
  const responses = {
    [op.status ?? 200]: op.file
      ? {
          description: 'The file, with its own content type',
          content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        }
      : {
          description: op.status === 201 ? 'Created' : 'OK',
          content: {
            'application/json': {
              schema: op.answer ? { $ref: `#/components/schemas/${op.answer[0]}` } : { type: 'object' },
            },
          },
        },
  };
  if (op.oauth) {
    const oauthReply = (description) => ({
      description,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/OAuthError' } } },
    });
    responses[400] = oauthReply(
      'invalid_request, invalid_grant, invalid_scope, invalid_target or unsupported_grant_type',
    );
    responses[401] = oauthReply('invalid_client');
    responses[503] = oauthReply('temporarily_unavailable: AI_SIGNING_KEY or the client is not set');
  }
  if (op.params || op.query) responses[400] = errorReply('A path or query value is not valid');
  if (!op.public) {
    responses[401] = errorReply('No valid sign-in token');
    responses[403] = errorReply(
      [
        'The caller has no organisation (a super admin)',
        op.feature && `the organisation's plan does not include ${op.feature} (FEATURE_NOT_ENABLED)`,
        op.permission && `the caller lacks ${op.permission}`,
      ]
        .filter(Boolean)
        .join(', or '),
    );
  }
  if (op.params) responses[404] = errorReply('Not found, or not visible to the caller');
  for (const [code, description] of Object.entries(op.errors ?? {}))
    responses[code] = errorReply(description);
  return {
    operationId: op.id.split(',')[0].trim(),
    summary: `${op.id}: ${op.summary}`,
    ...(op.public ? { security: [] } : {}),
    ...(op.feature ? { 'x-bcms-feature': op.feature } : {}),
    ...(op.permission ? { 'x-bcms-permission': op.permission } : {}),
    // A service token (BE-003) may call it, with this scope and X-Tenant-ID.
    ...(op.serviceScope ? { 'x-bcms-service-scope': op.serviceScope } : {}),
    parameters: parameters(op),
    ...(op.body
      ? {
          requestBody: {
            required: true,
            content: {
              ...(op.oauth && {
                'application/x-www-form-urlencoded': { schema: jsonSchema(op.body, 'input') },
              }),
              'application/json': { schema: jsonSchema(op.body, 'input') },
            },
          },
        }
      : {}),
    responses,
  };
}

let built = null;

/** The OpenAPI document (built once). */
export function aiOpenApi() {
  if (built) return built;
  const schemas = { Error: jsonSchema(ErrorAnswer), OAuthError: jsonSchema(OAuthErrorAnswer) };
  for (const op of AI_OPERATIONS) if (op.answer) schemas[op.answer[0]] = jsonSchema(op.answer[1]);
  const paths = {};
  for (const op of AI_OPERATIONS) paths[op.path] = { ...paths[op.path], [op.method ?? 'get']: operation(op) };
  built = {
    openapi: '3.1.0',
    info: {
      title: 'BCMS data for the AI service',
      version: '1',
      description:
        'Data the AI service reads from BCMS. Every call except this document, the signing keys and ' +
        "the token endpoint needs a token: a user's BCMS sign-in token, a token exchanged for it (BE-002), " +
        "or, for the few reference reads that allow it, a service token (BE-003). Answers depend on that user's permissions. " +
        'Field names are snake_case. The BE-xxx numbers are the AI service endpoint registry ids.',
    },
    servers: [{ url: '/api/ai/v1' }],
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'A BCMS access token',
        },
      },
      schemas,
    },
  };
  return built;
}

const matchers = AI_OPERATIONS.filter((op) => op.answer).map((op) => ({
  method: (op.method ?? 'get').toUpperCase(),
  pattern: new RegExp(`^/api/ai/v1${op.path.replace(/\{[^}]+\}/g, '[^/]+')}$`),
  schema: op.answer[1],
}));

/** The schema of a successful answer to `<method> <url>` on /api/ai/v1, or null for a route not described. */
export function answerSchemaFor(method, url) {
  const path = url.split('?')[0];
  return matchers.find((m) => m.method === method && m.pattern.test(path))?.schema ?? null;
}
