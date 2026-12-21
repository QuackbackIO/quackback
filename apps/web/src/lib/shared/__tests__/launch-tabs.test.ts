import { describe, expect, it } from 'vitest'
import type { LaunchStatus } from '../launch-checklist'
import {
  launchEmailFocus,
  launchModules,
  launchPlanLeadsHome,
  launchPlanShown,
  launchTabs,
  moduleWonAt,
  pendingWinCards,
} from '../launch-tabs'

const base: LaunchStatus = {
  hasBoards: true,
  hasPublicBoard: true,
  publicBoardId: 'board_1',
  memberCount: 1,
  hasBranding: false,
  hasAgentAnswering: true,
  hasStatusComponent: true,
  goals: ['product_feedback', 'customer_support'],
  features: {
    supportInbox: true,
    helpCenter: true,
    statusPage: false,
    integrations: false,
    assistant: true,
    changelog: true,
  },
}

const tabIds = (status: LaunchStatus) => launchTabs(status).tabs.map((tab) => tab.id)
const stepIds = (status: LaunchStatus, tab: string) =>
  launchTabs(status)
    .tabs.find((t) => t.id === tab)!
    .steps.map((step) => step.id)
const tab = (status: LaunchStatus, id: string) => launchTabs(status).tabs.find((t) => t.id === id)!

describe('which tabs there are', () => {
  it('puts Workspace first, then the goals, then other modules that are on, in product order', () => {
    expect(tabIds(base)).toEqual(['workspace', 'feedback', 'support', 'helpCenter'])
    expect(tabIds({ ...base, goals: ['help_center'] })).toEqual([
      'workspace',
      'helpCenter',
      'feedback',
      'support',
    ])
  })

  it('builds tabs from the modules that are on when no goals are stored', () => {
    expect(tabIds({ ...base, goals: undefined })).toEqual([
      'workspace',
      'feedback',
      'support',
      'helpCenter',
    ])
  })

  it('has no tab for a module that is off, even one the owner picked', () => {
    const status = { ...base, features: { ...base.features!, supportInbox: false } }
    expect(tabIds(status)).toEqual(['workspace', 'feedback', 'helpCenter'])
  })

  it('drops the Feedback tab when feedback is turned off', () => {
    const status = { ...base, features: { ...base.features!, feedback: false } }
    expect(launchModules(status)).toEqual(['support', 'helpCenter'])
  })

  it('never gives Changelog a tab', () => {
    expect(tabIds(base)).not.toContain('changelog')
  })
})

describe('the steps in each tab', () => {
  it('keeps brand and invite in Workspace, apart from the module tabs', () => {
    expect(stepIds(base, 'workspace')).toEqual(['customize-branding', 'invite-team'])
  })

  it('ends every module tab with its own first customer', () => {
    const status = { ...base, features: { ...base.features!, statusPage: true } }
    // Each module is tried as the test customer before it is shared.
    expect(stepIds(status, 'feedback')).toEqual([
      'try-feedback',
      'distribute-feedback',
      'first-win',
    ])
    expect(stepIds(status, 'support')).toEqual([
      'try-messenger',
      'set-up-quinn',
      'connect-messenger',
      'first-win',
    ])
    expect(stepIds(status, 'helpCenter')).toEqual([
      'help-article',
      'share-help-center',
      'first-win',
    ])
    expect(stepIds(status, 'status')).toEqual([
      'add-status-service',
      'try-status-email',
      'share-status-page',
      'first-win',
    ])
    expect(tab(status, 'support').steps.at(-1)!.variant).toBe('support')
    expect(tab(status, 'helpCenter').steps.at(-1)!.variant).toBe('helpCenter')
  })

  it('moves the invite into Feedback for a team-only board, whose win needs a teammate', () => {
    const status: LaunchStatus = { ...base, hasPublicBoard: false, feedbackPrivate: true }
    expect(stepIds(status, 'workspace')).toEqual(['customize-branding'])
    expect(stepIds(status, 'feedback')).toEqual(['invite-team', 'first-win'])
    expect(tab(status, 'feedback').live?.id).toBe('onboarding.path.live.private')
    expect(tab(status, 'feedback').steps.at(-1)!.variant).toBe('private')
  })

  it('makes an unbuilt board a step to do rather than something live', () => {
    const status: LaunchStatus = { ...base, hasBoards: false, hasPublicBoard: false }
    expect(tab(status, 'feedback').live).toBeNull()
    expect(stepIds(status, 'feedback')).toEqual(['create-board', 'first-win'])
  })
})

describe('counts, next steps and the tab that opens', () => {
  it('counts the live row and settled steps, a skip included', () => {
    const status: LaunchStatus = {
      ...base,
      taskResolutions: {
        product_feedback: {
          'invite-team': { resolution: 'dismissed', resolvedAt: '2026-12-01T10:00:00.000Z' },
        },
      },
    }
    const workspace = tab(status, 'workspace')
    expect([workspace.done, workspace.total]).toEqual([2, 3])
    expect(workspace.next?.id).toBe('customize-branding')
  })

  it('reads every skip from the primary goal, whichever tab the step is in', () => {
    const status: LaunchStatus = {
      ...base,
      taskResolutions: {
        product_feedback: {
          'help-article': { resolution: 'dismissed', resolvedAt: '2026-12-01T10:00:00.000Z' },
        },
      },
    }
    expect(tab(status, 'helpCenter').steps[0].isSkipped).toBe(true)
  })

  it('opens on the first tab with a step the owner can do now', () => {
    expect(launchTabs(base).openTab).toBe('workspace')
    const branded: LaunchStatus = {
      ...base,
      hasBranding: true,
      hasTeamInvite: true,
      publicBoardLinkCopiedAt: '2026-12-01T10:00:00.000Z',
    }
    // Feedback is still to be tried as a customer.
    expect(launchTabs(branded).openTab).toBe('feedback')
    expect(
      launchTabs({ ...branded, tried: { feedbackStatused: '2026-12-01T11:00:00.000Z' } }).openTab
    ).toBe('support')
  })

  it('leads a tab with only the wait for a customer to that wait, and is not actionable', () => {
    const status: LaunchStatus = {
      ...base,
      publicBoardLinkCopiedAt: '2026-12-01T10:00:00.000Z',
      tried: { feedbackStatused: '2026-12-01T11:00:00.000Z' },
    }
    const feedback = tab(status, 'feedback')
    expect(feedback.next?.id).toBe('first-win')
    expect(feedback.actionable).toBe(false)
  })

  it('treats steps setup did as done, never as the next step', () => {
    const status = { ...base, features: { ...base.features!, statusPage: true } }
    expect(tab(status, 'status').steps.find((s) => s.id === 'add-status-service')!.isReady).toBe(
      true
    )
    expect(tab(status, 'status').next?.id).toBe('try-status-email')
  })

  it('counts the AI agent done only once it has answered a test customer', () => {
    const quinn = (status: LaunchStatus) =>
      tab(status, 'support').steps.find((s) => s.id === 'set-up-quinn')!
    expect(quinn(base)).toMatchObject({ isReady: false, isCompleted: false })
    expect(
      quinn({ ...base, tried: { agentAnswered: '2026-12-01T10:00:00.000Z' } }).isCompleted
    ).toBe(true)
  })

  it('sums every tab for the dock', () => {
    const tabs = launchTabs(base)
    expect(tabs.total).toBe(tabs.tabs.reduce((sum, t) => sum + t.total, 0))
    expect(tabs.done).toBeLessThan(tabs.total)
  })
})

describe('a first win per module', () => {
  it('marks only the module that got its customer as won', () => {
    const status: LaunchStatus = { ...base, firstWins: { support: '2026-12-02T09:00:00.000Z' } }
    expect(tab(status, 'support').won).toBe(true)
    expect(tab(status, 'support').next).toBeNull()
    expect(tab(status, 'feedback').won).toBe(false)
    expect(launchTabs(status).allWon).toBe(false)
  })

  it('completes a module share step once that module has its customer', () => {
    const status: LaunchStatus = { ...base, firstWins: { feedback: '2026-12-02T09:00:00.000Z' } }
    const step = (id: string) => tab(status, 'feedback').steps.find((s) => s.id === id)!
    expect(step('distribute-feedback').isCompleted).toBe(true)
    // Trying it as a customer is moot once a real one arrived.
    expect(step('try-feedback').isCompleted).toBe(true)
  })

  it('is all won once every module tab is', () => {
    const at = '2026-12-02T09:00:00.000Z'
    const status: LaunchStatus = {
      ...base,
      firstWins: { feedback: at, support: at, helpCenter: at },
    }
    expect(launchTabs(status).allWon).toBe(true)
  })

  it('credits a single recorded win to the primary goal module only', () => {
    const status: LaunchStatus = {
      ...base,
      hasFirstWin: true,
      firstWinAt: '2026-12-02T09:00:00.000Z',
    }
    expect(moduleWonAt(status, 'feedback')).toBe('2026-12-02T09:00:00.000Z')
    expect(moduleWonAt(status, 'support')).toBeNull()
    expect(tab(status, 'feedback').won).toBe(true)
    expect(tab(status, 'support').won).toBe(false)
  })
})

describe('when the plan ends', () => {
  const at = '2026-12-02T09:00:00.000Z'
  const window = { startsAt: '2026-12-01T09:00:00.000Z', endsAt: '2026-12-15T09:00:00.000Z' }
  const open: LaunchStatus = { ...base, inLaunchWindow: true, launchWindow: window }
  const allWon: LaunchStatus = {
    ...open,
    firstWins: { feedback: at, support: at, helpCenter: at },
  }

  it('shows in the launch window while any module waits on its first customer', () => {
    expect(launchPlanShown(open, {})).toBe(true)
    expect(launchPlanShown({ ...open, firstWins: { feedback: at } }, {})).toBe(true)
  })

  it('keeps showing once every module is won, until each win card is dismissed', () => {
    expect(launchPlanShown(allWon, {})).toBe(true)
    expect(launchPlanShown(allWon, { feedbackWinShownAt: at, supportWinShownAt: at })).toBe(true)
    expect(
      launchPlanShown(allWon, {
        feedbackWinShownAt: at,
        supportWinShownAt: at,
        helpCenterWinShownAt: at,
      })
    ).toBe(false)
  })

  it('never ends on skips: a first customer cannot be skipped', () => {
    const skipped = { resolution: 'dismissed' as const, resolvedAt: at }
    const everythingSkipped: LaunchStatus = {
      ...open,
      taskResolutions: {
        product_feedback: {
          'customize-branding': skipped,
          'invite-team': skipped,
          'distribute-feedback': skipped,
          'connect-messenger': skipped,
          'help-article': skipped,
        },
      },
    }
    expect(launchPlanShown(everythingSkipped, {})).toBe(true)
  })

  it('ends when a module is turned off and the rest are won and dismissed', () => {
    const won: LaunchStatus = {
      ...open,
      features: { ...open.features!, helpCenter: false },
      firstWins: { feedback: at, support: at },
    }
    expect(launchPlanShown(won, { feedbackWinShownAt: at, supportWinShownAt: at })).toBe(false)
  })

  it('never shows outside the launch window', () => {
    expect(launchPlanShown({ ...open, inLaunchWindow: false }, {})).toBe(false)
    expect(launchPlanShown(undefined, {})).toBe(false)
  })

  it('counts the one-win card of the first plan as the primary module dismissed', () => {
    const won: LaunchStatus = { ...open, goals: ['product_feedback'], firstWins: { feedback: at } }
    expect(pendingWinCards(won, { firstWinShownAt: at })).toEqual([])
    expect(pendingWinCards(won, {})).toEqual(['feedback'])
  })

  it('leads Home before the markers load only while a module waits', () => {
    expect(launchPlanLeadsHome(open, undefined)).toBe(true)
    expect(launchPlanLeadsHome(allWon, undefined)).toBe(false)
    expect(launchPlanLeadsHome(allWon, {})).toBe(true)
  })
})

describe('win cards', () => {
  const window = { startsAt: '2026-12-01T09:00:00.000Z', endsAt: '2026-12-15T09:00:00.000Z' }
  const status: LaunchStatus = { ...base, inLaunchWindow: true, launchWindow: window }

  it('shows the newest undismissed win first', () => {
    const won: LaunchStatus = {
      ...status,
      firstWins: { feedback: '2026-12-02T09:00:00.000Z', support: '2026-12-05T09:00:00.000Z' },
    }
    expect(pendingWinCards(won, {})).toEqual(['support', 'feedback'])
    expect(pendingWinCards(won, { supportWinShownAt: '2026-12-05T10:00:00.000Z' })).toEqual([
      'feedback',
    ])
  })

  it('still celebrates a module won after the plan ended, up to day 30', () => {
    const late: LaunchStatus = {
      ...status,
      inLaunchWindow: false,
      firstWins: { support: '2026-12-25T09:00:00.000Z' },
    }
    expect(pendingWinCards(late, {})).toEqual(['support'])
    const tooLate: LaunchStatus = { ...late, firstWins: { support: '2027-01-05T09:00:00.000Z' } }
    expect(pendingWinCards(tooLate, {})).toEqual([])
  })

  it('never celebrates a win from before setup finished', () => {
    const early: LaunchStatus = { ...status, firstWins: { feedback: '2026-11-20T09:00:00.000Z' } }
    expect(pendingWinCards(early, {})).toEqual([])
  })
})

describe('what the setup emails name', () => {
  it('picks the module nearest its first customer and its next step', () => {
    // Feedback still has its share step; help center has its article to publish.
    const status: LaunchStatus = { ...base, publicBoardLinkCopiedAt: '2026-12-01T10:00:00.000Z' }
    const focus = launchEmailFocus(status)!
    expect(focus.module).toBe('feedback')
    expect(focus.goal).toBe('product_feedback')
    // Feedback only waits now, so the email names the step that shares its board.
    expect(focus.step.id).toBe('distribute-feedback')
  })

  it('names a step the owner can still do, the earlier tab winning a tie', () => {
    // Help center and feedback each have one step left; help center is the first goal.
    const status: LaunchStatus = {
      ...base,
      helpCenterLinkCopiedAt: '2026-12-01T10:00:00.000Z',
      goals: ['help_center'],
      features: { ...base.features!, supportInbox: false },
    }
    const focus = launchEmailFocus(status)!
    expect(focus.module).toBe('helpCenter')
    expect(focus.step.id).toBe('help-article')
    expect(focus.goal).toBe('help_center')
  })

  it('never names trying a module, which happens in the app, only the steps to a real customer', () => {
    // Feedback's next step in the app is to try it; the email names sharing the board.
    const focus = launchEmailFocus({
      ...base,
      features: { ...base.features!, supportInbox: false, helpCenter: false },
    })!
    expect(tab(base, 'feedback').next?.id).toBe('try-feedback')
    expect(focus.module).toBe('feedback')
    expect(focus.step.id).toBe('distribute-feedback')
    // Support's next steps are both try-outs; the email names putting Messenger on the site.
    const support = launchEmailFocus({
      ...base,
      goals: ['customer_support'],
      features: { ...base.features!, helpCenter: false },
      firstWins: { feedback: '2026-12-02T09:00:00.000Z' },
    })!
    expect(support.module).toBe('support')
    expect(support.step.id).toBe('connect-messenger')
  })

  it('moves to the next module once one has its first customer', () => {
    const status: LaunchStatus = {
      ...base,
      firstWins: { feedback: '2026-12-02T09:00:00.000Z' },
    }
    expect(launchEmailFocus(status)!.module).not.toBe('feedback')
  })

  it('is null once every module has its first customer', () => {
    const at = '2026-12-02T09:00:00.000Z'
    expect(
      launchEmailFocus({ ...base, firstWins: { feedback: at, support: at, helpCenter: at } })
    ).toBeNull()
  })

  it('names the invite for a team-only board, whose customer is a teammate', () => {
    const status: LaunchStatus = {
      ...base,
      hasPublicBoard: false,
      feedbackPrivate: true,
      features: { ...base.features!, supportInbox: false, helpCenter: false },
    }
    const focus = launchEmailFocus(status)!
    expect(focus.goal).toBe('internal')
    expect(focus.step.id).toBe('invite-team')
  })
})
