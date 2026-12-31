import { workflowMessages } from '../workflow-messages'
import type { MessageDescriptor } from 'react-intl'

export const editorMessages = {
  ...workflowMessages,
  undo: { id: 'admin.automation.builder.editor.undo', defaultMessage: 'Undo' },
  redo: { id: 'admin.automation.builder.editor.redo', defaultMessage: 'Redo' },
  options: { id: 'admin.automation.builder.editor.options', defaultMessage: 'Workflow options' },
  test: { id: 'admin.automation.builder.editor.test', defaultMessage: 'Test' },
  finish: {
    id: 'admin.automation.builder.editor.finish',
    defaultMessage: 'Finish setup · {count}',
  },
  unsavedHint: {
    id: 'admin.automation.builder.editor.unsavedHint',
    defaultMessage: 'Your unsaved changes will be lost.',
  },
  leave: { id: 'admin.automation.builder.editor.leave', defaultMessage: 'Discard changes?' },
  discard: { id: 'automation.agent.navigationUnsaved.confirm', defaultMessage: 'Discard changes' },
  rules: { id: 'admin.automation.builder.editor.rules', defaultMessage: 'Rules' },
  flow: { id: 'admin.automation.builder.editor.flow', defaultMessage: 'Flow' },
  zoomIn: { id: 'admin.automation.builder.editor.zoomIn', defaultMessage: 'Zoom in' },
  zoomOut: { id: 'admin.automation.builder.editor.zoomOut', defaultMessage: 'Zoom out' },
  resetZoom: { id: 'admin.automation.builder.editor.resetZoom', defaultMessage: 'Reset zoom' },
  inspector: { id: 'admin.automation.builder.editor.inspector', defaultMessage: 'Open inspector' },
  canvas: { id: 'admin.automation.builder.editor.canvas', defaultMessage: 'Workflow canvas' },
  insert: { id: 'admin.automation.builder.editor.insert', defaultMessage: 'Insert a step' },
  close: { id: 'admin.automation.builder.editor.close', defaultMessage: 'Close' },
  elseIf: { id: 'admin.automation.builder.editor.elseIf', defaultMessage: 'Else if' },
  then: { id: 'admin.automation.builder.editor.then', defaultMessage: 'Then' },
  split: { id: 'admin.automation.builder.editor.split', defaultMessage: 'Split into paths' },
  by: { id: 'admin.automation.builder.editor.by', defaultMessage: 'Split by {field}' },
  editPath: { id: 'admin.automation.builder.editor.editPath', defaultMessage: 'Edit path' },
  addOtherwise: {
    id: 'admin.automation.builder.editor.addOtherwise',
    defaultMessage: 'Add an Otherwise path',
  },
  fallbackHint: {
    id: 'admin.automation.builder.editor.fallbackHint',
    defaultMessage: 'Runs only when no earlier path matches.',
  },
  position: {
    id: 'admin.automation.builder.editor.position',
    defaultMessage: 'Path {number} of {count}',
  },
  ordered: {
    id: 'admin.automation.builder.editor.ordered',
    defaultMessage: 'First matching path wins',
  },
  advanced: { id: 'automation.agent.advanced.title', defaultMessage: 'Advanced' },
  advancedHint: {
    id: 'admin.automation.builder.editor.advancedHint',
    defaultMessage: 'Type, frequency and failures',
  },
  everyone: { id: 'admin.automation.builder.editor.everyone', defaultMessage: 'Everyone' },
  type: { id: 'admin.automation.builder.editor.type', defaultMessage: 'Workflow type' },
  automatic: { id: 'admin.automation.builder.editor.automatic', defaultMessage: 'Automatic' },
  testWorkflow: {
    id: 'admin.automation.builder.editor.testWorkflow',
    defaultMessage: 'Test workflow',
  },
  testPath: { id: 'admin.automation.builder.editor.testPath', defaultMessage: 'Test this path' },
  retry: { id: 'admin.automation.builder.editor.retry', defaultMessage: 'Run again' },
  matched: { id: 'admin.automation.builder.editor.matched', defaultMessage: 'Path matched' },
  noSend: {
    id: 'admin.automation.builder.editor.noSend',
    defaultMessage: 'Nothing is sent or changed',
  },
  sampleLimit: {
    id: 'admin.automation.builder.editor.sampleLimit',
    defaultMessage: 'Tests ignore frequency limits and other workflows.',
  },
  noPath: {
    id: 'admin.automation.builder.editor.noPath',
    defaultMessage: 'No path matched this sample.',
  },
  testBlocked: {
    id: 'admin.automation.builder.editor.testBlocked',
    defaultMessage: 'Complete the highlighted steps to test this path.',
  },
  noSteps: {
    id: 'admin.automation.builder.editor.noSteps',
    defaultMessage: 'Add a step before going live.',
  },
  pausedAt: {
    id: 'admin.automation.builder.editor.pausedAt',
    defaultMessage: 'Waiting at this step',
  },
  notEligible: {
    id: 'admin.automation.builder.editor.notEligible',
    defaultMessage: 'This sample does not meet the trigger filters.',
  },
  ch: { id: 'automation.test.channel.label', defaultMessage: 'Channel' },
  fix: { id: 'admin.automation.builder.editor.fix', defaultMessage: 'Fix' },
  testIntro: {
    id: 'admin.automation.builder.editor.testIntro',
    defaultMessage: 'Choose sample details to see which steps would run.',
  },
  draftSave: { id: 'admin.automation.builder.editor.draftSave', defaultMessage: 'Save draft' },
  teamLabel: { id: 'admin.automation.graph.action.assignTeam', defaultMessage: 'Assign to team' },
  path: { id: 'admin.automation.graph.branch.defaultName', defaultMessage: 'Path {number}' },
  applying: { id: 'automation.agent.save.savingButton', defaultMessage: 'Saving…' },
  runTest: { id: 'admin.automation.builder.editor.runTest', defaultMessage: 'Run test' },
  view: { id: 'admin.automation.builder.editor.view', defaultMessage: 'Canvas view' },
  only: { id: 'admin.automation.builder.editor.only', defaultMessage: 'Only for' },
  when: { id: 'admin.automation.builder.editor.when', defaultMessage: 'When' },
  triggerMismatch: {
    id: 'admin.automation.builder.editor.triggerMismatch',
    defaultMessage: 'The sample did not reach the selected path.',
  },
  noMessage: {
    id: 'admin.automation.builder.editor.noMessage',
    defaultMessage:
      '“{trigger}” has no message text. Choose Message received to check what a customer wrote.',
  },
  chooseField: {
    id: 'admin.automation.builder.editor.chooseField',
    defaultMessage: 'Choose a field',
  },
  fieldDetails: { id: 'admin.automation.builder.editor.fieldDetails', defaultMessage: 'Condition' },
  editAssignment: {
    id: 'admin.automation.builder.editor.editAssignment',
    defaultMessage: 'Edit assignment',
  },
} satisfies Record<string, MessageDescriptor>
