import { z } from 'zod'
export const assetQuery = z.strictObject({
  fileName: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^/\\\u0000-\u001f\u007f]+$/)
    .describe('A filename with the media extension. With --file the CLI uses its basename.'),
})
