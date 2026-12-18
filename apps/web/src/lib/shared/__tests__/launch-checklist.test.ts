import { describe, expect, it } from 'vitest'
import { buildLaunchTasks, normalizeOutcome } from '../launch-checklist'
import type { LaunchStatus } from '../launch-checklist'

const base: LaunchStatus = {
  hasBoards: false,
  boardCount: 0,
  maxBoards: null,
  memberCount: 1,
  hasBranding: false,
  hasWidgetInstalled: false,
  hasWidgetEnabled: false,
  hasMessengerEnabled: false,
  hasHelpArticle: false,
  hasPublishedChangelog: false,
  hasStatusComponent: false,
  hasIntegration: false,
  hasFirstWin: false,
  useCase: 'product_feedback',
}

const allow = {
  settingsManage: true,
  boardManage: true,
  memberManage: true,
  brandingManage: true,
  integrationManage: true,
  helpCenterManage: true,
  assistantManage: true,
}

const noExtraModules = {
  supportInbox: false,
  helpCenter: false,
  statusPage: false,
  integrations: true,
  changelog: false,
} as const

describe('normalizeOutcome', () => {
  it('maps legacy industries while preserving V2 outcomes', () => {
    expect(normalizeOutcome('saas')).toBe('product_feedback')
    expect(normalizeOutcome('customer_support')).toBe('customer_support')
    expect(normalizeOutcome(null)).toBe('product_feedback')
  })
})

describe('buildLaunchTasks', () => {
  it('always includes create-board and completes it on any board', () => {
    expect(buildLaunchTasks(base).find((task) => task.id === 'create-board')?.isCompleted).toBe(
      false
    )
    expect(
      buildLaunchTasks({ ...base, hasBoards: true, hasPublicBoard: false }).find(
        (task) => task.id === 'create-board'
      )?.isCompleted
    ).toBe(true)
  })

  it('hides share until a public board exists', () => {
    expect(
      buildLaunchTasks({ ...base, features: noExtraModules }).some(
        (task) => task.id === 'distribute-feedback'
      )
    ).toBe(false)
    expect(
      buildLaunchTasks({
        ...base,
        hasBoards: true,
        hasPublicBoard: false,
        features: noExtraModules,
      }).some((task) => task.id === 'distribute-feedback')
    ).toBe(false)
    expect(
      buildLaunchTasks({
        ...base,
        hasBoards: true,
        hasPublicBoard: true,
        features: noExtraModules,
      }).some((task) => task.id === 'distribute-feedback')
    ).toBe(true)
  })

  it('adds changelog by default and completes only on a published entry', () => {
    const draft = buildLaunchTasks(base).find((task) => task.id === 'publish-changelog')
    expect(draft?.isCompleted).toBe(false)
    expect(draft?.href).toBe('/admin/changelog')
    expect(
      buildLaunchTasks({ ...base, hasPublishedChangelog: true }).find(
        (task) => task.id === 'publish-changelog'
      )?.isCompleted
    ).toBe(true)
    expect(
      buildLaunchTasks({ ...base, features: noExtraModules }).some(
        (task) => task.id === 'publish-changelog'
      )
    ).toBe(false)
  })

  it('composes essentials from enabled modules', () => {
    const ids = buildLaunchTasks({
      ...base,
      features: {
        supportInbox: true,
        helpCenter: true,
        statusPage: true,
        integrations: true,
        changelog: true,
      },
    })
      .filter((task) => task.classification === 'prerequisite')
      .map((task) => task.id)
    expect(ids).toEqual([
      'create-board',
      'publish-changelog',
      'try-messenger',
      'connect-messenger',
      'set-up-quinn',
      'help-article',
      'share-help-center',
      'add-status-service',
      'try-status-email',
    ])
  })

  it('keeps Connect Messenger pending until installation is externally observed', () => {
    const configured = buildLaunchTasks({
      ...base,
      features: { ...noExtraModules, supportInbox: true },
      hasWidgetEnabled: true,
      hasWidgetInstalled: false,
    })
    expect(configured.find((task) => task.id === 'connect-messenger')?.isCompleted).toBe(false)
    expect(
      configured.filter((task) => task.classification === 'prerequisite').map((t) => t.id)
    ).toEqual(['create-board', 'try-messenger', 'connect-messenger', 'set-up-quinn'])
  })

  it('completes Connect Messenger when the SDK is observed and the widget is on', () => {
    const task = buildLaunchTasks({
      ...base,
      hasWidgetInstalled: true,
      hasWidgetEnabled: true,
      features: { ...noExtraModules, supportInbox: true },
    }).find((row) => row.id === 'connect-messenger')
    expect(task?.isCompleted).toBe(true)
  })

  describe('Set up the AI agent', () => {
    const withSupport = { ...base, features: { ...noExtraModules, supportInbox: true } }
    const quinn = (status: LaunchStatus) =>
      buildLaunchTasks(status).find((task) => task.id === 'set-up-quinn')

    it('is offered only while the Support inbox is on', () => {
      expect(quinn(base)).toBeUndefined()
      expect(quinn(withSupport)).toBeDefined()
    })

    it('is left out when the plan lacks the assistant or no AI model is configured', () => {
      expect(
        quinn({ ...withSupport, features: { ...withSupport.features, assistant: false } })
      ).toBe(undefined)
      expect(
        quinn({ ...withSupport, features: { ...withSupport.features, assistant: true } })
      ).toBeDefined()
    })

    it('stays out while the Support inbox is off even when Quinn can answer', () => {
      expect(quinn({ ...base, features: { ...noExtraModules, assistant: true } })).toBeUndefined()
    })

    it('is done once the Agent, answering, has answered a test customer', () => {
      const answering = { ...withSupport, hasAgentAnswering: true }
      expect(quinn(answering)?.isCompleted).toBe(false)
      expect(quinn(answering)?.isReady).toBe(false)
      expect(
        quinn({ ...answering, tried: { agentAnswered: '2026-12-06T10:00:00.000Z' } })
      ).toMatchObject({ isCompleted: true, isReady: false })
      // A real customer arriving makes the rehearsal moot.
      expect(quinn({ ...answering, hasFirstWin: true })?.isCompleted).toBe(true)
      // Switched off, an answer from before does not finish it.
      expect(
        quinn({
          ...withSupport,
          hasAgentAnswering: false,
          tried: { agentAnswered: '2026-12-06T10:00:00.000Z' },
        })?.isCompleted
      ).toBe(false)
    })

    it('asks to see the Agent answer while it is on, and to set it up while it is off', () => {
      const answering = quinn({ ...withSupport, hasAgentAnswering: true })
      expect(answering).toMatchObject({ variant: 'answer', title: 'See the AI agent answer' })
      const off = quinn({ ...withSupport, hasAgentAnswering: false })
      expect(off?.variant).toBeUndefined()
      expect(off?.title).toBe('Set up the AI agent')
    })

    it('lets anyone who may reply see the Agent answer, and only an assistant manager set it up', () => {
      const replier = {
        ...withSupport,
        permissions: { ...allow, assistantManage: false, trySupport: true },
      }
      expect(quinn({ ...replier, hasAgentAnswering: true })?.availability).toBe('available')
      expect(quinn({ ...replier, hasAgentAnswering: false })?.availability).toBe('blocked')
    })

    it('opens the Agent settings for an assistant manager', () => {
      const task = quinn({ ...withSupport, hasAgentAnswering: false })
      expect(task?.href).toBe('/admin/settings/ai/setup')
      expect(task?.actionLabel).toBe('Set up the AI agent')
      expect(task?.availability).toBe('available')
    })

    it('is blocked without a link for someone who cannot manage the assistant', () => {
      const task = quinn({
        ...withSupport,
        hasAgentAnswering: false,
        permissions: {
          settingsManage: true,
          boardManage: true,
          memberManage: true,
          brandingManage: true,
          integrationManage: true,
          helpCenterManage: true,
          assistantManage: false,
        },
      })
      expect(task?.availability).toBe('blocked')
      expect(task?.href).toBeUndefined()
    })
  })

  it('blocks the board step at the plan limit', () => {
    const status = { ...base, boardCount: 1, maxBoards: 1, features: noExtraModules }
    const board = buildLaunchTasks(status).find((task) => task.id === 'create-board')
    expect(board?.availability).toBe('blocked')
    expect(board?.blocked?.kind).toBe('plan-limit')
  })

  it('hides Help Center and Support rows when those modules are off', () => {
    const tasks = buildLaunchTasks({
      ...base,
      useCase: 'help_center',
      hasHelpArticle: true,
      features: noExtraModules,
    })
    expect(tasks.some((task) => task.id === 'help-article')).toBe(false)
    expect(tasks.some((task) => task.id === 'connect-messenger')).toBe(false)
  })

  it('removes action links when the caller lacks the responsible permission', () => {
    const tasks = buildLaunchTasks({
      ...base,
      features: noExtraModules,
      permissions: {
        settingsManage: false,
        boardManage: false,
        memberManage: false,
        brandingManage: false,
        integrationManage: false,
        helpCenterManage: false,
        assistantManage: false,
      },
    })
    expect(tasks.filter((task) => task.href)).toHaveLength(0)
    expect(tasks.find((task) => task.id === 'create-board')?.availability).toBe('blocked')
  })

  it('reads legacy deferred rows as skipped', () => {
    const tasks = buildLaunchTasks({
      ...base,
      features: noExtraModules,
      taskResolutions: {
        product_feedback: {
          'create-board': {
            resolution: 'deferred',
            resolvedAt: '2026-07-13T10:00:00.000Z',
          },
        },
      },
    })
    expect(tasks.find((task) => task.id === 'create-board')!.isSkipped).toBe(true)
  })

  it('links Connect Messenger to its install page, opens Invite in place, and completes Invite on the first invite sent', () => {
    const support: LaunchStatus = {
      ...base,
      features: { ...noExtraModules, supportInbox: true },
      permissions: {
        settingsManage: true,
        boardManage: true,
        memberManage: true,
        brandingManage: true,
        integrationManage: true,
        helpCenterManage: true,
        assistantManage: true,
      },
    }
    const find = (status: LaunchStatus, id: string) =>
      buildLaunchTasks(status, 'customer_support').find((task) => task.id === id)
    expect(find(support, 'connect-messenger')?.sheet).toBeUndefined()
    expect(find(support, 'connect-messenger')?.href).toBe('/admin/settings/widget/install')
    expect(find(support, 'invite-team')?.sheet).toBe('invite-team')
    expect(find(support, 'invite-team')?.isCompleted).toBe(false)
    expect(find({ ...support, hasTeamInvite: true }, 'invite-team')?.isCompleted).toBe(true)
    const noPermission: LaunchStatus = {
      ...support,
      permissions: { ...support.permissions!, memberManage: false },
    }
    expect(find(noPermission, 'invite-team')?.sheet).toBeUndefined()
  })

  it('keeps invite as polish, except for private team feedback, where it is the first step', () => {
    expect(
      buildLaunchTasks(base, 'product_feedback').find((task) => task.id === 'invite-team')
        ?.classification
    ).toBe('polish')
    expect(
      buildLaunchTasks(base, 'internal').find((task) => task.id === 'invite-team')?.classification
    ).toBe('prerequisite')
  })

  it.each([
    { publicBoardLinkCopiedAt: '2026-08-14T10:00:00.000Z' },
    { hasWidgetInstalled: true, hasWidgetEnabled: true },
    { hasFirstWin: true },
  ])('accepts any real distribution signal: %o', (signal) => {
    const task = buildLaunchTasks({
      ...base,
      hasPublicBoard: true,
      features: noExtraModules,
      ...signal,
    }).find((candidate) => candidate.id === 'distribute-feedback')
    expect(task?.isCompleted).toBe(true)
  })
})

describe('Try it: each module tried as the test customer', () => {
  const at = '2026-12-06T10:00:00.000Z'
  const find = (status: LaunchStatus, id: string) =>
    buildLaunchTasks(status, status.goals?.[0] ?? 'product_feedback').find((task) => task.id === id)
  const feedback: LaunchStatus = { ...base, hasBoards: true, features: noExtraModules }
  const support: LaunchStatus = {
    ...base,
    goals: ['customer_support'],
    features: { ...noExtraModules, supportInbox: true },
  }

  it('offers a test idea once there is a board for it, never on a team-only plan', () => {
    expect(find({ ...feedback, hasBoards: false }, 'try-feedback')).toBeUndefined()
    expect(find(feedback, 'try-feedback')).toMatchObject({
      title: 'Try it as a customer',
      isCompleted: false,
      availability: 'available',
    })
    expect(
      buildLaunchTasks({ ...feedback, feedbackPrivate: true }, 'internal').some(
        (task) => task.id === 'try-feedback'
      )
    ).toBe(false)
  })

  it('asks for a status once the idea is posted, and is done once it has one', () => {
    const posted = find({ ...feedback, tried: { feedbackPosted: at } }, 'try-feedback')
    expect(posted).toMatchObject({ variant: 'posted', title: 'Give your test idea a status' })
    expect(posted?.isCompleted).toBe(false)
    const done = find(
      { ...feedback, tried: { feedbackPosted: at, feedbackStatused: at } },
      'try-feedback'
    )
    // Done, it reads as what was done, not as the follow-up it asked for.
    expect(done).toMatchObject({ isCompleted: true, title: 'Try it as a customer' })
    expect(done?.variant).toBeUndefined()
  })

  it('is done for a module that already has a real customer', () => {
    expect(find({ ...feedback, hasFirstWin: true }, 'try-feedback')?.isCompleted).toBe(true)
    expect(find({ ...support, hasFirstWin: true }, 'try-messenger')?.isCompleted).toBe(true)
  })

  it('asks for a reply once the test message is sent, and is done on the reply', () => {
    expect(find(support, 'try-messenger')).toMatchObject({
      title: 'Try it as a customer',
      href: '/admin/inbox',
      search: { view: 'test' },
    })
    expect(find({ ...support, tried: { supportStarted: at } }, 'try-messenger')).toMatchObject({
      variant: 'sent',
      title: 'Reply to your test message',
      isCompleted: false,
    })
    expect(
      find({ ...support, tried: { supportStarted: at, supportReplied: at } }, 'try-messenger')
        ?.isCompleted
    ).toBe(true)
  })

  it('leaves a try-out to someone who may finish it', () => {
    const noStatus = { ...allow, tryFeedback: false, trySupport: false }
    expect(find({ ...feedback, permissions: noStatus }, 'try-feedback')?.availability).toBe(
      'blocked'
    )
    expect(find({ ...support, permissions: noStatus }, 'try-messenger')?.availability).toBe(
      'blocked'
    )
  })

  it('shares the help center by copying its link, or once a reader found it helpful', () => {
    const helpCenter: LaunchStatus = {
      ...base,
      goals: ['help_center'],
      features: { ...noExtraModules, helpCenter: true },
    }
    expect(find(helpCenter, 'share-help-center')?.isCompleted).toBe(false)
    expect(
      find({ ...helpCenter, helpCenterLinkCopiedAt: at }, 'share-help-center')?.isCompleted
    ).toBe(true)
    expect(find({ ...helpCenter, hasFirstWin: true }, 'share-help-center')?.isCompleted).toBe(true)
  })

  it('sends the status test email once there is a service to show, sending to the setup first', () => {
    const statusPage: LaunchStatus = {
      ...base,
      goals: ['status_page'],
      features: { ...noExtraModules, statusPage: true },
    }
    expect(find(statusPage, 'try-status-email')).toMatchObject({
      variant: 'noService',
      href: '/admin/status',
      search: { view: 'components' },
    })
    const withService = find({ ...statusPage, hasStatusComponent: true }, 'try-status-email')
    expect(withService?.variant).toBeUndefined()
    expect(withService?.href).toBeUndefined()
    expect(
      find(
        { ...statusPage, hasStatusComponent: true, tried: { statusEmailSent: at } },
        'try-status-email'
      )?.isCompleted
    ).toBe(true)
  })
})
