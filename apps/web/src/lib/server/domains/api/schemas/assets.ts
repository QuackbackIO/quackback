import { resource } from './resource'
import { RequestTooLargeSchema, validationErrors } from './errors'
import { assetQuery } from '../assets-contract'
import { z } from 'zod'
const text = z.string(),
  n = z.number()
const asset = z.object({ key: text, url: text, size: n, contentType: text, staged: z.boolean() })
const upload = {
  binary: true,
  query: assetQuery,
  created: true,
  data: asset,
  errors: {
    ...validationErrors('ASSET_FILE_TYPE'),
    413: {
      description:
        'Use a smaller file. Check assetUploadLimits in GET /me for the byte limit. The request limit is 4 MiB. Some file types have a lower limit.',
      content: {
        'application/json': {
          schema: z.union([
            RequestTooLargeSchema,
            z.object({ error: z.object({ code: z.literal('PAYLOAD_TOO_LARGE'), message: text }) }),
          ]),
        },
      },
    },
    503: {
      description: 'File storage is not configured or the service is temporarily unavailable.',
      content: {
        'application/json': {
          schema: z.object({
            error: z.object({
              code: z.enum(['STORAGE_NOT_CONFIGURED', 'SERVICE_UNAVAILABLE']),
              message: text,
              requestId: text.optional(),
            }),
          }),
        },
      },
    },
  },
}
const removed = z.object({ removed: z.literal(true) })
const limits = z.object({
  configured: z.boolean(),
  imageTypes: z.array(text),
  maxImageBytes: n,
  maxHeaderSvgBytes: n,
  stageHours: n,
  fonts: z.record(text, z.object({ type: text, format: text, maxBytes: n })),
})

resource('/assets/status', 'Assets', {
  get: { summary: 'Show media storage availability and file limits', data: limits },
})
resource('/assets/icon', 'Assets', {
  post: {
    summary: 'Upload a staged workspace icon',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Publish this with a matching favicon in portal publish.',
    ...upload,
  },
})
resource('/assets/favicon', 'Assets', {
  post: {
    summary: 'Upload a staged favicon',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Publish this with the corresponding icon in portal publish.',
    ...upload,
  },
})
resource('/assets/header-logo', 'Assets', {
  post: {
    summary: 'Upload a staged header logo or its dark version',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. SVG up to 512 KiB is sanitized. Assign the key to logo.wideKey or logo.darkKey in portal publish.',
    ...upload,
    errors: { ...upload.errors, ...validationErrors('ASSET_FILE_TYPE', 'SVG_NOT_SAFE') },
  },
})
resource('/assets/font', 'Assets', {
  post: {
    summary: 'Upload a staged portal font',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. WOFF2, WOFF, TTF or OTF. Check assetUploadLimits in GET /me for file limits. Use the key when publishing your theme.',
    ...upload,
  },
})
resource('/assets/agent-avatar', 'Assets', {
  post: {
    summary: 'Upload a Quackback AI Agent avatar',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Assign the URL to the agent after reviewing its current revision.',
    ...upload,
  },
})
resource('/assets/article-image', 'Assets', {
  post: {
    summary: 'Upload a public Help Center image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Use the URL in an article.',
    ...upload,
  },
})
resource('/assets/changelog-image', 'Assets', {
  post: {
    summary: 'Upload a public changelog image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Use the URL in a changelog entry.',
    ...upload,
  },
})
resource('/assets/post-image', 'Assets', {
  post: {
    summary: 'Upload a public feedback image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Use files upload for attachments that need the access rules of the post.',
    ...upload,
  },
})
resource('/profile/avatar', 'Assets', {
  post: {
    summary: 'Set your personal avatar',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. The key owner’s upload is saved and applied immediately.',
    ...upload,
  },
  delete: { summary: 'Remove your uploaded avatar', data: removed },
})
resource('/widget/hero', 'Assets', {
  post: {
    summary: 'Set the messenger Home hero image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Saves and applies the image immediately.',
    ...upload,
  },
  delete: { summary: 'Remove the Home image and restore the plain header', data: removed },
})
