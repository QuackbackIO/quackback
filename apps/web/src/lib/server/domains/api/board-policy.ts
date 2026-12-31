import type { z } from 'zod'
import type { BoardId } from '@quackback/ids'
import { getBoardAccess, updateBoardAccess } from '../boards/board-access'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import type { boardPolicyBody } from './board-policy-contract'
import { parseTypeId } from './validation'
const board = (id: string) => parseTypeId<BoardId>(id, 'board', 'board ID')
export const readBoardPolicy = (id: string) => getBoardAccess(board(id))
export function changeBoardPolicy(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof boardPolicyBody>,
  headers: Headers
) {
  return updateBoardAccess(board(id), input.access, apiKeyAuditActor(auth), input.revision, headers)
}
