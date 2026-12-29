import { checkMarkdownImages } from './markdown-images'
import { readFileBytes, decode, digest } from '../files'
import { confirm } from '../prompt'
import { yesOption, type Spec } from '../registry'
import { object, Problem, failure, usage, sanitize, type Options, type Result } from '../result'
import { target } from './plans'
import { changelogCheck } from './recovery'
import { uncertain } from './client'
import { changelogNotice } from './notices'
import { isId } from './types'
import type { ReleaseInput } from './wire.generated'

async function publish(opts: Options): Promise<Result> {
  const { key, title, file } = opts
  if (opts.notify !== undefined && opts.notify !== 'true' && opts.notify !== 'false')
    usage('Set --notify to true or false.')
  const silent = opts.notify === 'false'
  if (!key || key.length > 200 || !/^[a-zA-Z0-9][\w./-]*@[a-zA-Z0-9][\w.+/-]*$/.test(key))
    usage('Set --key to a durable repository@tag of up to 200 characters.')
  if (!title?.trim() || title.length > 200 || /[\0\r\n]/.test(title) || !file)
    usage('Supply --title with one line of up to 200 characters and --file with a Markdown body.')
  let content: string
  try {
    content = decode(await readFileBytes(file, 1024 * 1024))
  } catch {
    usage('Choose a readable UTF-8 Markdown file of up to 1 MiB.')
  }
  if (!content.trim() || content.length > 200000 || content.includes('\0'))
    usage('Supply 1–200,000 characters of Markdown text.')
  if (Buffer.byteLength(JSON.stringify({ key, title, content })) + 128 > 1024 * 1024)
    usage('The JSON request must fit within 1 MiB.')
  checkMarkdownImages(content, 'publish')
  const payloadDigest = digest(
    JSON.stringify(silent ? ['v2', title, content, 'silent'] : ['v1', title, content])
  )
  const { client, destination, me } = await target(opts)
  if (!me.capabilities.changelogPublish)
    throw new Problem(
      'publish_unavailable',
      'This instance or key does not support publishing by release key. Check write:changelog and changelog.manage.'
    )
  if (silent && !me.capabilities.changelogDelivery)
    throw new Problem(
      'delivery_unavailable',
      'This server cannot confirm a silent release. Upgrade it before publishing.'
    )
  const body: ReleaseInput = {
    workspaceId: me.workspaceId,
    key,
    title,
    content,
    ...(silent ? { notify: false } : {}),
  }
  const summary = [
    'Workspace  ' + client.origin + ' · ' + me.workspaceId,
    'Release    ' + key,
    'Title      ' + sanitize(title),
    'Body       ' + content.length + ' characters · payload SHA-256 ' + payloadDigest,
  ].join('\n')
  await confirm({ action: 'Publish release', resource: key, summary }, opts, client, [
    'A new release publishes immediately. Repeating the same release returns its original receipt.',
    changelogNotice(!silent),
  ])
  try {
    const { data } = await client.request('/changelog/releases', { method: 'POST', body })
    if (
      !object(data) ||
      !isId(data.id, 'changelog') ||
      data.payloadDigest !== payloadDigest ||
      typeof data.publishedAt !== 'string' ||
      !Number.isFinite(Date.parse(data.publishedAt))
    )
      throw uncertain()
    return {
      data: { key, id: data.id, publishedAt: data.publishedAt, payloadDigest },
      meta: destination,
      human: 'Publication receipt for ' + key + ' · ' + data.id + ' · ' + data.publishedAt,
    }
  } catch (e) {
    const error = failure(e)
    if (error.status === 409 && error.details.serverCode === 'RELEASE_KEY_CONFLICT')
      throw new Problem(
        'release_key_conflict',
        'A different announcement already owns this release key. Review the original release.',
        1,
        { ...error.details, retryable: false }
      )
    if (error.exit !== 12) throw error
    const check = 'quackback ' + changelogCheck + client.profileFlag
    return {
      data: { key, payloadDigest },
      exit: 12,
      meta: destination,
      error: {
        ...error.toJSON(),
        checkCommand: check,
        hint:
          `Run ${check} to check the release. ` +
          (silent ? '' : 'A different key can send notifications again. ') +
          'Retry this exact title, file, notification choice and key in the same workspace to recover the original receipt.',
      },
    }
  }
}

export const publishCommand: Spec = {
  path: 'changelog publish',
  effect: 'write',
  description: 'Publish a Markdown release once by repository and tag',
  keywords: 'CI automate ship release notes idempotent retry',
  scope: 'write:changelog',
  permission: 'changelog.manage',
  options: [
    ['--key <repository@tag>', 'Stable workspace release key'],
    ['--title <text>', 'Release title'],
    ['--file <file>', 'UTF-8 Markdown body without images'],
    [
      '--notify <boolean>',
      'Notify eligible subscribers by email and in-app on first publication (default true). False also skips changelog.published webhooks.',
    ],
    yesOption,
  ],
  fields: ['key', 'id', 'publishedAt', 'payloadDigest'],
  example:
    'quackback changelog publish --key org/app@v2 --title v2 --file notes.md --profile work --yes',
  run: (_, opts) => publish(opts),
}
