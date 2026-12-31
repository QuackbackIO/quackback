import type { MessageDescriptor } from 'react-intl'

/** The words of article-modal.tsx, kept beside it. */
export const M = {
  savedOtherUnsaved: {
    id: 'admin.helpCenter.articleModal.savedOtherUnsaved',
    defaultMessage: 'Saved. {language} still has changes that are not saved.',
  },
  thisArticleNoLonger: {
    id: 'admin.helpCenter.articleModal.thisArticleNoLonger',
    defaultMessage: 'This article no longer exists.',
  },
  thisArticleCouldNot: {
    id: 'admin.helpCenter.articleModal.thisArticleCouldNot',
    defaultMessage: 'This article could not be loaded.',
  },
  section: { id: 'admin.helpCenter.articleModal.section', defaultMessage: 'Help center' },
  everyone: { id: 'admin.helpCenter.articleModal.everyone', defaultMessage: 'Everyone' },
  somePeople: { id: 'admin.helpCenter.articleModal.somePeople', defaultMessage: 'Some people' },
  saving: { id: 'admin.helpCenter.articleModal.saving', defaultMessage: 'Saving…' },
  saveChanges: { id: 'admin.helpCenter.articleModal.saveChanges', defaultMessage: 'Save changes' },
  summaryPublished: {
    id: 'admin.helpCenter.articleModal.summaryPublished',
    defaultMessage: '{count} published',
  },
  summaryNeedsUpdate: {
    id: 'admin.helpCenter.articleModal.summaryNeedsUpdate',
    defaultMessage: '{count} needs update',
  },
  summaryDraft: {
    id: 'admin.helpCenter.articleModal.summaryDraft',
    defaultMessage: '{count} draft',
  },
  summaryMissing: {
    id: 'admin.helpCenter.articleModal.summaryMissing',
    defaultMessage: '{count} not translated',
  },
  close: { id: 'admin.helpCenter.articleModal.close', defaultMessage: 'Close' },
  settings: { id: 'admin.helpCenter.articleModal.settings', defaultMessage: 'Settings' },
  articleSettings: {
    id: 'admin.helpCenter.articleModal.articleSettings',
    defaultMessage: 'Article settings',
  },
} satisfies Record<string, MessageDescriptor>
