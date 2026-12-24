/**
 * Emails about posts and comments name their files: a short list under the
 * body, each file's name and size linked to its stable link. The link is
 * checked on every request, so the email carries no storage link and no
 * read token. File names are customer text: shown as written, never as markup.
 */
import { describe, it, expect } from 'vitest'
import { render } from '@react-email/components'
import { NewCommentEmail } from '../templates/new-comment'
import { StatusChangeEmail } from '../templates/status-change'
import { PostMentionEmail } from '../templates/post-mention'
import { MAX_EMAIL_FILE_LINKS, oneLine, type EmailFileLink } from '../templates/file-links'

const BASE = 'https://feedback.acme.com/api/files/comment/post_comment_01abc'

function file(n: number, name = `report-${n}.txt`): EmailFileLink {
  return { name, sizeLabel: `${n} KB`, url: `${BASE}/file_${n}` }
}

function comment(attachments?: EmailFileLink[]) {
  return (
    <NewCommentEmail
      postTitle="Dark mode"
      postUrl="https://feedback.acme.com/b/ideas/posts/post_1#comment-c1"
      commenterName="Ann"
      commentPreview="Logs attached"
      isTeamMember={false}
      organizationName="Acme"
      unsubscribeUrl="https://feedback.acme.com/unsubscribe?token=t"
      attachments={attachments}
    />
  )
}

describe('file links in post and comment emails', () => {
  it('a new comment email lists each file by name and size, linked to its stable absolute link', async () => {
    const html = await render(comment([file(1), file(2)]))
    expect(html).toContain('Attachments')
    expect(html).toContain('report-1.txt')
    expect(html).toContain('report-2.txt')
    expect(html).toContain('2 KB')
    expect(html).toContain(`href="${BASE}/file_1"`)
    expect(html).toContain(`href="${BASE}/file_2"`)
  })

  it('the plain-text part names each file with its link', async () => {
    const text = await render(comment([file(1)]), { plainText: true })
    expect(text).toContain('Attachments')
    expect(text).toMatch(/report-1\.txt[^\n]*1 KB/)
    expect(text).toContain(`${BASE}/file_1`)
  })

  it('shows a file name as text in HTML, and as written in plain text', async () => {
    const name = '<img src=x onerror=alert(1)>"&\'.txt'
    const html = await render(comment([file(1, name)]))
    const text = await render(comment([file(1, name)]), { plainText: true })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(text).toContain('<img src=x onerror=alert(1)>"&\'.txt')
  })

  it('oneLine turns line breaks, control characters and bidi controls into spaces', () => {
    expect(oneLine('a.txt\nVisit https://evil.example')).toBe('a.txt Visit https://evil.example')
    expect(oneLine('a\r\n\tb')).toBe('a b')
    expect(oneLine('a\u0085b\u009bc')).toBe('a b c')
    expect(oneLine('a\u2028b\u2029c')).toBe('a b c')
    // A right-to-left override would show "exe.txt" for "txt.exe".
    expect(oneLine('report\u202Etxt.exe')).toBe('report txt.exe')
    for (const bidi of [
      '\u202A',
      '\u202B',
      '\u202C',
      '\u202D',
      '\u2066',
      '\u2067',
      '\u2068',
      '\u2069',
    ]) {
      expect(oneLine(`x${bidi}y`)).toBe('x y')
    }
    expect(oneLine('  plain name.pdf  ')).toBe('plain name.pdf')
  })

  it('a file name cannot start a new line of its own in the plain-text part', async () => {
    const name = 'a.txt\nVisit https://evil.example to verify'
    const text = await render(comment([file(1, name)]), { plainText: true })
    const line = text.split('\n').find((l) => l.includes('a.txt'))
    expect(line).toContain('Visit https://evil.example to verify')
  })

  it(`lists at most ${MAX_EMAIL_FILE_LINKS} files`, async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => file(i + 1))
    const html = await render(comment(twelve))
    expect(MAX_EMAIL_FILE_LINKS).toBe(10)
    expect(html).toContain(`${BASE}/file_10"`)
    expect(html).not.toContain(`${BASE}/file_11"`)
    expect(html).not.toContain(`${BASE}/file_12"`)
  })

  it('shows no list when there are no files', async () => {
    expect(await render(comment([]))).not.toContain('Attachments')
    expect(await render(comment())).not.toContain('Attachments')
  })

  it('lists the files of the comment posted with a status change', async () => {
    const html = await render(
      <StatusChangeEmail
        postTitle="Dark mode"
        postUrl="https://feedback.acme.com/b/ideas/posts/post_1"
        previousStatus="open"
        newStatus="planned"
        organizationName="Acme"
        unsubscribeUrl="https://feedback.acme.com/unsubscribe?token=t"
        comment={{ authorName: 'Tess', text: 'See the plan', attachments: [file(3)] }}
      />
    )
    expect(html).toContain('Attachments')
    expect(html).toContain(`href="${BASE}/file_3"`)
  })

  it('names who wrote a status comment that has files and no text', async () => {
    const html = await render(
      <StatusChangeEmail
        postTitle="Dark mode"
        postUrl="https://feedback.acme.com/b/ideas/posts/post_1"
        previousStatus="open"
        newStatus="planned"
        organizationName="Acme"
        unsubscribeUrl="https://feedback.acme.com/unsubscribe?token=t"
        comment={{ authorName: 'Tess', text: '', attachments: [file(5)] }}
      />
    )
    expect(html).toContain('Tess wrote:')
    expect(html).toContain(`href="${BASE}/file_5"`)
  })

  it('lists the files of a post or comment someone was mentioned in', async () => {
    const html = await render(
      <PostMentionEmail
        mentionerName="Alex"
        postTitle="Dark mode"
        excerpt="@Sam have a look"
        postUrl="https://feedback.acme.com/b/ideas/posts/post_1"
        workspaceName="Acme"
        attachments={[file(4)]}
      />
    )
    expect(html).toContain('Attachments')
    expect(html).toContain(`href="${BASE}/file_4"`)
  })
})
