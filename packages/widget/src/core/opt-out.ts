/** Whether the browser asks not to be tracked: Do Not Track or Global Privacy Control. */
export function browserOptedOut(): boolean {
  return (
    navigator.doNotTrack === '1' ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true
  )
}
