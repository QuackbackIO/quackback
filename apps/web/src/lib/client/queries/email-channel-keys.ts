import type { ProductSenderSurface } from '@/lib/shared/email-sending-permissions'

// The workflow list invalidates links shown on the Email page, without
// needing to load the channel account queries and their server functions.
export const emailChannelKeys = {
  config: () => ['email-channel-config'] as const,
  /** Under the config key, so every sender change refreshes it too. */
  surfaceSender: (surface: ProductSenderSurface) =>
    ['email-channel-config', 'sender', surface] as const,
}
