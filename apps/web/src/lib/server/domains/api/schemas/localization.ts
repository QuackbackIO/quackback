import { resource } from './resource'
import { conflictErrors } from './errors'
import { widgetChange, languagePreview, helpDraft, messengerDraft } from '../localization-contract'
import { z } from 'zod'
import { updateWidgetConfigSchema } from '@/lib/shared/schemas/widget-settings'
const text = z.string(),
  n = z.number(),
  b = z.boolean()
const review = z.object({
  revision: text,
  value: updateWidgetConfigSchema,
  languages: z.object({ defaultLanguage: text, extra: z.array(text) }),
})
const languages = z.object({
  defaultLanguage: text,
  extra: z.array(text),
  held: z.array(text),
  canTranslate: b,
})
const auto = z.object({ on: b, blocked: z.enum(['no_model', 'plan']).nullable() })
const summary = z.object({
  defaultLanguage: text,
  languages: z.array(
    z.object({ language: text, toReview: z.object({ articles: n, changelog: n }), held: b })
  ),
  limit: n.nullable(),
  postsTranslatedThisMonth: n,
  glossary: z.array(z.object({ term: text, translations: z.record(text, text) })),
  automatic: z.object({ articles: auto, changelog: auto, conversations: auto, posts: auto }),
})
const impact = z.object({
  from: text,
  to: text,
  toIsExtraLanguage: b,
  swappedArticles: n,
  swappedCollections: n,
  relabelledArticles: n,
  relabelledCollections: n,
  keptArticles: n,
  keptCollections: n,
})
const draft = z.object({
  kind: z.enum(['draft', 'paused', 'failed']),
  texts: z.record(text, text).optional(),
})

resource('/widget/configuration', 'Widget', {
  get: { summary: 'Read editable widget settings and their revision', data: review },
  patch: {
    summary: 'Update widget appearance, tabs, Messenger or visitor analytics',
    description:
      'Use the revision from widget get. Home cards and translations replace their whole lists. Change AI deployment with agent deploy and office hours with settings plan office_hours.',
    body: widgetChange,
    errors: conflictErrors('STALE_REVIEW'),
    data: review,
  },
})
resource('/languages', 'Settings', {
  get: {
    summary: 'Review language coverage, translation backlog, glossary and limits',
    data: summary,
  },
})
resource('/languages/preview', 'Settings', {
  get: {
    summary: 'Count articles and collections that would change when switching the default language',
    description:
      'The counts show the current impact. Use settings plan languages to review the actual settings change.',
    query: languagePreview,
    data: impact,
  },
})
resource('/languages/help-center', 'Settings', {
  get: {
    summary: 'List editable or held Help Center languages and translation availability',
    data: languages,
  },
  post: {
    summary: 'Draft localized Help Center text without publishing it',
    description: 'May consume AI allowance. Review returned text before saving it.',
    body: helpDraft,
    data: draft,
  },
})
resource('/languages/messenger', 'Settings', {
  get: { summary: 'List Messenger text languages and translation availability', data: languages },
  post: {
    summary: 'Draft localized Messenger text without changing the widget',
    description: 'May consume AI allowance. Review returned text before saving it.',
    body: messengerDraft,
    data: draft,
  },
})
