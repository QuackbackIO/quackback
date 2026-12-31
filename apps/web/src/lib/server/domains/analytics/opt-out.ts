/** Whether the request's browser asks not to be tracked: Do Not Track or Global Privacy Control. */
export function requestOptedOut(request: Request): boolean {
  return request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1'
}
