# ---- build the client ----
FROM oven/bun:1.4.5 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun scripts/register-addons.mjs

# Vite inlines these at build time, so they must be present *here*, not at
# runtime — without them the bundle ships with analytics silently disabled.
# Railway matches these ARG names against the service variables and passes
# them in; Docker exposes them to RUN, which is where vite reads them.
# The project key is a public, write-only token that ships to every visitor
# in the JS bundle regardless; it is not a secret.
# VITE_POSTHOG_HOST is deliberately left unset: the client then defaults to
# the same-origin /relay proxy, which is what defeats ad blockers. Setting
# it to a posthog.com host would bypass the relay and resurrect blocking.
ARG VITE_POSTHOG_KEY
ARG VITE_POSTHOG_HOST
# comma-separated email domains whose sessions skip replay (operator accounts)
ARG VITE_POSTHOG_INTERNAL_DOMAINS

ARG TONDO_HOSTED=false
ARG ACCESS_PROVIDER
RUN if [ "$ACCESS_PROVIDER" = "whop" ] || [ "$TONDO_HOSTED" = "true" ]; then bun run build:tondo; else bun run build; fi

# ---- runtime dependencies ----
# Installed by bun, but into a plain node_modules the Node runtime below reads
# directly — bun is the package manager here, not the runtime.
FROM oven/bun:1.4.5 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# ---- runtime ----
# Node, not bun: the server runs on Node, and puppeteer-core, PGlite and ws
# are exercised on Node in CI and in every dev session.
FROM node:26.15.1-slim AS runtime
WORKDIR /app

# Chromium for get_frame_screenshot (puppeteer-core drives the system browser).
# Its fonts are what screenshots, thumbnails and PDF exports fall back to when a
# frame's own font lacks a glyph: Liberation for the metric-compatible basics,
# DejaVu for symbols (arrows, geometric shapes, dingbats; without it ✕ □ ⟶ draw
# as empty boxes and ↗ as an emoji), Noto Color Emoji for emoji.
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium \
    fonts-liberation fonts-dejavu-core fonts-noto-color-emoji ghostscript \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    CHROME_PATH=/usr/bin/chromium \
    CHROME_NO_SANDBOX=1 \
    PORT=4400

COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/packages ./packages
COPY --from=build /app/server ./server
COPY --chmod=0644 --from=build /app/workers/orbit/runtime.ts ./workers/orbit/runtime.ts
RUN chmod 0755 ./workers ./workers/orbit
COPY --from=build /app/shared ./shared
COPY generated ./generated

EXPOSE 4400
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Node runs the TypeScript source itself (type stripping); no loader, no wrapper process,
# so `docker stop` signals the server directly and it flushes its writes before exiting
CMD ["node", "server/index.ts"]

# Optional single-operator image, selected by docker-compose.orbit-host.yml.
FROM runtime AS orbit-host
COPY --from=build /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update \
  && apt-get install -y --no-install-recommends git python3 python3-venv curl \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /app/data/assets /app/data/orbit-workspaces \
  && chown -R node:node /app/data
USER node

# Keep the normal self-host and hosted images unchanged.
FROM runtime AS default-runtime
