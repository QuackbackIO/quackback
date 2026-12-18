import type { MessageDescriptor } from 'react-intl'

/** The words of category-form-dialog.tsx, kept beside it. */
export const M = {
  editCategory: {
    id: 'admin.helpCenter.categoryFormDialog.editCategory',
    defaultMessage: 'Edit category',
  },
  newCategory: {
    id: 'admin.helpCenter.categoryFormDialog.newCategory',
    defaultMessage: 'New category',
  },
  updateCategoryDetails: {
    id: 'admin.helpCenter.categoryFormDialog.updateCategoryDetails',
    defaultMessage: 'Update category details.',
  },
  createANewHelp: {
    id: 'admin.helpCenter.categoryFormDialog.createANewHelp',
    defaultMessage: 'Create a new help center category.',
  },
  searchIcons: {
    id: 'admin.helpCenter.categoryFormDialog.searchIcons',
    defaultMessage: 'Search icons…',
  },
  eGGettingStarted: {
    id: 'admin.helpCenter.categoryFormDialog.eGGettingStarted',
    defaultMessage: 'e.g., Getting Started',
  },
  optionalShortDescription: {
    id: 'admin.helpCenter.categoryFormDialog.optionalShortDescription',
    defaultMessage: 'Optional short description',
  },
  noParentTopLevel: {
    id: 'admin.helpCenter.categoryFormDialog.noParentTopLevel',
    defaultMessage: 'No parent (top-level)',
  },
  segmentGate: {
    id: 'admin.helpCenter.categoryFormDialog.segmentGate',
    defaultMessage: 'Category segment gate',
  },
  saving: { id: 'admin.helpCenter.categoryFormDialog.saving', defaultMessage: 'Saving…' },
  creating: { id: 'admin.helpCenter.categoryFormDialog.creating', defaultMessage: 'Creating…' },
  save: { id: 'admin.helpCenter.categoryFormDialog.save', defaultMessage: 'Save' },
  create: { id: 'admin.helpCenter.categoryFormDialog.create', defaultMessage: 'Create' },
  name: { id: 'admin.helpCenter.categoryFormDialog.name', defaultMessage: 'Name' },
  description: {
    id: 'admin.helpCenter.categoryFormDialog.description',
    defaultMessage: 'Description',
  },
  parentCategory: {
    id: 'admin.helpCenter.categoryFormDialog.parentCategory',
    defaultMessage: 'Parent category',
  },
  noParentTopLevel2: {
    id: 'admin.helpCenter.categoryFormDialog.noParentTopLevel2',
    defaultMessage: 'No parent (top-level)',
  },
  public: { id: 'admin.helpCenter.categoryFormDialog.public', defaultMessage: 'Public' },
  visibleOnYourPublic: {
    id: 'admin.helpCenter.categoryFormDialog.visibleOnYourPublic',
    defaultMessage: 'Visible on your public help center',
  },
  restrictToSegments: {
    id: 'admin.helpCenter.categoryFormDialog.restrictToSegments',
    defaultMessage: 'Restrict to segments',
  },
  optional: { id: 'admin.helpCenter.categoryFormDialog.optional', defaultMessage: '(optional)' },
  leaveEmptyToShow: {
    id: 'admin.helpCenter.categoryFormDialog.leaveEmptyToShow',
    defaultMessage:
      'Leave empty to show this category and its articles to everyone. Selecting segments limits them to signed-in members of those segments.',
  },
  cancel: { id: 'admin.helpCenter.categoryFormDialog.cancel', defaultMessage: 'Cancel' },
} satisfies Record<string, MessageDescriptor>
