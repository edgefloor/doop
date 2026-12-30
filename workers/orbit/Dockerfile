FROM oven/bun:1.4.5 AS bun
FROM node:26.15.1-slim AS guest
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV PUPPETEER_SKIP_DOWNLOAD=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /opt/orbit
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium fonts-liberation fonts-dejavu-core fonts-noto-color-emoji fontconfig \
    ca-certificates curl git python3 python3-pil python3-venv tar findutils \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --no-audit --no-fund puppeteer-core@26.3.0 sharp@0.35.6 playwright-core@1.58.2 \
    && npm cache clean --force
COPY --chmod=0644 workers/orbit/runtime.ts workers/orbit/guest.ts ./
ENV HOME=/tmp
USER 1000:1000
WORKDIR /work
ENTRYPOINT ["node","/opt/orbit/guest.ts"]

FROM docker:29-cli AS docker
FROM node:26.15.1-slim AS worker
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /opt/orbit
COPY --chmod=0644 workers/orbit/*.ts ./
ENV ORBIT_DATA=/var/lib/orbit
EXPOSE 4402
CMD ["node", "main.ts"]
