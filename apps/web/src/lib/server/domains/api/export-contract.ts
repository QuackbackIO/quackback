import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'

export const exportRequest = z.strictObject({
  workspaceId: z.string().refine((id) => isValidTypeId(id, 'workspace')),
})
