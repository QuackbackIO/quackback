import { stripHtml, truncate } from '@/lib/server/events/hook-utils'

type PostMedia = {
  kind: 'image' | 'video'
  url: string
  label: string
}

const VIDEO_FILE_RE = /\.(?:m4v|mov|mp4|webm)(?:[?#]|$)/i

/**
 * Markdown links and images in post content, which anyone who can post
 * writes. Each pattern reads its input one way only: the target ends at the
 * first space or closing parenthesis and the optional title starts at that
 * space, so the same text is never tried as several target and title splits.
 * Label, target and title each have a length bound, which caps the work an
 * unclosed opener costs however much text follows it.
 */
const IMAGE_RE = /!\[([^\]]{0,500})\]\(([^)\s]{1,2048})(?:\s[^)]{0,500})?\)/g
const LINK_RE = /(?<!!)\[([^\]]{0,500})\]\(([^)\s]{1,2048})(?:\s[^)]{0,500})?\)/g
const LINK_OR_IMAGE_PARTS_RE = /(!?\[[^\]]{0,500}\]\()([^)\s]{1,2048})((?:\s[^)]{0,500})?\))/g
const LINK_OR_IMAGE_RE = /!?\[[^\]]{0,500}\]\([^)]{1,2548}\)/g

function absoluteMediaUrl(rawUrl: string, rootUrl: string): string {
  const url = rawUrl.trim().replace(/^<|>$/g, '')
  if (!url.startsWith('/')) return url
  try {
    return new URL(url, `${rootUrl.replace(/\/$/, '')}/`).toString()
  } catch {
    return url
  }
}

function attribute(tag: string, name: string): string {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))
  return match?.[2] ?? ''
}

function fileName(url: string): string {
  try {
    const path = new URL(url, 'https://quackback.invalid').pathname
    return decodeURIComponent(path.split('/').pop() || 'recording')
  } catch {
    return 'recording'
  }
}

function safeAlt(raw: string): string {
  return raw.replace(/[\[\]\r\n]/g, ' ').trim()
}

function videoLabel(rawLabel: string, url: string): string {
  const label = safeAlt(rawLabel)
  return !label || label === url || label.startsWith('/') || /^https?:\/\//i.test(label)
    ? fileName(url)
    : label
}

/** Extract rich media before the legacy HTML-stripping step removes its tags. */
function extractMedia(content: string, rootUrl: string): PostMedia[] {
  const media: PostMedia[] = []
  const seen = new Set<string>()
  const add = (kind: PostMedia['kind'], rawUrl: string, label: string) => {
    const url = absoluteMediaUrl(rawUrl, rootUrl)
    if (!url || seen.has(url)) return
    seen.add(url)
    media.push({ kind, url, label: safeAlt(label) })
  }

  for (const match of content.matchAll(/<(img|video)\b[^>]*>/gi)) {
    const tag = match[0]
    const kind = match[1].toLowerCase() === 'video' ? 'video' : 'image'
    add(kind, attribute(tag, 'src'), attribute(tag, kind === 'video' ? 'title' : 'alt'))
  }

  for (const match of content.matchAll(IMAGE_RE)) {
    add('image', match[2], match[1])
  }

  for (const match of content.matchAll(LINK_RE)) {
    if (VIDEO_FILE_RE.test(match[2])) add('video', match[2], match[1])
  }

  return media
}

/** Make app-relative markdown assets fetchable outside Quackback, preserving formatting. */
export function absolutizeMarkdownUrls(
  content: string,
  rootUrl: string,
  embedVideos: boolean
): string {
  return content.replace(LINK_OR_IMAGE_PARTS_RE, (_all, open, url, close) => {
    const absolute = absoluteMediaUrl(url, rootUrl)
    if (!embedVideos || !VIDEO_FILE_RE.test(absolute) || open.startsWith('!')) {
      return `${open}${absolute}${close}`
    }
    const label = videoLabel(open.slice(1, open.indexOf(']')), absolute)
    return `![Video: ${label}](${absolute}${close.slice(0, -1)})`
  })
}

function mediaMarkdown(media: PostMedia, embedVideos: boolean): string {
  if (media.kind === 'video') {
    return `${embedVideos ? '!' : ''}[Video: ${videoLabel(media.label, media.url)}](${media.url})`
  }
  return `![${media.label || 'Screenshot'}](${media.url})`
}

/** Keep media complete and fetchable even when the narrative is shortened. */
export function buildIntegrationPostContent(
  source: string,
  rootUrl: string,
  options: { embedVideos?: boolean; maxLength?: number } = {}
): string {
  const { embedVideos = false, maxLength = 2000 } = options
  const media = extractMedia(source, rootUrl)
  const markdown = absolutizeMarkdownUrls(stripHtml(source), rootUrl, embedVideos)
  let content = truncate(markdown, maxLength)
  if (markdown.length > maxLength) {
    const cutoff = maxLength - 3
    // Do not leave partial images/links as broken markup in the shortened narrative.
    for (const match of markdown.matchAll(LINK_OR_IMAGE_RE)) {
      if (match.index < cutoff && match.index + match[0].length > cutoff) {
        content = markdown.slice(0, match.index) + '...'
        break
      }
    }
  }
  const retained = new Set(extractMedia(content, rootUrl).map((item) => item.url))
  const omitted = media
    .filter((item) => !retained.has(item.url))
    .map((item) => mediaMarkdown(item, embedVideos))
  return [content, ...(omitted.length ? ['', '**Attachments**', ...omitted] : [])].join('\n')
}
