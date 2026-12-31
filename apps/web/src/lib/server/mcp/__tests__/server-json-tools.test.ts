/**
 * server.json (the MCP registry listing at the repo root) names every tool the
 * server registers. It is written by hand, so a new tool that is not added
 * there fails here instead of shipping unlisted.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerTools } from '@/lib/server/mcp/tools'

const SERVER_JSON = join(import.meta.dirname, '../../../../../../../server.json')

const TEST_AUTH = {
  principalId: 'principal_test',
  name: 'Test',
  role: 'admin',
  authMethod: 'api-key',
  scopes: [],
} as never

function registeredToolNames(): string[] {
  const names: string[] = []
  registerTools(
    {
      registerTool: (name: string) => {
        names.push(name)
      },
    } as never,
    TEST_AUTH
  )
  return names
}

function listedTools(): Array<{ name: string; description: string }> {
  const manifest = JSON.parse(readFileSync(SERVER_JSON, 'utf8')) as {
    tools: Array<{ name: string; description: string }>
  }
  return manifest.tools
}

describe('server.json tools', () => {
  it('lists exactly the tools the server registers', () => {
    const registered = registeredToolNames()
    expect(registered.length).toBeGreaterThan(0)
    expect(
      listedTools()
        .map((tool) => tool.name)
        .sort(),
      'Add each new tool to "tools" in server.json at the repo root'
    ).toEqual([...registered].sort())
  })

  it('lists each tool once, with a description', () => {
    const tools = listedTools()
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length)
    for (const tool of tools) {
      expect(tool.description.trim(), tool.name).not.toBe('')
    }
  })
})
