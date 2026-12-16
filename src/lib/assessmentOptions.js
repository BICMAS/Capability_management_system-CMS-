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

/** How a candidate answers a question. Every type is answered by picking one option. */
export const RESPONSE_TYPES = options([
  ['SITUATIONAL_JUDGEMENT', 'Situational judgement'],
  ['MULTIPLE_CHOICE', 'Multiple choice'],
  ['TRUE_FALSE', 'True / false'],
]);

export const DIFFICULTY_LEVELS = options([
  ['BASIC', 'Basic'],
  ['INTERMEDIATE', 'Intermediate'],
  ['ADVANCED', 'Advanced'],
]);
