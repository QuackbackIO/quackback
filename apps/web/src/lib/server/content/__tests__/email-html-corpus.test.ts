/**
 * The converted output for every sample body is pinned, so a change to how
 * quoted history is found cannot alter what a real message turns into without
 * showing up here.
 */
import { describe, it, expect } from 'vitest'
import { emailHtmlToContent } from '../email-html-to-content'
import { EMAIL_HTML_SAMPLES } from './email-html-corpus'

describe('emailHtmlToContent on sample mail client bodies', () => {
  it.each(EMAIL_HTML_SAMPLES.map((sample) => [sample.name, sample.html] as const))(
    '%s',
    (_name, html) => {
      expect(emailHtmlToContent(html)).toMatchSnapshot()
    }
  )

  it('names every sample once', () => {
    const names = EMAIL_HTML_SAMPLES.map((sample) => sample.name)
    expect(new Set(names).size).toBe(names.length)
  })
})
