import type { MessageDescriptor } from 'react-intl'

type Descriptor = MessageDescriptor & { defaultMessage: string }

/** The words for a changelog entry's publish state, shared by the list and the editor. */
export const CHANGELOG_STATUS_LABELS: Record<'draft' | 'scheduled' | 'published', Descriptor> = {
  draft: { id: 'admin.changelog.status.draft', defaultMessage: 'Draft' },
  scheduled: { id: 'admin.changelog.status.scheduled', defaultMessage: 'Scheduled' },
  published: { id: 'admin.changelog.status.published', defaultMessage: 'Published' },
}

export const CHANGELOG_NOTIFICATION_LABELS = {
  quiet: { id: 'admin.changelog.status.publishedQuietly', defaultMessage: 'Published quietly' },
  held: { id: 'admin.changelog.status.notificationsHeld', defaultMessage: 'Notifications on hold' },
} satisfies Record<string, Descriptor>

/** The editor's save button, by the publish state the save leads to. */
export const CHANGELOG_SAVE_LABELS = {
  publishing: { id: 'admin.changelog.save.publishing', defaultMessage: 'Publishing…' },
  saving: { id: 'admin.changelog.save.saving', defaultMessage: 'Saving…' },
  saveDraft: { id: 'admin.changelog.save.saveDraft', defaultMessage: 'Save draft' },
  saveSchedule: { id: 'admin.changelog.save.saveSchedule', defaultMessage: 'Save schedule' },
  updateAndPublish: {
    id: 'admin.changelog.save.updateAndPublish',
    defaultMessage: 'Update and publish',
  },
  schedule: { id: 'admin.changelog.save.schedule', defaultMessage: 'Schedule' },
  publishNow: { id: 'admin.changelog.save.publishNow', defaultMessage: 'Publish now' },
} satisfies Record<string, Descriptor>
