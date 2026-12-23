// JSON schema of the reviewer's verdict (review-motion.mjs writes it as schema.json into each review bundle).
// Kept as .mjs because the source ZIP only ships code files from scripts/.
export function buildReviewSchema(partIds = null) {
  const uniqueIds = Array.isArray(partIds)
    ? [...new Set(partIds.filter((id) => typeof id === 'string' && id.trim().length > 0))]
    : [];
  const partIdItem = uniqueIds.length > 0
    ? { type: 'string', enum: uniqueIds }
    : { type: 'string' };

  return {
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'issues', 'frequencies_observed', 'summary'],
    properties: {
      verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            't_start_s',
            't_end_s',
            'part_or_region',
            'part_ids',
            'kind',
            'severity',
            'evidence',
            'physical_expectation',
            'remedy',
            'repaint_prompt',
          ],
          properties: {
            t_start_s: { type: 'number' },
            t_end_s: { type: 'number' },
            part_or_region: { type: 'string' },
            part_ids: { type: 'array', items: partIdItem },
            kind: {
              type: 'string',
              enum: [
                'pop',
                'jitter',
                'flicker',
                'tear',
                'interpenetration',
                'vertex_explosion',
                'unnatural_frequency',
                'phase_order',
                'stiffness',
                'art_defect',
                'other',
              ],
            },
            severity: { type: 'string', enum: ['low', 'med', 'high'] },
            evidence: { type: 'string' },
            physical_expectation: { type: 'string' },
            remedy: { type: 'string', enum: ['repaint', 'rig', 'none'] },
            repaint_prompt: { type: ['string', 'null'] },
          },
        },
      },
      frequencies_observed: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['region', 'approx_hz', 'plausible', 'note'],
          properties: {
            region: { type: 'string' },
            approx_hz: { type: 'number' },
            plausible: { type: 'boolean' },
            note: { type: 'string' },
          },
        },
      },
      summary: { type: 'string' },
    },
  };
}

export const REVIEW_SCHEMA = buildReviewSchema();
