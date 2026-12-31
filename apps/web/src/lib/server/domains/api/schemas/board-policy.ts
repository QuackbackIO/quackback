import { resource } from './resource'
import { boardPolicyBody } from '../board-policy-contract'

resource('/boards/{boardId}/access', 'Boards', {
  get: { summary: 'Read board access, moderation and revision', data: boardPolicyBody },
  put: {
    summary: 'Replace a reviewed board policy',
    description:
      'Supply the latest revision from GET. Stale policies return 412. Requires write:access and write:feedback.',
    body: boardPolicyBody,
    data: boardPolicyBody,
  },
})
