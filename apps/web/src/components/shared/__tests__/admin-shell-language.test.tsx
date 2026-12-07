// @vitest-environment happy-dom
/**
 * The admin shell and the shared parts every page shows read in the
 * teammate's language: the shell's strings ride the admin seed, and the
 * parts that work outside React (the slash menu, error notices) take their
 * words from the page.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { createIntl, IntlProvider } from 'react-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import en from '@/locales/en.json'
import { adminSeedMessages, loadPortalMessages, messageArea } from '@/lib/shared/i18n'
import { describeError, noticeText, ERROR_NOTICE_MESSAGES } from '@/lib/shared/describe-error'
import { ERROR_CODE_MESSAGES } from '@/lib/shared/error-code-messages'
import { errorNoticeWords, setErrorNoticeWords } from '@/lib/client/error-notice-words'
import { StateBadge } from '@/components/shared/state-badge'
import { ErrorNoticeLanguage } from '@/lib/client/error-notice-words'

/** Mounts the notice words and waits for the code words, which load on demand. */
async function mountWorded(ui: React.ReactElement) {
  const view = render(ui)
  await waitFor(() => expect(Object.keys(errorNoticeWords().codes ?? {})).not.toHaveLength(0))
  return view
}
import { Calendar } from '@/components/ui/calendar'
import { slashMenuItems } from '@/components/ui/rich-text-editor'
import { SETTINGS_PAGES, settingsPageTitle } from '@/lib/shared/settings-pages'
import { ADMIN_TYPE_LABELS } from '@/components/settings/notification-matrix-admin-labels'
import { NOTIFICATION_CATALOG } from '@/lib/shared/notifications/catalog'

afterEach(cleanup)

const team = { team: true, online: false }
const shellKeys = Object.keys(en).filter(
  (key) =>
    key.startsWith('admin.shell.') ||
    key.startsWith('ui.editor.') ||
    key.startsWith('admin.shell.errorNotice.')
)

describe('where the shell strings load', () => {
  it('has shell strings to check', () => {
    expect(shellKeys.length).toBeGreaterThan(100)
  })

  it('belong to no area, so the admin layout seeds them on every admin page', () => {
    const seeded = adminSeedMessages(de)
    for (const key of shellKeys) {
      expect(messageArea(key), key).toBeNull()
      expect(seeded[key], key).toBe((de as Record<string, string>)[key])
    }
  })

  it("seeds the editor's words on the portal too, which shares the editor", async () => {
    const portal = await loadPortalMessages('de')
    expect(portal['ui.editor.bold']).toBe('Fett')
    expect(portal['admin.shell.notifications.title']).toBeUndefined()
  })
})

describe('in German', () => {
  const wrap = (ui: React.ReactNode, locale = 'de', messages: Record<string, string> = de) => (
    <IntlProvider locale={locale} messages={messages}>
      {ui}
    </IntlProvider>
  )

  it('words a state badge', () => {
    render(wrap(<StateBadge state="connected" />))
    expect(screen.getByText('Verbunden')).toBeTruthy()
  })

  it('names the calendar month and weekdays in the page language', () => {
    render(wrap(<Calendar mode="single" defaultMonth={new Date(2026, 2, 1)} />))
    expect(screen.getByText('März 2026')).toBeTruthy()
    expect(screen.getByLabelText('Zum nächsten Monat')).toBeTruthy()
  })

  it("keeps the picker's own English wording on an English page", () => {
    render(wrap(<Calendar mode="single" defaultMonth={new Date(2026, 2, 1)} />, 'en', {}))
    expect(screen.getByText('March 2026')).toBeTruthy()
    expect(screen.getByText('Su')).toBeTruthy()
    expect(screen.getByLabelText(/next month/i)).toBeTruthy()
  })

  it('names the calendar month in Arabic', () => {
    render(wrap(<Calendar mode="single" defaultMonth={new Date(2026, 2, 1)} />, 'ar', ar))
    expect(screen.getByLabelText('الانتقال إلى الشهر التالي')).toBeTruthy()
  })

  it('words and searches the slash menu', () => {
    const intl = createIntl({ locale: 'de', messages: de })
    const titles = slashMenuItems({ headings: true }, intl).map((item) => item.title)
    expect(titles).toContain('Überschrift 1')
    // The German title and the English one both find the item.
    expect(slashMenuItems({ headings: true }, intl, 'überschrift').length).toBe(3)
    expect(slashMenuItems({ headings: true }, intl, 'heading').length).toBe(3)
  })

  it("words error notices raised outside React while it's mounted", async () => {
    const view = await mountWorded(wrap(<ErrorNoticeLanguage />))
    const offline = describeError(new TypeError('Failed to fetch'), 'x', team, errorNoticeWords())
    expect(offline.title).toBe('Du bist offline')
    expect(
      noticeText(
        describeError(
          new Error('Something went wrong on our side. Try again in a moment. (Ref ABCD-1234)'),
          'Speichern fehlgeschlagen',
          team,
          errorNoticeWords()
        ),
        errorNoticeWords()
      )
    ).toContain('Ref. ABCD-1234')
    const missing = Object.assign(new Error('Notification not found'), {
      code: 'NOTIFICATION_NOT_FOUND',
      statusCode: 404,
    })
    expect(describeError(missing, 'x', team, errorNoticeWords()).title).toBe(
      de['admin.shell.errorNotice.code.notificationNotFound']
    )
    view.unmount()
    expect(
      describeError(new TypeError('Failed to fetch'), 'x', team, errorNoticeWords()).title
    ).toBe("You're offline")
  })

  it("keeps the server's own sentence for a coded refusal on an English page", async () => {
    // EMAIL_TAKEN carries two server sentences; the catalogue holds one.
    const taken = Object.assign(new Error('That email is taken'), {
      code: 'EMAIL_TAKEN',
      statusCode: 409,
    })
    const english = render(wrap(<ErrorNoticeLanguage />, 'en', {}))
    expect(describeError(taken, 'x', team, errorNoticeWords()).title).toBe('That email is taken')
    english.unmount()
    const german = await mountWorded(wrap(<ErrorNoticeLanguage />))
    expect(describeError(taken, 'x', team, errorNoticeWords()).title).toBe(
      de['admin.shell.errorNotice.code.emailTaken']
    )
    german.unmount()
  })

  it("words the product area's refusals in German, merge refusals included", async () => {
    const refusals: [string, string, string][] = [
      [
        'ALREADY_MERGED',
        'This post was just merged elsewhere. Refresh and try again.',
        'alreadyMerged',
      ],
      [
        'INVALID_MERGE_TARGET',
        'A canonical post with merged children cannot itself be merged.',
        'invalidMergeTarget',
      ],
      [
        'ARCHIVE_SELECTION_UNAVAILABLE',
        'An archive selection is no longer available',
        'archiveSelectionUnavailable',
      ],
      ['INVALID_ROADMAP_FILTER', 'Roadmap base filter is invalid', 'invalidRoadmapFilter'],
      ['NOT_DELETED', 'Comment is not deleted', 'notDeleted'],
      [
        'RESTORE_EXPIRED',
        'Posts can only be restored within 30 days of deletion',
        'restoreExpired',
      ],
      [
        'STATUS_CHANGE_FORBIDDEN',
        'You do not have permission to change the status of this post',
        'statusChangeForbidden',
      ],
      ['CANNOT_PIN', 'Only root-level comments can be pinned', 'cannotPin'],
      ['DUPLICATE_NAME', 'A category named "Fixes" already exists', 'duplicateName'],
      ['DUPLICATE_SLUG', 'A roadmap with slug "next" already exists', 'duplicateSlug'],
    ]
    const german = await mountWorded(wrap(<ErrorNoticeLanguage />))
    for (const [code, sentence, word] of refusals) {
      const refusal = Object.assign(new Error(sentence), { code, statusCode: 400 })
      const title = describeError(refusal, 'x', team, errorNoticeWords()).title
      expect(title, code).toBe(
        (de as Record<string, string>)[`admin.shell.errorNotice.code.${word}`]
      )
      expect(title, code).not.toContain('—')
    }
    german.unmount()
  })

  it("words the people area's refusals in German", async () => {
    const refusals: [string, string, string][] = [
      [
        'INVITE_NOT_PENDING',
        'Invitation is no longer pending, refresh and try again',
        'inviteNotPending',
      ],
      ['INVITE_EXPIRED', 'Invite has expired', 'inviteExpired'],
      ['COMPANY_DOMAIN_EXISTS', 'A company with that domain already exists', 'companyDomainExists'],
      [
        'COMPANY_EXTERNAL_ID_EXISTS',
        'That external ID is already in use',
        'companyExternalIdExists',
      ],
      ['CANNOT_BLOCK_TEAM', 'Team members cannot be blocked.', 'cannotBlockTeam'],
      ['CANNOT_BLOCK_SERVICE', 'Service principals cannot be blocked.', 'cannotBlockService'],
      ['EMAIL_IN_USE', 'Email already in use', 'emailInUse'],
    ]
    const german = await mountWorded(wrap(<ErrorNoticeLanguage />))
    for (const [code, sentence, word] of refusals) {
      const refusal = Object.assign(new Error(sentence), { code, statusCode: 409 })
      const title = describeError(refusal, 'x', team, errorNoticeWords()).title
      expect(title, code).toBe(
        (de as Record<string, string>)[`admin.shell.errorNotice.code.${word}`]
      )
    }
    german.unmount()
  })

  it('keeps every notice word in the catalogue', () => {
    for (const message of [
      ...Object.values(ERROR_NOTICE_MESSAGES),
      ...Object.values(ERROR_CODE_MESSAGES),
    ]) {
      expect((en as Record<string, string>)[message.id], message.id).toBe(message.defaultMessage)
    }
  })

  it('puts the English back when a surface leaves', () => {
    const release = setErrorNoticeWords({
      ...Object.fromEntries(
        Object.entries(ERROR_NOTICE_MESSAGES).map(([word, m]) => [word, m.defaultMessage])
      ),
      offline: 'offline-x',
    } as never)
    expect(
      describeError(new TypeError('Failed to fetch'), 'x', team, errorNoticeWords()).title
    ).toBe('offline-x')
    release()
    expect(
      describeError(new TypeError('Failed to fetch'), 'x', team, errorNoticeWords()).title
    ).toBe("You're offline")
  })

  it('names settings pages, automation pages included, in the page language', () => {
    const intl = createIntl({ locale: 'de', messages: de })
    expect(settingsPageTitle(intl, '/admin/settings/general', 'General')).toBe('Allgemein')
    expect(settingsPageTitle(intl, '/admin/settings/notifications', 'Notifications')).toBe(
      'Benachrichtigungen'
    )
    expect(settingsPageTitle(intl, '/admin/settings/ai/training', 'Training')).toBe(
      (de as Record<string, string>)['automation.nav.training']
    )
    for (const { label, labelId } of Object.values(SETTINGS_PAGES)) {
      expect((en as Record<string, string>)[labelId], labelId).toBe(label)
    }
  })

  it('words every notification row the admin shows', () => {
    const intl = createIntl({ locale: 'de', messages: de })
    const assigned = ADMIN_TYPE_LABELS.post_owner_assigned!
    expect(intl.formatMessage(assigned.label)).toBe('Beitrag zugewiesen')
    for (const meta of NOTIFICATION_CATALOG.filter((row) => !row.surfaces.includes('portal'))) {
      expect(ADMIN_TYPE_LABELS[meta.type]?.label.defaultMessage, meta.type).toBe(meta.label)
    }
  })
})
