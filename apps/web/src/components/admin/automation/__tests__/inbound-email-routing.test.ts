import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import { WORKFLOW_TEMPLATES } from '../workflow-templates'
import {
  collectStepIssues,
  graphToTree,
  needsRecipients,
  recipientIssue,
  referencesRecipient,
  NEEDS_SETUP_TEAM,
} from '../workflow-graph'
import { appendPath } from '../workflow-builder/paths'
import { initialSample, matchSampleRecipient, sampleContext } from '../workflow-builder/sample'

const intl = createIntl({ locale: 'en' })
const docs = 'docs@folio.example'
const studio = 'studio@folio.example'
const inbox = 'mail@inbox.folio.example'
const addresses = [docs, studio, inbox].map((address) => ({
  address,
  platform: address === inbox,
  permitted: address !== studio,
  byAddress: true,
  replyFrom: address === studio ? inbox : address,
}))
const template = WORKFLOW_TEMPLATES.find((t) => t.id === 'route-by-inbound-address')!.payload

function routingTree() {
  const parsed = graphToTree(template.graph)
  if (!parsed.ok) throw new Error('Invalid template')
  const tree = parsed.value
  const split = tree.steps[0]
  if (split.kind !== 'branch') throw new Error('Missing split')
  split.paths[0].condition = { field: 'conversation.inbound_address', op: 'eq', value: docs }
  return { tree, split }
}

describe('route by inbound address', () => {
  it('starts with an email-only draft and preserves the split shape on Add path', () => {
    expect(template).toMatchObject({
      class: 'background',
      triggerType: 'conversation.created',
      triggerSettings: { channels: ['email'] },
    })
    const { tree, split } = routingTree()
    expect(needsRecipients(tree.steps)).toBe(true)
    expect(collectStepIssues(tree, 'background').size).toBeGreaterThan(0)
    const { next, key } = appendPath(split, intl, false, tree)
    expect(next.paths).toMatchObject([
      { condition: { value: docs } },
      {
        key,
        condition: { field: 'conversation.inbound_address', op: 'eq', value: '' },
        steps: [{ kind: 'action', action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM } }],
      },
      { otherwise: true },
    ])
    expect(new Set(next.paths.flatMap((p) => p.steps.map((s) => s.id))).size).toBe(3)
  })
  it('identifies disconnected and shadowed paths without rejecting narrower conditions', () => {
    const { split } = routingTree()
    const { next } = appendPath(split, intl, false)
    const path = next.paths[1]
    const match = split.paths[0].condition
    path.condition = match
    expect(recipientIssue(path, 1, next.paths, new Set([docs]))?.defaultMessage).toMatch(
      /earlier path/i
    )
    path.condition = { all: [match, { field: 'conversation.status', op: 'eq', value: 'open' }] }
    expect(referencesRecipient(path.condition)).toBe(true)
    expect(recipientIssue(path, 1, next.paths, new Set([docs]))).toBeUndefined()
    expect(recipientIssue(path, 1, next.paths, new Set([studio]))).toBeDefined()
  })
  it('seeds a real recipient for each path, including the forwarding destination', () => {
    const { tree, split } = routingTree()
    const samples = split.paths.map(({ key }) =>
      initialSample(
        tree,
        { channels: ['email'] },
        { id: split.id, key },
        'conversation.created',
        addresses
      )
    )
    expect(samples.map((sample) => sample['conversation.inbound_address'])).toEqual([docs, inbox])
    expect(
      sampleContext('conversation.created', { ...samples[0], 'conversation.channel': 'messenger' })
        .conversation.inboundAddress
    ).toBeNull()
  })
  it.each([
    [studio, docs, studio, inbox],
    [docs + ', ' + studio, '', docs, docs],
    ['hello@outside.example', '"Studio, team" <STUDIO@folio.example>, ' + docs, studio, inbox],
    [inbox, 'Studio team <' + studio + '>, ' + docs, studio, inbox],
    [inbox, '', inbox, inbox],
    ['someone@outside.example', inbox, inbox, inbox],
  ])('matches To %s and Cc %s in delivery order', (to, cc, address, replyFrom) => {
    expect(matchSampleRecipient(to, cc, addresses)).toMatchObject({ address, replyFrom })
  })
  it.each([
    ['hi@boop', ''],
    ['unknown@outside.example', 'another@outside.example'],
    ['', 'unknown@outside.example'],
    ['first@outside.example, second@outside.example', ''],
  ])('does not assume forwarding from To %s and Cc %s', (to, cc) => {
    expect(matchSampleRecipient(to, cc, addresses)).toBeNull()
    expect(matchSampleRecipient(to, cc, addresses.slice(0, 2))).toBeNull()
  })

  it('distinguishes explicit recipients from incomplete examples', () => {
    expect(matchSampleRecipient(inbox, '', addresses)).toMatchObject({
      address: inbox,
      header: 'to',
    })
    expect(matchSampleRecipient('hi@boop', studio, addresses)).toMatchObject({
      address: studio,
      header: 'cc',
    })
    expect(matchSampleRecipient('', '', addresses)).toBeUndefined()
    expect(matchSampleRecipient('missing address', '', addresses)).toBeUndefined()
  })
})
