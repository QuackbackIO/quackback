import { createLogger } from '@quackback/logger'
import { beforeEach } from 'vitest'

// Capture the serialized line, including what Pino adds for Error objects.
export const lines: string[] = []
export const logger = createLogger({
  level: 'warn',
  destination: { write: (line) => void lines.push(line) },
})

beforeEach(() => {
  lines.length = 0
})
