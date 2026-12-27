import { env } from '../env.ts'
import path from 'node:path'
import express from 'express'

export function mountStaticRoutes(app: express.Express): void {
  /* Publish branded download URLs alongside the original static paths so existing
     embeds and clients keep working with the very same files. */
  const root = path.join(process.cwd(), env.isProduction ? 'dist' : 'public')
  app.get('/tondo-sync.js', (_req, res) => res.sendFile('doop-sync.js', { root }))
  app.get('/cli/tondo.mjs', (_req, res) => res.sendFile('cli/doop.mjs', { root }))
  app.get('/cli/tondo-storybook.mjs', (_req, res) => res.sendFile('cli/doop-storybook.mjs', { root }))
  app.get('/claude-extension/tondo.mcpb', (_req, res) => res.sendFile('claude-extension/doop.mcpb', { root }))

  /* robots + minimal sitemap for every deployment */
  app.get('/robots.txt', (_req, res) => {
    res
      .type('text/plain')
      .send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /c/\n\nSitemap: ${env.BETTER_AUTH_URL}/sitemap.xml\n`)
  })
  app.get('/sitemap.xml', (_req, res) => {
    res
      .type('application/xml')
      .send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${env.BETTER_AUTH_URL}/</loc></url>\n</urlset>\n`,
      )
  })

  /* production: serve the built client */
  if (env.isProduction) {
    const dist = root
    /* Vite gives every asset a content hash. Keep the rest of dist revalidated. */
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' }))
    app.use(express.static(dist))
    /* a missing bundle or source map is a 404, not the app shell: HTML served
       as a .js or .map breaks module loads and source map resolution */
    app.get('/assets/{*splat}', (_req, res) => res.sendStatus(404))
    /* `root`: Express 5 refuses a file under a dot folder, and only the part below the root is checked */
    app.get('/{*splat}', (_req, res) => res.sendFile('index.html', { root: dist }))
  }
}
