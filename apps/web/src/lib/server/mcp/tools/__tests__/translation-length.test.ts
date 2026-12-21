/**
 * An agent may send a changelog entry of 50,000 characters, and a translation
 * of one is a body of the same kind: the tool that writes it takes as much
 * and no more.
 */
import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import { registerChangelogTools } from '../changelog'
import { registerChangelogTranslationTools } from '../changelog-translations'
import type { McpAuthContext } from '../../types'

type Shape = Record<string, z.ZodType>

/** Register tools against a fake server and capture each tool's input shape. */
function schemas(register: (server: never, auth: McpAuthContext) => void): Map<string, Shape> {
  const out = new Map<string, Shape>()
  const fakeServer = {
    registerTool: (name: string, config: { inputSchema: z.ZodObject<Shape> }) => {
      out.set(name, config.inputSchema.shape)
    },
  }
  register(fakeServer as never, { role: 'admin', scopes: [] } as unknown as McpAuthContext)
  return out
}

const MCP_BODY_LIMIT = 50_000
const atLimit = 'a'.repeat(MCP_BODY_LIMIT)
const overLimit = 'a'.repeat(MCP_BODY_LIMIT + 1)

describe('body length limits on MCP changelog tools', () => {
  it.each([
    ['create_changelog', schemas(registerChangelogTools)],
    ['translate_changelog', schemas(registerChangelogTranslationTools)],
  ])('%s accepts the limit and refuses one character more', (name, registry) => {
    const shape = registry.get(name)
    expect(shape, `${name} is registered`).toBeDefined()
    expect(shape!.content!.safeParse(atLimit).success).toBe(true)
    expect(shape!.content!.safeParse(overLimit).success).toBe(false)
  })
})
