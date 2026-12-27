/** Safari passes this argument to the iOS app's CanvasLink handler on Open. */
export function canvasAppBanner(canvasId: string, origin: string, appId: string): string {
  if (!/^\d+$/.test(appId)) throw new Error('Invalid App Store ID')
  return `app-id=${appId}, app-argument=tondo://canvas/${encodeURIComponent(canvasId)}?server=${encodeURIComponent(origin)}`
}
