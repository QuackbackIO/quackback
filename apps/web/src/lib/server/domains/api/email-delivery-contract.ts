import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { PRODUCT_SENDER_SURFACES } from '@/lib/shared/email-sending-permissions'

export const surfaceQuery = z.strictObject({ surface: z.enum(PRODUCT_SENDER_SURFACES) })
export const emailPreview = z.strictObject({
  purposeId: z.string().min(1).max(100),
  templateIndex: z.coerce.number().int().min(0).max(10).optional(),
  locale: z.string().min(2).max(10).optional(),
})
export const emailTest = emailPreview.extend({
  templateIndex: z.number().int().min(0).max(10).optional(),
})
const senderName = z
  .string()
  .max(100)
  .regex(/^[^\r\n\x00]*$/)
  .nullable()
export const addressAdd = z.strictObject({
  address: z.email().max(254),
  senderName: senderName.optional(),
})
export const addressRename = z.strictObject({ senderName })
const addressId = z
  .string()
  .refine((id) => isValidTypeId(id, 'channel_account'))
  .optional()
const validChoice = (data: { mode: string; addressId?: string }) =>
  (data.mode === 'address') === !!data.addressId
export const senderSelection = z
  .strictObject({
    surface: z.enum(['default', 'support', ...PRODUCT_SENDER_SURFACES]),
    mode: z.enum(['default', 'address', 'inbox']),
    addressId,
  })
  .refine(validChoice, 'Specify an address ID only when selecting an address.')
  .refine(
    (i) => i.mode !== 'inbox' || i.surface === 'support',
    'Only Support can use the inbox sender.'
  )
export const supportSelection = z
  .strictObject({ mode: z.enum(['default', 'address', 'inbox']), addressId })
  .refine(validChoice)
const targetAddress = z.email().max(254)
export const forwarding = z
  .strictObject({
    forwardingTarget: targetAddress,
    previous: targetAddress
      .optional()
      .describe('Replace this forwarding address. The server checks it still exists.'),
    add: z.boolean().optional().describe('Use true to add a new forwarding address.'),
  })
  .refine(
    ({ previous, add }) => add === undefined || (add && !previous),
    'Choose either add or previous.'
  )
export const clearAddress = z.strictObject({
  address: targetAddress
    .optional()
    .describe('Remove only this address. If omitted, remove the first address.'),
})
export const trust = z.strictObject({ inboundTrust: z.enum(['strict', 'lenient']) })
