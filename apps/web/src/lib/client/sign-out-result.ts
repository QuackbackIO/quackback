export function signedOut(result: unknown) {
  if (!result || typeof result !== 'object') return false
  if ('error' in result && result.error) return false
  const data = 'data' in result ? result.data : result
  return !!data && typeof data === 'object' && 'success' in data && data.success === true
}
