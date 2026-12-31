/**
 * Changelog translation API registrations: an entry's versions in other
 * languages. The same service functions as the editor.
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  createItemResponseSchema,
  createRequestBodySchema,
  asSchema,
} from '../openapi'
import { MarkdownBodySchema, TimestampSchema } from './common'
import { errorResponses } from './errors'
import { ChangelogTranslationSummarySchema } from './changelog'

const MANAGE = 'Requires the changelog.manage permission.'
const VIEW = 'Requires the changelog.view_draft permission.'
const LANGUAGES = 'en, de, fr, es, ar, ru, pt-br, zh-cn, zh-tw, nl, pl, th, uk'

const entryIdParam = {
  name: 'entryId',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description: 'Changelog entry ID',
} as const
const localeParam = {
  name: 'locale',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description: `The language (${LANGUAGES}): the default language or one of the supported languages, not the entry's own.`,
} as const

const ChangelogTranslationSchema = ChangelogTranslationSummarySchema.extend({
  content: z.string().meta({ description: 'The body as Markdown' }),
  check: z
    .object({
      ok: z.boolean(),
      problems: z.array(z.object({ code: z.string(), detail: z.string().optional() })),
    })
    .nullable()
    .meta({
      description:
        'The checks on an AI draft (code, link and image targets, nothing empty); null for a version a person wrote',
    }),
})

const PutChangelogTranslationBody = createRequestBodySchema({
  title: z.string().min(1).max(200),
  content: MarkdownBodySchema.meta({ description: 'The body as Markdown' }),
  status: z.enum(['draft', 'published']).optional().meta({
    description:
      'A new version is a draft unless published is given; saving an existing one keeps its state unless a status is given',
  }),
})

const translationResponse = {
  200: {
    description: 'The version',
    content: {
      'application/json': {
        schema: createItemResponseSchema(ChangelogTranslationSchema, 'ChangelogTranslation'),
      },
    },
  },
}

registerPath('/changelog/{entryId}/translations', {
  get: {
    tags: ['Changelog'],
    summary: "List an entry's languages",
    description: `Every version the entry has in other languages, drafts included, with whether each is behind the entry's text. ${VIEW}`,
    parameters: [entryIdParam],
    responses: {
      200: {
        description: 'The versions',
        content: {
          'application/json': {
            schema: createItemResponseSchema(
              z.array(ChangelogTranslationSummarySchema),
              'ChangelogTranslations'
            ),
          },
        },
      },
      ...errorResponses(403, 404),
    },
  },
})

registerPath('/changelog/{entryId}/translations/{locale}', {
  get: {
    tags: ['Changelog'],
    summary: 'Get one language of an entry',
    description: `The version's title and Markdown body, draft or published. ${VIEW}`,
    parameters: [entryIdParam, localeParam],
    responses: { ...translationResponse, ...errorResponses(400, 403, 404) },
  },
  put: {
    tags: ['Changelog'],
    summary: 'Write one language of an entry',
    description: `Creates or replaces the entry's version in a language from Markdown. A new version records the entry text it was made from. Publishing it shows it to readers of that language and to the emails of later sends. ${MANAGE}`,
    parameters: [entryIdParam, localeParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(PutChangelogTranslationBody) } },
    },
    responses: { ...translationResponse, ...errorResponses(400, 403, 404) },
  },
  delete: {
    tags: ['Changelog'],
    summary: 'Delete one language of an entry',
    description: `Readers of that language get the entry's own text again, with a notice. ${MANAGE}`,
    parameters: [entryIdParam, localeParam],
    responses: { 204: { description: 'Version deleted' }, ...errorResponses(400, 403, 404) },
  },
})

const AiDraftOutcomeSchema = z.object({
  kind: z.enum(['draft', 'paused', 'exists']).meta({
    description:
      'draft: AI wrote a draft of the missing language (never published). paused: the AI allowance is used up until pausedUntil. exists: the entry already has a version in this language; AI never replaces one',
  }),
  translation: ChangelogTranslationSchema.optional(),
  pausedUntil: TimestampSchema.optional(),
})

registerPath('/changelog/{entryId}/translations/{locale}/ai-draft', {
  post: {
    tags: ['Changelog'],
    summary: 'Draft one language with AI',
    description: `AI translates the entry into a language it has no version in yet, as a draft for review. Needs an AI model and the AI translation plan feature. ${MANAGE}`,
    parameters: [entryIdParam, localeParam],
    responses: {
      200: {
        description: 'What happened',
        content: {
          'application/json': {
            schema: createItemResponseSchema(AiDraftOutcomeSchema, 'ChangelogAiDraftOutcome'),
          },
        },
      },
      ...errorResponses(400, 403, 404),
    },
  },
})

registerPath('/changelog/{entryId}/translations/{locale}/mark-current', {
  post: {
    tags: ['Changelog'],
    summary: 'Mark a language as up to date',
    description: `Says the version already matches the entry's text as it is now. ${MANAGE}`,
    parameters: [entryIdParam, localeParam],
    responses: { ...translationResponse, ...errorResponses(400, 403, 404) },
  },
})
