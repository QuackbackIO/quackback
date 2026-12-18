/**
 * The sections of Quackback AI > Training, in page order. Each is a stable
 * anchor (`/admin/settings/ai/training#qa`), so a link can land on one.
 */
export const TRAINING_SECTIONS = ['sources', 'documents', 'websites', 'qa', 'guidance'] as const

export type TrainingSection = (typeof TRAINING_SECTIONS)[number]

/** The section a hash (`#qa` or `qa`) names, or null for anything else. */
export function trainingSectionFromHash(hash: string): TrainingSection | null {
  const id = hash.replace(/^#/, '')
  return (TRAINING_SECTIONS as readonly string[]).includes(id) ? (id as TrainingSection) : null
}
