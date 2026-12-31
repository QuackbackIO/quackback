import { expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import * as contract from '../review-contract'
import { Route as create } from '@/routes/api/v1/imports/plans/index'
import { Route as read } from '@/routes/api/v1/imports/plans/$planId'
import { Route as diff } from '@/routes/api/v1/imports/plans/$planId.diff'
import { Route as runs } from '@/routes/api/v1/imports/runs/index'
import { Route as status } from '@/routes/api/v1/imports/runs/$runId'
import { Route as report } from '@/routes/api/v1/imports/runs/$runId.report'
import { Route as owned } from '@/routes/api/v1/workspace/owned'
import { Route as instructions } from '@/routes/api/v1/widget/instructions'

const planId = createId('import_run'),
  runId = createId('import_run')
const denied = [
  personalContext(['read:settings', 'write:article'], P.SETTINGS_MANAGE, P.HELP_CENTER_MANAGE),
  personalContext(['write:settings', 'write:article'], P.BOARD_MANAGE, P.HELP_CENTER_MANAGE),
]
for (const [route, method, path] of [
  [create, 'POST', 'imports/plans/'],
  [read, 'GET', 'imports/plans/' + planId],
  [diff, 'GET', 'imports/plans/' + planId + '/diff?record=1'],
  [runs, 'POST', 'imports/runs/'],
  [status, 'GET', 'imports/runs/' + runId],
  [report, 'GET', 'imports/runs/' + runId + '/report'],
] as const) {
  it(
    'checks both settings grants before processing ' +
      method +
      ' ' +
      path.replace(planId, ':planId').replace(runId, ':runId'),
    async () => {
      const parse = vi.spyOn(contract, 'readPlanBody')
      try {
        for (const key of denied) {
          const response = await requestAs(route, key, {
            method,
            path,
            params: { planId, runId },
            body: method === 'POST' ? {} : undefined,
          })
          expect(response.status).toBe(403)
        }
        expect(parse).not.toHaveBeenCalled()
      } finally {
        parse.mockRestore()
      }
    }
  )
}
it('requires article access to read a reviewed draft difference', async () => {
  const key = personalContext(['write:settings', 'write:article'], P.SETTINGS_MANAGE)
  const res = await requestAs(diff, key, {
    params: { planId },
    path: 'imports/plans/' + planId + '/diff?record=1',
  })
  expect(res.status).toBe(403)
})
it('does not substitute board management for settings access on personal history', async () => {
  const key = personalContext(['read:settings'], P.BOARD_MANAGE)
  expect((await requestAs(runs, key, { path: 'imports/runs/' })).status).toBe(403)
})
it('refuses workspace keys before looking up a personal profile', async () => {
  const key = personalContext(['write:settings', 'read:access'], P.SETTINGS_MANAGE)
  key.apiKey = { ...key.apiKey, kind: 'workspace' }
  key.scopePrincipalId = undefined
  expect((await requestAs(owned, key, { path: 'workspace/owned' })).status).toBe(403)
  expect(
    (
      await requestAs(instructions, key, {
        path: 'widget/instructions',
        method: 'POST',
        body: { email: 'teammate@example.org' },
      })
    ).status
  ).toBe(403)
})
