/**
 * The AI's fallback language end to end (area LANG-AI), without a live
 * model: the fake AI server records each prompt, so the tests read what the
 * app asked for. Quackback AI in the widget and Ask AI in the help center
 * each tell the model to answer in the workspace's main language when it
 * cannot tell the language of the question, and that line follows the main
 * language when it changes.
 *
 * Languages plan, phase 2 (P2.3). The model's own choice of language is not
 * testable without a live model; the prompt is what the app controls.
 */
import { randomBytes } from 'node:crypto'
import { test, expect } from '../../support/fixtures'
import { fakeAi } from '../../support/fake-ai-client'
import {
  ISOLATED,
  ISOLATED_SKIP,
  enableAssistantRespond,
  widgetStartConversation,
} from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { hcLanguages, openHelpWidget, seedArticle, seedCollection } from '../../support/languages'

test.describe.configure({ timeout: 90_000 })

/** The prompt line that names the fallback language. */
const fallback = (name: string) => `reply in ${name}, the workspace's main language.`

test.describe(
  'the AI answers in the main language when it cannot tell',
  { tag: '@isolated' },
  () => {
    test.beforeAll(async () => {
      if (ISOLATED) await enableAssistantRespond()
    })
    test.beforeEach(() => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
    })

    test(
      'LANG-AI-1 Quackback AI in the widget is told Brazilian Portuguese, then Thai, as the main language changes',
      { tag: '@core' },
      async ({ page, marker }) => {
        for (const [main, name] of [
          ['pt-br', 'Brazilian Portuguese'],
          ['th', 'Thai'],
        ] as const) {
          const ask = `${marker}-${main}`
          // A new visitor each time: the first conversation's unread reply
          // would otherwise rename the Messages tab ("1 unread Messages").
          await page.context().clearCookies()
          await fakeAi.script({ marker: ask, reply: `Olá ${ask}` })
          try {
            await withSettings(hcLanguages({ main }), async () => {
              await widgetStartConversation(page, `Hello ${ask}`)
              // The agent's turn, not the spam check that reads the message first.
              await expect
                .poll(
                  async () =>
                    (await fakeAi.requests({ contains: ask, endpoint: 'chat' })).find((r) =>
                      r.text.includes("the workspace's main language")
                    )?.text ?? '',
                  { timeout: 30_000 }
                )
                .toContain(fallback(name))
              const turns = await fakeAi.requests({ contains: ask, endpoint: 'chat' })
              expect(turns.some((r) => r.text.includes(fallback('English')))).toBe(false)
            })
          } finally {
            await fakeAi.clear(ask)
          }
        }
      }
    )

    test(
      'LANG-AI-2 Ask AI in the help widget is told the main language, Ukrainian',
      { tag: '@nightly' },
      async ({ page, marker }) => {
        const word = `zq${randomBytes(4).toString('hex')}`
        const collection = await seedCollection({ name: `Довідка ${marker}`, locale: 'uk' })
        await seedArticle(collection, {
          locale: 'uk',
          title: `Pairing the ${word} remote`,
          body: `To pair the ${word} remote, hold the blue button. ${marker}`,
        })
        await fakeAi.script({
          marker,
          json: { kind: 'grounded', answer: `${marker} [1].`, sources: [{ articleId: '1' }] },
        })
        try {
          await withSettings(
            {
              ...hcLanguages({ main: 'uk' }),
              widget_config: { 'tabs.help': true },
            },
            async () => {
              const widget = await openHelpWidget(page, { locale: 'uk' })
              const search = widget.getByRole('searchbox').or(widget.getByRole('textbox')).first()
              await search.fill(`${word} remote`)
              await expect(async () => {
                await widget.getByRole('button').filter({ hasText: word }).first().click()
                expect(await fakeAi.requests({ contains: marker, endpoint: 'chat' })).not.toEqual(
                  []
                )
              }).toPass({ timeout: 30_000 })
              const [request] = await fakeAi.requests({ contains: marker, endpoint: 'chat' })
              expect(request!.text).toContain(fallback('Ukrainian'))
            }
          )
        } finally {
          await fakeAi.clear(marker)
        }
      }
    )
  }
)
