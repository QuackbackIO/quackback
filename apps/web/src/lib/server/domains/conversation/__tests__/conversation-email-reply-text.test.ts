/**
 * The sender's own lines around the quoted lines of a text/plain body: answers
 * written between the quoted lines, a reply written below them, a footer under
 * a reply written on top, and separator words used in a sentence.
 */
import { describe, it, expect } from 'vitest'
import { extractReplyText } from '../conversation.email-inbound'

const ATTRIBUTION = 'On Mon, Jun 1, 2026 at 9:00 AM Support <reply+x@d> wrote:'
const text = (...lines: string[]) => lines.join('\n')

describe('extractReplyText', () => {
  describe('answers written between the quoted lines', () => {
    const inline = [
      ATTRIBUTION,
      '> Which plan are you on?',
      '',
      'The yearly one.',
      '',
      '> How many seats?',
      '',
      'Twelve.',
    ]

    it('keeps the answers with the quoted lines and the attribution', () => {
      expect(extractReplyText(text('Answers inline.', '', ...inline))).toBe(
        text('Answers inline.', '', ...inline)
      )
      expect(extractReplyText(text(...inline))).toBe(text(...inline))
    })

    it('keeps an answer between two quoted blocks with none below the second', () => {
      const raw = text('Hi,', ATTRIBUTION, '> Which plan?', 'The yearly one.', '> How many seats?')
      expect(extractReplyText(raw)).toBe(
        text('Hi,', ATTRIBUTION, '> Which plan?', 'The yearly one.')
      )
    })

    it('still drops the signature and any history below the answers', () => {
      const kept = text('Hi,', ...inline)
      expect(extractReplyText(text(kept, '-- ', 'Jane Visitor'))).toBe(kept)
      expect(extractReplyText(text(kept, '', 'On Sun, May 31, 2026 Jane wrote:', '> older'))).toBe(
        kept
      )
      expect(extractReplyText(text(kept, '-----Original Message-----', 'From: Support'))).toBe(kept)
      expect(extractReplyText(text(kept, '', 'From: Support', 'Sent: Sunday', 'older'))).toBe(kept)
    })
  })

  describe('a reply written below the quote', () => {
    it('keeps the reply without the quoted lines', () => {
      const raw = text(ATTRIBUTION, '> Which region are you in?', '', 'We are in eu-west.')
      expect(extractReplyText(raw)).toBe('We are in eu-west.')
      expect(extractReplyText(text('Hi,', '', raw))).toBe(text('Hi,', '', 'We are in eu-west.'))
    })
  })

  describe('a reply written on top with more text below the quote', () => {
    const top = ['My reply.', '', ATTRIBUTION, '> previous message', '> on two lines']

    it.each([
      ['a disclaimer', ['', 'CONFIDENTIALITY NOTICE: This email is confidential.']],
      ['an antivirus line', ['', 'This email has been checked for viruses.', 'www.example.com']],
      ['a signature with no delimiter', ['', 'Kind regards,', 'Jane Visitor']],
      ['a line added by the phone', ['', 'Sent from my phone']],
      ['one more line of the reply', ['PS: the export is fine now.']],
    ])('keeps the reply and %s, without the quote', (_name, below) => {
      const kept = extractReplyText(text(...top, ...below))
      expect(kept).toBe(text('My reply.', '', ...below.filter((line) => line !== '')))
      expect(kept).not.toContain('previous message')
      expect(kept).not.toContain('wrote:')
    })

    it.each([
      ['nothing', []],
      ['blank lines', ['', '  ']],
      ['a signature', ['', '-- ', 'Jane Visitor']],
      ['a mailing list rule', ['_______________________________________________', 'users list']],
    ])('keeps only the reply when %s follows the quote', (_name, below) => {
      expect(extractReplyText(text(...top, ...below))).toBe('My reply.')
    })

    it('reads a line under a long quoted line that stops mid-sentence as its wrapped tail', () => {
      const long = '> a long quoted line that the sending client wrapped badly, so that the'
      expect(long.length).toBeGreaterThanOrEqual(70)
      const wrapped = text('My reply.', '', ATTRIBUTION, long, 'Tail lost its mark', '> next line')
      expect(extractReplyText(wrapped)).toBe('My reply.')
    })

    it('keeps one-line answers typed directly under long quoted questions', () => {
      const question = (about: string) =>
        `> Is the ${about} present in the file that you uploaded on Monday morning?`
      expect(question('header row').length).toBeGreaterThanOrEqual(70)
      const raw = text(
        'See inline.',
        '',
        ATTRIBUTION,
        question('header row'),
        'yes',
        question('delimiter'),
        'a semicolon',
        '> The next step would be to try the import once more with these settings:',
        'done, it works',
        '> Thanks,',
        '> Sam'
      )
      expect(extractReplyText(raw)).toBe(raw.split('\n').slice(0, -2).join('\n'))
    })

    it('keeps an answer under a short quoted line', () => {
      const answered = text('My reply.', '', ATTRIBUTION, '> Which plan', 'Yearly.', '> Seats?')
      expect(extractReplyText(answered)).toBe(
        text('My reply.', '', ATTRIBUTION, '> Which plan', 'Yearly.')
      )
    })

    it('drops history that is not quoted line by line, and what follows it', () => {
      const raw = text('My reply.', '', ATTRIBUTION, 'previous message', '> older', 'footer')
      expect(extractReplyText(raw)).toBe('My reply.')
    })

    it('drops an unquoted header block and the history under it', () => {
      const raw = text(...top, '', 'From: Bob', 'Sent: Sunday', 'older history')
      expect(extractReplyText(raw)).toBe('My reply.')
      const kept = text(...top, '', 'From: the docs it says X.', 'Is that right?')
      expect(extractReplyText(kept)).toBe(
        text('My reply.', '', 'From: the docs it says X.', 'Is that right?')
      )
    })
  })

  it('keeps the text after "Original Message" words used in a sentence', () => {
    const raw = text(
      'Hello,',
      '-----Original Message----- is what the old client wrote above a reply.',
      'Ours does not. Thanks.'
    )
    expect(extractReplyText(raw)).toBe(raw)
  })

  it('reads a long run of quoted lines and answers in linear time', () => {
    const timed = (copies: number) => {
      const raw = text('Hi,', ATTRIBUTION, '> quoted\nMy answer.\n'.repeat(copies)).trim()
      const started = performance.now()
      expect(extractReplyText(raw)).toBe(raw)
      return performance.now() - started
    }
    timed(1000)
    expect(timed(200_000)).toBeLessThan(2000)
  })
})
