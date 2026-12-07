import type { MessageDescriptor } from 'react-intl'

/** The words of status-templates-view.tsx, kept beside it. */
export const M = {
  failedToDeleteTemplate: {
    id: 'admin.status.templatesView.failedToDeleteTemplate',
    defaultMessage: 'Failed to delete template',
  },
  noResults: {
    id: 'admin.helpCenter.searchTermsTable.noResults',
    defaultMessage: 'No results',
  },
  noTemplatesYet: {
    id: 'admin.status.templatesView.noTemplatesYet',
    defaultMessage: 'No templates yet',
  },
  templatesPrefillAnIncidents: {
    id: 'admin.status.templatesView.templatesPrefillAnIncidents',
    defaultMessage: "Templates prefill an incident's title, body, impact, and affected components.",
  },
  usedOnce: { id: 'admin.status.templatesView.usedOnce', defaultMessage: 'Used once' },
  usedTimes: { id: 'admin.status.templatesView.usedTimes', defaultMessage: 'Used {count} times' },
  deleteTemplate: {
    id: 'admin.status.templatesView.deleteTemplate',
    defaultMessage: 'Delete template?',
  },
  deleteConfirm: {
    id: 'admin.status.templatesView.deleteConfirm',
    defaultMessage: 'Are you sure you want to delete "{name}"? This cannot be undone.',
  },
  delete: { id: 'admin.status.templatesView.delete', defaultMessage: 'Delete' },
  failedToSaveTemplate: {
    id: 'admin.status.templatesView.failedToSaveTemplate',
    defaultMessage: 'Failed to save template',
  },
  editTemplate: { id: 'admin.status.templatesView.editTemplate', defaultMessage: 'Edit template' },
  newTemplate: { id: 'admin.status.templatesView.newTemplate', defaultMessage: 'New template' },
  eGApiDegradation: {
    id: 'admin.status.templatesView.eGApiDegradation',
    defaultMessage: 'e.g., API degradation',
  },
  saving: { id: 'admin.status.templatesView.saving', defaultMessage: 'Saving…' },
  saveChanges: { id: 'admin.status.templatesView.saveChanges', defaultMessage: 'Save changes' },
  createTemplate: {
    id: 'admin.status.templatesView.createTemplate',
    defaultMessage: 'Create template',
  },
  newTemplateButton: {
    id: 'admin.status.templatesView.newTemplateButton',
    defaultMessage: 'New template',
  },
  unused: { id: 'admin.status.templatesView.unused', defaultMessage: 'Unused' },
  templatesPreFillThe: {
    id: 'admin.status.templatesView.templatesPreFillThe',
    defaultMessage:
      'Templates pre-fill the incident report and can be inserted into any update from the composer.',
  },
  templateName: { id: 'admin.status.templatesView.templateName', defaultMessage: 'Template name' },
  incidentTitle: {
    id: 'admin.status.templatesView.incidentTitle',
    defaultMessage: 'Incident title',
  },
  body: { id: 'admin.status.templatesView.body', defaultMessage: 'Body' },
  impact: { id: 'admin.status.templatesView.impact', defaultMessage: 'Impact' },
  defaultAffectedComponents: {
    id: 'admin.status.templatesView.defaultAffectedComponents',
    defaultMessage: 'Default affected components',
  },
  cancel: { id: 'admin.status.templatesView.cancel', defaultMessage: 'Cancel' },
  searchPlaceholder: {
    id: 'admin.status.templatesView.searchPlaceholder',
    defaultMessage: 'Search templates…',
  },
} satisfies Record<string, MessageDescriptor>
