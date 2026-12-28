/**
 * Dropdown values for master assessment templates. Stored as the codes; the app shows the labels
 * (GET /assessment-templates/options). Add values here; no migration is needed.
 */
const options = (pairs) => Object.freeze(pairs.map(([value, label]) => Object.freeze({ value, label })));

export const ASSESSMENT_TYPES = options([
  ['SITUATIONAL_JUDGEMENT', 'Situational Judgement'],
  ['KNOWLEDGE_TEST', 'Knowledge Test'],
  ['CASE_STUDY', 'Case Study'],
  ['PRACTICAL_TASK', 'Practical Task'],
  ['BEHAVIOURAL_INTERVIEW', 'Behavioural Interview'],
  ['SELF_ASSESSMENT', 'Self Assessment'],
]);

export const ROLE_FAMILIES = options([
  ['SALES', 'Sales'],
  ['CUSTOMER_SERVICE', 'Customer Service'],
  ['ENGINEERING', 'Engineering'],
  ['TECHNOLOGY', 'Technology'],
  ['FINANCE', 'Finance'],
  ['HUMAN_RESOURCES', 'Human Resources'],
  ['MARKETING', 'Marketing'],
  ['OPERATIONS', 'Operations'],
  ['LEADERSHIP', 'Leadership'],
  ['GENERAL', 'General'],
]);

export const PROFICIENCY_LEVELS = options([
  ['FOUNDATION', 'Foundation'],
  ['DEVELOPING', 'Developing'],
  ['PROFICIENT', 'Proficient'],
  ['ADVANCED', 'Advanced'],
  ['EXPERT', 'Expert'],
]);

export const values = (list) => list.map((o) => o.value);

/**
 * How a candidate answers a question. Written questions are answered in the person's own words and
 * marked by a person against the question's rubric; every other type is answered by picking one option.
 */
export const RESPONSE_TYPES = options([
  ['SITUATIONAL_JUDGEMENT', 'Situational judgement'],
  ['MULTIPLE_CHOICE', 'Multiple choice'],
  ['TRUE_FALSE', 'True / false'],
  ['WRITTEN', 'Written response'],
]);

export const WRITTEN = 'WRITTEN';
/**
 * An AI role-play (BE-082): the person talks with the AI service's scenario (`scenarioId`), and the
 * transcript it sends back (BE-062) is the answer. Marked by a person against the rubric, like a
 * written answer. Organisation assessments only, and not in RESPONSE_TYPES: the app has no screen
 * for it yet, so it is added through the API.
 */
export const AI_ROLEPLAY = 'AI_ROLEPLAY';
/** Answered in the person's own words (or a role-play transcript) and marked by a person. */
export const markedByPerson = (responseType) => responseType === WRITTEN || responseType === AI_ROLEPLAY;
/** A written answer is marked 0 to this, and counts as one question's worth of the score. */
export const WRITTEN_MAX_SCORE = 5;

export const DIFFICULTY_LEVELS = options([
  ['BASIC', 'Basic'],
  ['INTERMEDIATE', 'Intermediate'],
  ['ADVANCED', 'Advanced'],
]);
