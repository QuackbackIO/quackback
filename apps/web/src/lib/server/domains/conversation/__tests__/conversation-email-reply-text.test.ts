/**
 * Replies written below the quote or between the quoted lines of a text/plain
 * body, and separator words used in a sentence: the sender's own lines are
 * kept, and history is still dropped where it is trailing.
 */
import { describe, it, expect } from 'vitest'
import { extractReplyText } from '../conversation.email-inbound'

describe('extractReplyText', () => {
  describe('a reply written between or below the quoted lines', () => {
    const ATTRIBUTION = 'On Mon, Jun 1, 2026 at 9:00 AM Support <reply+x@d> wrote:'

    it('keeps answers written between quoted lines, with the quoted lines', () => {
      const raw = [
        'Answers inline.',
        '',
        ATTRIBUTION,
        '> Which plan are you on?',
        '',
        'The yearly one.',
        '',
        '> How many seats?',
        '',
        'Twelve.',
      ].join('\n')
      expect(extractReplyText(raw)).toBe(raw)
    })

    it('keeps a reply written below the quote', () => {
      const raw = ['Hi,', '', ATTRIBUTION, '> Which region are you in?', '', 'We are in eu-west.']
      expect(extractReplyText(raw.join('\n'))).toBe(raw.join('\n'))
    })

    it('keeps only the reply when the attribution line comes first', () => {
      const raw = [ATTRIBUTION, '> Which region are you in?', '', 'We are in eu-west.']
      expect(extractReplyText(raw.join('\n'))).toBe('We are in eu-west.')
    })

    it('still drops the signature and any history below such a reply', () => {
      const reply = ['Hi,', ATTRIBUTION, '> Which region are you in?', 'We are in eu-west.']
      expect(extractReplyText([...reply, '-- ', 'Jane Visitor'].join('\n'))).toBe(reply.join('\n'))
      expect(
        extractReplyText([...reply, '', 'On Sun, May 31, 2026 Jane wrote:', '> older'].join('\n'))
      ).toBe(reply.join('\n'))
      expect(
        extractReplyText([...reply, '-----Original Message-----', 'From: Support'].join('\n'))
      ).toBe(reply.join('\n'))
    })

    it('still drops the history when only blank lines or a signature follow the quote', () => {
      const top = ['My reply.', '', ATTRIBUTION, '> previous message']
      expect(extractReplyText([...top, '', '  '].join('\n'))).toBe('My reply.')
      expect(extractReplyText([...top, '', '-- ', 'Jane Visitor'].join('\n'))).toBe('My reply.')
    })

    it('still drops history that is not quoted line by line', () => {
      const raw = ['My reply.', '', ATTRIBUTION, 'previous message', 'on two lines'].join('\n')
      expect(extractReplyText(raw)).toBe('My reply.')
    })
  })

  it('keeps the text after "Original Message" words used in a sentence', () => {
    const raw = [
      'Hello,',
      '-----Original Message----- is what the old client wrote above a reply.',
      'Ours does not. Thanks.',
    ].join('\n')
    expect(extractReplyText(raw)).toBe(raw)
  })

  it('reads many attribution lines, each with a reply below its quote, in linear time', () => {
    const block = 'On Mon, Jun 1, 2026 Support wrote:\n> quoted\nMy answer.\n'
    const timed = (copies: number) => {
      const raw = `Hi,\n${block.repeat(copies)}`.trim()
      const started = performance.now()
      expect(extractReplyText(raw)).toBe(raw)
      return performance.now() - started
    }
    timed(1000)
    expect(timed(40_000)).toBeLessThan(2000)
  })
})
