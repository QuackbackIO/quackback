import type { MessageDescriptor } from 'react-intl'

/** The words of settings.skills.tsx, kept beside it. */
export const SKILLS_MESSAGES = {
  nameInvalid: {
    id: 'admin.automation.skills.nameInvalid',
    defaultMessage: 'Enter a name of up to {max, number} characters.',
  },
  whenToUseInvalid: {
    id: 'admin.automation.skills.whenToUseInvalid',
    defaultMessage: 'Enter when to use it, in one line of up to {max, number} characters.',
  },
  instructionsInvalid: {
    id: 'admin.automation.skills.instructionsInvalid',
    defaultMessage: 'Enter instructions of up to {max, number} characters.',
  },
  invalid: {
    id: 'admin.automation.skills.invalid',
    defaultMessage: 'Check the skill and try again.',
  },
  skillAdded: { id: 'admin.automation.skills.skillAdded', defaultMessage: 'Skill added' },
  couldNotSave: { id: 'admin.automation.skills.couldNotSave', defaultMessage: 'Could not save' },
  skillSaved: { id: 'admin.automation.skills.skillSaved', defaultMessage: 'Skill saved' },
  add: { id: 'automation.skills.add', defaultMessage: 'New skill' },
  description: {
    id: 'automation.skills.description',
    defaultMessage: 'Procedures Quackback AI follows for specific situations.',
  },
  loading: { id: 'automation.skills.loading', defaultMessage: 'Loading skills…' },
  loadError: { id: 'automation.skills.loadError', defaultMessage: 'Could not load skills.' },
  title: { id: 'automation.skills.empty.title', defaultMessage: 'No skills yet' },
  empty: {
    id: 'automation.skills.empty',
    defaultMessage: 'Add a procedure the agents can follow.',
  },
  edit: { id: 'automation.skills.edit', defaultMessage: 'Edit' },
  new: { id: 'automation.skills.editor.new', defaultMessage: 'New skill' },
  editorEdit: { id: 'automation.skills.editor.edit', defaultMessage: 'Edit skill' },
  whenHint: {
    id: 'automation.skills.whenHint',
    defaultMessage:
      'Always visible to Quackback AI. Keep it to one line; it decides when the skill loads.',
  },
  instructionsHint: {
    id: 'automation.skills.instructionsHint',
    defaultMessage: 'Markdown. You can mention connector or built-in tools by name.',
  },
  cancel: { id: 'common.cancel', defaultMessage: 'Cancel' },
  deleteSkillTitle: {
    id: 'admin.automation.skills.deleteSkillTitle',
    defaultMessage: 'Delete skill?',
  },
  deleteDescription: {
    id: 'admin.automation.skills.deleteDescription',
    defaultMessage: 'The agents will stop seeing it in the catalogue.',
  },
  deleteSkill: { id: 'admin.automation.skills.deleteSkill', defaultMessage: 'Delete skill' },
  couldNotDelete: {
    id: 'admin.automation.skills.couldNotDelete',
    defaultMessage: 'Could not delete',
  },
  agent: { id: 'admin.automation.skills.agent', defaultMessage: 'Agent' },
  copilot: { id: 'admin.automation.skills.copilot', defaultMessage: 'Copilot' },
  name: { id: 'admin.automation.skills.name', defaultMessage: 'Name' },
  whenToUse: { id: 'admin.automation.skills.whenToUse', defaultMessage: 'When to use' },
  instructions: { id: 'admin.automation.skills.instructions', defaultMessage: 'Instructions' },
  createSkill: { id: 'admin.automation.skills.createSkill', defaultMessage: 'Create skill' },
  saveChanges: { id: 'admin.automation.skills.saveChanges', defaultMessage: 'Save changes' },
} satisfies Record<string, MessageDescriptor>
