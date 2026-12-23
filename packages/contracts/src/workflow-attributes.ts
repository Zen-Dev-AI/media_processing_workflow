// The search attributes every processJob run carries, so its run can be found
// in Temporal by facts about the job (add-workflow-search-attributes D1).
// Zod-free like steps.ts, because the workflow imports it inside Temporal's
// sandbox. Postgres is the record; these are only an index for finding runs.
//
// They hold job states, step names and media facts, never personal data.
// docker-compose.yml registers the same names and types on the local server.

/** Plain objects that match the SDK's `SearchAttributeKey<type>`. */
export const JOB_SEARCH_ATTRIBUTES = {
  jobStatus: { name: 'JobStatus', type: 'KEYWORD' },
  failedStep: { name: 'FailedStep', type: 'KEYWORD' },
  reviewDecision: { name: 'ReviewDecision', type: 'KEYWORD' },
  hasVideo: { name: 'HasVideo', type: 'BOOL' },
  sourceHeight: { name: 'SourceHeight', type: 'INT' },
  sourceDurationSeconds: { name: 'SourceDurationSeconds', type: 'DOUBLE' },
} as const;

type AttributeType =
  (typeof JOB_SEARCH_ATTRIBUTES)[keyof typeof JOB_SEARCH_ATTRIBUTES]['type'];

/** The type as the Temporal CLI and UI write it, and a value of that type. */
const TYPES: Record<AttributeType, { label: string; sample: string }> = {
  KEYWORD: { label: 'Keyword', sample: "''" },
  BOOL: { label: 'Bool', sample: 'false' },
  INT: { label: 'Int', sample: '0' },
  DOUBLE: { label: 'Double', sample: '0.5' },
};

/**
 * What to register on a namespace. The server refuses `probeQuery` when the
 * attribute is missing or can't hold such a value.
 */
export const SEARCH_ATTRIBUTE_REGISTRATIONS = Object.values(
  JOB_SEARCH_ATTRIBUTES,
).map(({ name, type }) => ({
  name,
  type: TYPES[type].label,
  probeQuery: `${name} = ${TYPES[type].sample}`,
}));
