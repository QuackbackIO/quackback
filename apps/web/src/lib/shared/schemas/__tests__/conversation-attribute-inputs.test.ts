import { expect, it } from 'vitest'
import {
  createAttributeSchema,
  updateAttributeSchema,
  previewAttributeDetectionSchema,
  attributeValueCountsSchema,
  draftAttributeDescriptionsSchema,
} from '../conversation-attributes'

const option = { label: 'Plus' }
const definition = { key: 'plan', label: 'Plan', options: [option] }

it('rejects unknown fields in attribute requests and nested options', () => {
  const create = { ...definition, fieldType: 'select' }
  const update = { id: 'example', options: [option] }
  const preview = { definition, sampleMessage: 'Hello' }
  for (const [schema, value] of [
    [createAttributeSchema, create],
    [updateAttributeSchema, update],
    [previewAttributeDetectionSchema, preview],
    [attributeValueCountsSchema, { key: 'plan' }],
    [draftAttributeDescriptionsSchema, { label: 'Plan', optionLabels: ['Plus'] }],
  ] as const) {
    expect(schema.safeParse(value).success).toBe(true)
    expect(schema.safeParse({ ...value, extra: true }).success).toBe(false)
  }
  expect(updateAttributeSchema.safeParse({ ...update, key: 'changed' }).success).toBe(false)
  const options = [{ ...option, extra: true }]
  expect(createAttributeSchema.safeParse({ ...create, options }).success).toBe(false)
  expect(updateAttributeSchema.safeParse({ ...update, options }).success).toBe(false)
  for (const change of [{ options }, { extra: true }]) {
    expect(
      previewAttributeDetectionSchema.safeParse({
        ...preview,
        definition: { ...definition, ...change },
      }).success
    ).toBe(false)
  }
})
