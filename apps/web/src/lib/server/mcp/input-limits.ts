/**
 * Ceilings on how many array elements and object keys the MCP server reads
 * from a caller, counted together at every depth. The request body cap
 * (MCP_MAX_REQUEST_BYTES) has to leave room for a file upload, so on its own
 * it allows far more small items than any request needs; the time and memory
 * spent reading a request follow the number of items, not its bytes.
 *
 * A string counts as nothing here however long it is, so file uploads and
 * long text are bounded by the byte cap alone.
 */

/**
 * The most elements the arguments of one tool call may hold. The SDK applies
 * it, for every tool and before the tool's own schema runs, on each way in to
 * the server (see createMcpServer).
 *
 * Sized from the largest input a tool accepts: a languages change that
 * replaces the whole glossary, with every term translated into every
 * supported language, is about 5,400 elements. The glossary is replaced
 * whole, so that change cannot be split. Next come an office hours change with
 * every interval and closed date, about 600, and a bulk status change, about
 * 200.
 */
export const MCP_MAX_TOOL_INPUT_ELEMENTS = 10_000

/**
 * The most elements one HTTP request body may hold, envelope and batch
 * included. The handler applies it before anything else reads the body, so it
 * also covers what is not a tool argument. Room for one tool call at its own
 * limit, or a batch of smaller ones.
 */
export const MCP_MAX_REQUEST_ELEMENTS = 20_000

/**
 * Whether `value` holds more than `max` elements. It stops counting once it
 * does, and walks with its own stack, so neither a very large nor a very deep
 * value costs more than the limit allows. Counts as the SDK does: each array
 * element and each own key is one, whatever its value.
 */
export function exceedsElementLimit(value: unknown, max: number): boolean {
  let count = 0
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      count += node.length
      if (count > max) return true
      for (const child of node) {
        if (child !== null && typeof child === 'object') stack.push(child)
      }
      continue
    }
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue
      if (++count > max) return true
      const child = (node as Record<string, unknown>)[key]
      if (child !== null && typeof child === 'object') stack.push(child)
    }
  }
  return false
}
