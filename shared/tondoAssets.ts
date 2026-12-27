/** Only same-origin Tondo files. Never decorate arbitrary URLs in a design. */
export function mapTondoAssets(html: string, origin: string, map: (id: string, path: string) => string) {
  return html.replace(
    /(^|[\s"'(=,])((?:https?:\/\/[^/\s"'()]+)?\/a\/([\w-]+)\.[a-zA-Z0-9]+)(?=["')\s,]|$)/g,
    (_all, boundary: string, path: string, id: string) =>
      boundary + (path.startsWith('/') || path.startsWith(origin + '/') ? map(id, path) : path),
  )
}
export function stripTondoTickets(html: string) {
  return html.replace(/(\/a\/[\w-]+\.[a-zA-Z0-9]+)\?td_asset=[\w-]+\.[\w-]+/g, '$1')
}
