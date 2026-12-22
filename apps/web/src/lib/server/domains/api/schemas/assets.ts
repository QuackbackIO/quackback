import { resource } from './resource'
import { assetQuery } from '../assets-contract'
import { z } from 'zod'
const text = z.string(),
  n = z.number()
const asset = z.object({ key: text, url: text, size: n, contentType: text, staged: z.boolean() })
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
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/assets/favicon', 'Assets', {
  post: {
    summary: 'Upload a staged favicon',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Publish this with the corresponding icon in portal publish.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/assets/header-logo', 'Assets', {
  post: {
    summary: 'Upload a staged header logo or its dark version',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. SVG up to 512 KiB is sanitized. Assign the key to logo.wideKey or logo.darkKey in portal publish.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/assets/font', 'Assets', {
  post: {
    summary: 'Upload a staged portal font',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. WOFF2, WOFF, TTF or OTF. Run assets status for file limits. Use the key when publishing your theme.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/assets/agent-avatar', 'Assets', {
  post: {
    summary: 'Upload a Quackback AI Agent avatar',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Assign the URL to the agent after reviewing its current revision.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/assets/article-image', 'Assets', {
  post: {
    summary: 'Upload a public Help Center image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Use the URL in an article.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/assets/changelog-image', 'Assets', {
  post: {
    summary: 'Upload a public changelog image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Use the URL in a changelog entry.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/assets/post-image', 'Assets', {
  post: {
    summary: 'Upload a public feedback image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Use files upload for attachments that need the access rules of the post.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
})
resource('/profile/avatar', 'Assets', {
  post: {
    summary: 'Set your personal avatar',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. The key owner’s upload is saved and applied immediately.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
  delete: { summary: 'Remove your uploaded avatar', data: removed },
})
resource('/widget/hero', 'Assets', {
  post: {
    summary: 'Set the messenger Home hero image',
    description:
      'Use --file with a local file, or --file - and --file-name for stdin. The uploaded image or font will be public by URL. Saves and applies the image immediately.',
    binary: true,
    query: assetQuery,
    created: true,
    data: asset,
  },
  delete: { summary: 'Remove the Home image and restore the plain header', data: removed },
})
