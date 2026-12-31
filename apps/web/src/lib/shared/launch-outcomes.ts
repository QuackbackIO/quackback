/**
 * What each launch step gets the person, in four to six words, keyed like the
 * step's title. Home, the launch plan and the setup emails all say this, so a
 * step reads the same wherever it appears.
 */
import type { MessageDescriptor } from 'react-intl'
import type { LaunchTask } from './launch-checklist'

const OUTCOMES: Record<string, string> = {
  'create-board': 'Where customers post feedback',
  'create-board.private': 'Where your team posts feedback',
  'distribute-feedback': 'Customers find your board',
  'publish-changelog': 'Customers see what shipped',
  'connect-messenger': 'Customers reach you from your site',
  'set-up-quinn': 'The AI agent answers customers instantly',
  'set-up-quinn.answer': 'The AI agent answers customers instantly',
  'try-feedback': 'See an idea arrive',
  'try-feedback.posted': 'Customers hear back on their ideas',
  'try-messenger': 'See a conversation arrive',
  'try-messenger.sent': 'Customers hear back from you',
  'share-help-center': 'Customers find answers first',
  'try-status-email': 'Know what subscribers receive',
  'try-status-email.noService': 'Know what subscribers receive',
  'help-article': 'Customers answer their own questions',
  'add-status-service': 'Customers see what is running',
  'share-status-page': 'Customers subscribe for updates',
  'invite-team': 'Share the work with teammates',
  'customize-branding': 'Your portal looks like you',
  'connect-integration': 'Feedback flows into your tools',
  'first-win.feedback': 'Your first post arrives',
  'first-win.support': 'A customer starts a conversation',
  'first-win.private': 'Your team starts posting',
  'first-win.helpCenter': 'Your first reader is helped',
  'first-win.status': 'Your status page gets its first subscriber',
}

/** The step's outcome line, or null for a step without one. */
export function launchTaskOutcome(task: LaunchTask): MessageDescriptor | null {
  const key = `${task.id}${task.variant ? `.${task.variant}` : ''}`
  const defaultMessage = OUTCOMES[key]
  return defaultMessage ? { id: `onboarding.task.${key}.outcome`, defaultMessage } : null
}

/**
 * Why the step Home leads with matters, in a sentence or two. Only the steps
 * on a goal's path have one: Home never leads with anything else.
 */
const WHY: Record<string, string> = {
  'create-board': 'Give customers a place to post and vote on feedback.',
  'distribute-feedback':
    'Customers post and vote on feedback there. Paste it wherever they already talk to you.',
  'customize-branding': 'Bring in your logo, colours and font from your website.',
  'invite-team': 'Only teammates can see this board. Bring them in so posts start coming in.',
  'connect-messenger':
    'Customers reach you from any page. Paste one snippet, or send it to whoever runs your site.',
  'help-article': 'Write the answer customers ask for most, then publish it.',
  'share-help-center':
    'Link it from your site, app and support emails so customers find answers before they write in.',
  'try-feedback':
    'Post a test idea as your test customer and see it arrive on your board. Tests never count as a real customer.',
  'try-feedback.posted':
    'Statuses are how customers hear back: everyone who posted or voted is emailed when an idea moves. Give your test idea one, like Planned.',
  'try-messenger':
    'Send a test message as your test customer and see it arrive in your inbox. Tests never count as a real customer.',
  'try-messenger.sent':
    'Your test message is waiting in your inbox. Reply the way you would to a customer.',
  'set-up-quinn.answer':
    'Send a test message and watch the AI agent answer it from your help center and instructions.',
  'try-status-email':
    'Send yourself the email subscribers get when you post an incident, with your services and branding. No one else gets it.',
  'try-status-email.noService':
    'Add a service first, so the test email shows what your subscribers would see.',
  'share-status-page':
    'Customers subscribe to hear about incidents. Link it from your footer or docs.',
  'first-win.feedback':
    'This ticks itself when someone outside your team posts or votes. Your own tests never count.',
  'first-win.private': 'This ticks itself when a teammate creates the first post.',
  'first-win.support':
    'This ticks itself when someone outside your team writes in. Your own tests never count.',
  'first-win.helpCenter':
    'This ticks itself when someone outside your team marks an article helpful.',
  'first-win.status': 'This ticks itself when someone outside your team subscribes.',
}

/** The step's reason line for Home, or its outcome when it has none. */
export function launchTaskWhy(task: LaunchTask): MessageDescriptor | null {
  const key = `${task.id}${task.variant ? `.${task.variant}` : ''}`
  const defaultMessage = WHY[key]
  return defaultMessage
    ? { id: `onboarding.task.${key}.why`, defaultMessage }
    : launchTaskOutcome(task)
}

/**
 * What a done step's link says: where to see or change what the step made.
 * Steps whose result has no page of its own (a copied link, a first win) have none.
 */
const DONE_LINK: Record<string, string> = {
  'create-board': 'View boards',
  'create-board.private': 'View boards',
  'publish-changelog': 'Open changelog',
  'connect-messenger': 'View installation',
  'set-up-quinn': 'Open the AI agent',
  'set-up-quinn.answer': 'Open the AI agent',
  'try-feedback': 'Open feedback',
  'try-messenger': 'Open test conversations',
  'help-article': 'Open help center',
  'add-status-service': 'Open status',
  'invite-team': 'Manage team',
  'connect-integration': 'Manage integrations',
}

/** The done step's link text, or null for a step without one. */
export function launchTaskDoneLink(task: LaunchTask): MessageDescriptor | null {
  const key = `${task.id}${task.variant ? `.${task.variant}` : ''}`
  const defaultMessage = DONE_LINK[key]
  return defaultMessage ? { id: `onboarding.task.${key}.doneLink`, defaultMessage } : null
}
