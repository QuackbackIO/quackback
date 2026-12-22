import { previewAttributeDetection } from './attribute-preview.service'
import type { previewAttributeDetectionSchema } from '@/lib/shared/schemas/conversation-attributes'
import type { z } from 'zod'

export async function previewAttribute(data: z.infer<typeof previewAttributeDetectionSchema>) {
  const options = data.definition.options.map((o, i) => ({
    id: o.id ?? `preview_opt_${i}`,
    label: o.label,
    description: o.description ?? null,
  }))
  return await previewAttributeDetection({
    definition: {
      key: data.definition.key,
      label: data.definition.label,
      description: data.definition.description ?? null,
      options,
    },
    sampleMessage: data.sampleMessage,
  })
}
