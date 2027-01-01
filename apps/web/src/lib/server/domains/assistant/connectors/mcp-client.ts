/**
 * Outbound MCP client for one connector.
 *
 * Transport is streamable HTTP with DNS-pinned fetch. Discovery and tool
 * calls go through the official MCP client; Quackback AI never spreads raw
 * discovered tools into the agent loop — those become AssistantToolSpecs
 * in connector-tools.ts.
 */
import { setTimeout as delay } from 'node:timers/promises'
import {
  Client,
  InsufficientScopeError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  type AuthProvider,
  type FetchLike,
  type Transport,
} from '@modelcontextprotocol/client'
import { ConnectorReconnectRequiredError, withCallDeadline } from './connector-tokens'
import { safePinnedFetch } from '@/lib/server/content/ssrf-guard'
import { safeAiError } from '@/lib/server/domains/ai/safe-error'
import { logger } from '@/lib/server/logger'
import {
  CONNECTOR_MAX_RESPONSE_BYTES,
  CONNECTOR_REQUEST_TIMEOUT_MS,
  CONNECTOR_RESPONSE_CHAR_LIMIT,
} from '@/lib/shared/assistant/connectors'

const log = logger.child({ component: 'assistant-connectors-mcp' })

const SESSION_END_WAIT_MS = 1000

/** A server that could still speak the older protocol. */
const PROBE_FAILURES = [SdkErrorCode.EraNegotiationFailed, SdkErrorCode.RequestTimeout]

export interface DiscoveredMcpTool {
  name: string
  title?: string
  description?: string
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean }
  inputSchema?: Record<string, unknown>
}

export interface ConnectorMcpSession {
  listTools(): Promise<DiscoveredMcpTool[]>
  callTool(name: string, args: Record<string, unknown>): Promise<ConnectorToolCallResult>
  close(): Promise<void>
}

export interface ConnectorToolCallResult {
  ok: boolean
  data: string
  note?: string
}

function capSerializedResponse(
  projection: Record<string, unknown>,
  charLimit: number
): { data: string; truncated: boolean } {
  const serialized = JSON.stringify(projection)
  if (serialized.length <= charLimit) return { data: serialized, truncated: false }
  return { data: serialized.slice(0, charLimit), truncated: true }
}

function serializeConnectorResult(value: unknown): ConnectorToolCallResult {
  const payload =
    value && typeof value === 'object' ? (value as Record<string, unknown>) : { result: value }
  const { data, truncated } = capSerializedResponse(payload, CONNECTOR_RESPONSE_CHAR_LIMIT)
  return {
    ok: true,
    data,
    note: truncated ? 'Result was truncated.' : undefined,
  }
}

export async function openConnectorSession(input: {
  url: string
  authProvider?: AuthProvider
  fetch?: FetchLike
  /** Told which scopes the server wants when the grant does not cover a request. */
  onInsufficientScope?: (scope: string) => Promise<void>
  /** Stands in for HTTP, for a server in this process. */
  transport?: Transport
}): Promise<ConnectorMcpSession> {
  const send = input.fetch ?? safePinnedFetch
  let handshakeSent = false
  const open = async (mode: 'auto' | 'legacy') => {
    const client = new Client(
      { name: 'quackback-connectors', version: '1.0.0' },
      // The SDK's diagnostics can quote the remote server. Failures are logged here.
      {
        versionNegotiation: { mode, probe: { timeoutMs: CONNECTOR_REQUEST_TIMEOUT_MS } },
        logger: {},
      }
    )
    const transport =
      input.transport ??
      new StreamableHTTPClientTransport(new URL(input.url), {
        authProvider: input.authProvider,
        fetch: (url, init) => {
          handshakeSent ||= String(init?.body).includes('"method":"initialize"')
          return send(url, init)
        },
      })
    await client.connect(transport, { timeout: CONNECTOR_REQUEST_TIMEOUT_MS })
    return { client, transport }
  }
  // The transport replaces a rejected token once. After that, and for scopes
  // the grant does not have, only a person signing in again can help.
  const rethrow = async (err: unknown): Promise<never> => {
    if (err instanceof InsufficientScopeError && input.authProvider?.onUnauthorized) {
      if (err.requiredScope) await input.onInsufficientScope?.(err.requiredScope)
      throw new ConnectorReconnectRequiredError()
    }
    if (
      err instanceof SdkHttpError &&
      err.code === SdkErrorCode.ClientHttpAuthentication &&
      input.authProvider?.onUnauthorized
    )
      throw new ConnectorReconnectRequiredError()
    throw err
  }
  // Ask a remote server which protocol it speaks. One that does not know the
  // question gets the older `initialize` handshake, also when it fails on the
  // question or never answers it.
  const { client, transport } = await open(input.transport ? 'legacy' : 'auto')
    .catch((err) => {
      // A handshake that timed out was sent already.
      const probeFailed =
        err instanceof SdkError && PROBE_FAILURES.some((code) => code === err.code)
      if (probeFailed && !handshakeSent) return open('legacy')
      throw err
    })
    .catch(rethrow)

  return {
    async listTools() {
      // The SDK answers for a server that does not declare tools, with none. Ask
      // it anyway: an empty list would drop every tool and its settings.
      const listed = await (
        client.getServerCapabilities()?.tools
          ? client.listTools()
          : client.request({ method: 'tools/list' })
      ).catch(rethrow)
      return listed.tools.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        annotations: {
          readOnlyHint: tool.annotations?.readOnlyHint === true,
          destructiveHint: tool.annotations?.destructiveHint === true,
        },
        inputSchema: tool.inputSchema as Record<string, unknown> | undefined,
      }))
    },
    async callTool(name, args) {
      try {
        const result = await withCallDeadline(() =>
          client.callTool(
            { name, arguments: args },
            {
              timeout: CONNECTOR_REQUEST_TIMEOUT_MS,
              maxTotalTimeout: CONNECTOR_REQUEST_TIMEOUT_MS,
            }
          )
        ).catch(rethrow)
        if (result.isError) {
          const text = extractResultText(result)
          return { ok: false, data: '', note: text || 'The remote tool returned an error.' }
        }
        return serializeConnectorResult({
          content: result.content,
          structured: result.structuredContent ?? undefined,
        })
      } catch (err) {
        if (err instanceof ConnectorReconnectRequiredError) throw err
        log.warn({ ai_error: safeAiError(err), tool: name }, 'connector tool call failed')
        return {
          ok: false,
          data: '',
          note: 'The remote tool could not be reached. Try again or ask a teammate.',
        }
      }
    },
    async close() {
      try {
        // A courtesy to the server, and not worth keeping a finished answer for.
        if (transport instanceof StreamableHTTPClientTransport)
          await Promise.race([
            transport.terminateSession(),
            delay(SESSION_END_WAIT_MS, undefined, { ref: false }),
          ])
      } catch (err) {
        log.debug({ code: (err as Error).name }, 'connector session was not ended by its server')
      }
      try {
        await client.close()
      } catch (err) {
        log.warn({ err }, 'connector client close failed')
      }
    },
  }
}

function extractResultText(result: { content?: unknown }): string {
  if (!Array.isArray(result.content)) return ''
  return result.content
    .map((part) => {
      if (
        part &&
        typeof part === 'object' &&
        'type' in part &&
        part.type === 'text' &&
        'text' in part
      ) {
        return String(part.text)
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
    .slice(0, CONNECTOR_MAX_RESPONSE_BYTES)
}
