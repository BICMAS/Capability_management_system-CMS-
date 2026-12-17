/**
 * The proficiency scale for required and assessed levels (SFIA's seven levels of responsibility).
 * Capability records may also hold 0, meaning no capability yet.
 */
export const LEVELS = Object.freeze(
  [
    [1, 'Follow', 'Works under close direction on routine tasks'],
    [2, 'Assist', 'Works under routine direction and helps others'],
    [3, 'Apply', 'Works under general direction and uses judgement'],
    [4, 'Enable', 'Works under broad direction and guides others'],
    [5, 'Ensure, advise', 'Is accountable for significant work and advises others'],
    [6, 'Initiate, influence', 'Sets direction for an area and influences the organisation'],
    [7, 'Set strategy, inspire, mobilise', 'Sets strategy at the highest level'],
  ].map(([level, label, description]) => Object.freeze({ level, label, description })),
);

export const MIN_REQUIRED_LEVEL = 1;
export const MAX_REQUIRED_LEVEL = 7;

export const SKILL_CATEGORIES = Object.freeze(['technical', 'behavioural', 'knowledge']);

/**
 * The organisation's level framework: its own names and descriptions for levels 1-7 where it set
 * them (Organisation.levelFramework), otherwise the SFIA defaults above.
 */
export function frameworkOf(saved) {
  const custom = new Map((Array.isArray(saved) ? saved : []).map((l) => [l.level, l]));
  return LEVELS.map((d) => {
    const c = custom.get(d.level);
    return {
      level: d.level,
      label: c?.label ?? d.label,
      description: c?.description ?? d.description,
      isDefault: !c,
    };
  });
}
