import { object, type RecordData } from '../result'
import { postStatusChange, subscriberImport, type Endpoint } from './catalog'

export const macroWarning =
  'Repeating a bulk macro can send replies again. There is no receipt for each reply.'

export function changelogNotice(notify: boolean) {
  return notify
    ? 'On first publication, eligible subscribers may receive email and in-app notifications. Webhooks for changelog.published may run.'
    : 'Subscriber email and in-app notifications are off for this release. Webhooks for changelog.published will not run.'
}

// Offline warnings use a placeholder. After selection the CLI can use the verified profile.
// Keep addresses, customer content, IDs, credentials and free-form fields out.
export function requestWarnings(
  ep: Endpoint,
  fields: string[],
  body: RecordData | Uint8Array | undefined,
  { flag: profileFlag, note = '' }: { flag: string; note?: string }
): string[] {
  const lines: string[] = []
  if (ep.effect === 'read') return lines
  if (body && !(body instanceof Uint8Array)) {
    if (postStatusChange(ep) && body.statusId) {
      lines.push(
        body.notifySubscribers
          ? 'Followers can receive an email and a notification for each post.'
          : 'Followers will not receive a status notification. Webhooks and integrations still receive the change.'
      )
      if (body.comment) lines.push('The comment will be posted on each selected post.')
    }
    if (
      ep.template.endsWith('/updates') &&
      body.status === 'resolved' &&
      ep.template.startsWith('/status/incidents/')
    )
      lines.push(
        'Resolution can send planned replies to linked conversations even with subscriber emails off.'
      )
    if (ep.template.startsWith('/integrations') && typeof body.provider === 'string') {
      if (body.sendTest === true) lines.push('This sends a test message to the provider now.')
      if (body.revision) lines.push('This replaces the connection you reviewed.')
    }
    if (
      ep.command === 'integrations set-channel' &&
      Array.isArray(body.boardIds) &&
      body.boardIds.length === 0
    )
      lines.push('An empty list applies to every board.')
    if (ep.command === 'email test' || ep.command === 'email test-address')
      lines.push('This sends an email to your own account now.')
    if (ep.command === 'email set-spam-filter') {
      if (Array.isArray(body.trustedSenders))
        lines.push(
          'Replace the entire trust list with ' +
            body.trustedSenders.length +
            ' entries. Mail from these senders bypasses spam classification.'
        )
      if (typeof body.aiClassifier === 'boolean')
        lines.push(
          body.aiClassifier ? 'Enable AI spam classification.' : 'Disable AI spam classification.'
        )
    }
    if (
      (ep.command === 'tickets bulk' || ep.command === 'conversations bulk') &&
      object(body.action)
    ) {
      if (body.action.type === 'delete_forever')
        lines.push('This permanently deletes spam conversations and cannot be undone.')
      if (body.action.type === 'macro')
        lines.push(
          'This immediately sends a reply to each customer and runs the macro actions. ' +
            macroWarning
        )
    }
    if (ep.command === 'messages edit')
      lines.push(
        'Plain text will replace the message body. The change may also update the linked external thread.'
      )
    if (ep.command === 'conversations add-participant')
      lines.push(
        'The added customer will receive every subsequent public reply by email. Check the recipient carefully.'
      )
    if (ep.command === 'email set-trust' && body.inboundTrust === 'lenient')
      lines.push('Lenient forwarding allows messages without strict sender authentication.')
    if (ep.command === 'websites add') {
      lines.push('This stores pages as recurring knowledge.')
      if (body.availability === undefined)
        lines.push('Without --availability, every assistant you manage can use them.')
    }
    if (body.toolRules !== undefined)
      lines.push(
        'Replaces all built-in tool rules. An allow rule can run a write without a separate approval.'
      )
    if (subscriberImport(ep) && Array.isArray(body.emails))
      lines.push(
        'Subscribe up to ' +
          body.emails.length +
          ' existing accounts. Prior opt-outs are preserved.'
      )
    if (ep.command === 'users set-changelog' && body.subscribed === true)
      lines.push('This can restore an opt-out. Continue only at the person’s request.')

    if (ep.key === 'PATCH /help-center/articles/{articleId}' && body.publishedAt !== undefined)
      lines.push(
        body.publishedAt === null
          ? 'This will unpublish the article.'
          : 'This will publish the article immediately. The server ignores any supplied date.'
      )
    if (
      (ep.key === 'POST /changelog' || ep.key === 'PATCH /changelog/{entryId}') &&
      body.publishedAt !== undefined
    ) {
      if (body.publishedAt === null) lines.push('This will unpublish the changelog entry.')
      else {
        lines.push(
          typeof body.publishedAt === 'string' && Date.parse(body.publishedAt) > Date.now()
            ? 'This will schedule the release if the date is still in the future when the server receives it. Otherwise it publishes immediately.'
            : 'This will publish the changelog entry immediately.'
        )
        lines.push(changelogNotice(body.notify === true))
      }
    }
  }
  if (ep.command === 'widget send-instructions')
    lines.push(
      'This will enable Messenger and email the public install snippet to the selected address.'
    )
  if (ep.command === 'portal set-access' && object(body)) {
    lines.push('This changes who can see existing portal content or participate.')
    if (body.visibility === 'public') lines.push('The portal will be public.')
    if (body.allowedDomains || body.allowedSegmentIds)
      lines.push('Each supplied audience list replaces the current list.')
  }
  if (ep.command === 'portal publish')
    lines.push('These design changes will become visible to portal visitors immediately.')
  if (ep.command === 'portal-invitations create' || ep.command === 'portal-invitations resend')
    lines.push('This can grant private portal access and send customer email.')
  if (ep.command === 'widget update' && object(body)) {
    if (Object.hasOwn(body, 'translations')) lines.push('The translations table will be replaced.')
    if (object(body.home) && Object.hasOwn(body.home, 'cards'))
      lines.push('All existing home cards will be replaced.')
    if (Object.hasOwn(body, 'visitorAnalytics') || Object.hasOwn(body, 'visitorDeviceTracking'))
      lines.push('This changes visitor tracking on sites using this widget.')
  }
  if (ep.command?.startsWith('languages draft-'))
    lines.push(
      'This sends the supplied text to the configured translation model and may use AI allowance. No settings will be saved.'
    )
  if (ep.command === 'tickets create-issue' && object(body)) {
    lines.push(
      `This queues a new issue in the selected tracker. Check the revision with quackback tickets issue-preview${profileFlag} before you continue.${note}`
    )
    lines.push(
      body.message === 'include'
        ? 'The first customer-visible message may be sent to the tracker.'
        : 'Only the ticket title, number and a dashboard link will be sent.'
    )
  }
  if (ep.command === 'boards set-access' && object(body) && object(body.access)) {
    lines.push('Review the new board policy carefully. This can expose existing feedback.')
  }
  if (ep.command?.endsWith(' restore') && ep.template.startsWith('/help-center'))
    lines.push('Restoring content may make it visible again.')
  if (ep.command === 'articles publish-translation')
    lines.push(
      'This replaces the translation with the pending update. Published translations stay published. Drafts stay private.'
    )
  if (ep.command?.startsWith('changelog-labels ') && ep.effect === 'write')
    lines.push('Changing a label can change who sees existing releases.')
  if (ep.command?.endsWith(' reply')) lines.push('A reply is visible to the customer.')
  if (ep.command === 'conversations create-post')
    lines.push(
      'This publishes the supplied feedback in the customer’s name, subscribes them and sends them a confirmation card. Check the content and selected files.'
    )
  if (ep.command === 'conversations share-post')
    lines.push('This sends a feedback post card to the customer.')
  if (ep.command === 'conversations track')
    lines.push('This votes on the customer’s behalf and sends them a confirmation card.')
  if (ep.command === 'conversations suggest-post')
    lines.push('This sends a private suggestion to the team.')
  if (ep.command === 'status clear-history')
    lines.push(
      'This permanently deletes resolved incidents and historical uptime events in the selected workspace.'
    )
  if (ep.command === 'invitations create' || ep.command === 'invitations resend')
    lines.push('This may send an email and reserve a team seat.')
  if (ep.command === 'users merge-lead')
    lines.push('This permanently moves activity to the identified portal user.')
  if (ep.command === 'domains set-section' || ep.command === 'domains verify-section')
    lines.push(
      'A verified section hostname can serve the portal and receive a portal sign-in session.'
    )
  if (ep.command === 'users qualify')
    lines.push('A name match updates the existing company for everyone who belongs to it.')
  if (ep.command === 'users block')
    lines.push('The customer will lose access and stop receiving automated email.')
  if (ep.template.startsWith('/segments'))
    lines.push('Membership can change access to private boards and targeted content.')
  if (ep.template.startsWith('/identity/'))
    lines.push(
      'Sign-in changes may affect access to this workspace. Check the provider, recovery options and automatic role grants.'
    )
  if (ep.command === 'notifications set-preferences' && fields.includes('matrix'))
    lines.push('This replaces your entire notification matrix. Review all channels.')
  if (ep.command === 'keys set-policy')
    lines.push(
      'This affects new personal keys. Existing credentials keep working until revoked or expired.'
    )
  if (ep.command === 'widget rotate-secret')
    lines.push(
      'This invalidates existing widget signatures and pairing codes. Replace the secret on your application server.'
    )
  if (ep.command === 'widget pair')
    lines.push('Redeeming this code can enable the widget and reveal its signing secret.')
  if (ep.command === 'widget secret')
    lines.push('Keep the widget signing secret on your application server only.')
  if (ep.command === 'members update')
    lines.push('Changing a role can grant access to workspace data and take a seat.')
  if (ep.command === 'email set-forwarding' && object(body)) {
    lines.push(
      body.add === true
        ? 'This adds an inbound address.'
        : body.previous
          ? 'This replaces the specified inbound address.'
          : 'This sets the first inbound address. To select a different address, use --previous.'
    )
  }
  if (ep.command === 'email clear-forwarding')
    lines.push(
      object(body) && body.address
        ? 'This removes the selected forwarding address.'
        : 'This removes the first forwarding address. To select one by name, use --address.'
    )
  if (ep.command === 'workflows run')
    lines.push(
      'This live run skips audience and trigger filters. It can send messages or contact external services.'
    )
  if (ep.command === 'workflows status' && object(body) && body.status === 'live')
    lines.push('Future matching events will run these steps automatically.')
  if (ep.command === 'workflows update' || ep.command === 'workflows restore')
    lines.push('Editing a live workflow changes what runs on the next event.')
  if (ep.command === 'teams set-members')
    lines.push('This replaces every existing membership of this team.')
  if (ep.command === 'comments create' && object(body) && !body.isPrivate)
    lines.push('This comment will be public to people who can see the post.')
  if (ep.command === 'maintenance create' && object(body) && body.postOnStatusPage !== false)
    lines.push('The status page will announce this window to subscribers.')
  if (ep.command === 'posts merge')
    lines.push('The first post will be merged into the canonical post.')
  if (ep.command === 'labels purge') lines.push('This permanently deletes the archived label.')
  else if (ep.command === 'labels archive')
    lines.push(
      `This archives the label. Use quackback labels restore${profileFlag} to restore it.${note}`
    )
  else if (ep.command === 'ticket-types archive')
    lines.push(
      `This archives the ticket type and keeps its history. Use quackback ticket-types restore${profileFlag} to bring it back.${note}`
    )
  else if (ep.command === 'sla archive')
    lines.push(
      `Remove this policy from live workflows before archiving it. Use quackback sla restore${profileFlag} to bring it back. You must reconnect workflows yourself.${note}`
    )
  else if (ep.command === 'articles delete' || ep.command === 'categories delete')
    lines.push('You can only restore this content during the recovery window.')
  else if (ep.command === 'downtimes restore')
    lines.push(
      'This reverses the dismissal. If the outage continues, it may be posted automatically after 5 minutes.'
    )
  else if (ep.method === 'DELETE' || ep.command?.includes('rotate'))
    lines.push('This action may be irreversible.')
  if (ep.command?.includes('draft-translation')) lines.push('This action can consume AI credits.')
  return lines
}
