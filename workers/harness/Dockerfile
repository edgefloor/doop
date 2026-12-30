FROM node:26.15.1-slim
ARG HARNESS_PROVIDER=gemini-cloud
ENV HARNESS_PROVIDER=${HARNESS_PROVIDER}
RUN case "$HARNESS_PROVIDER" in \
      gemini-cloud) pkg=@google/gemini-cli@0.61.0 ;; \
      codex-cloud) pkg=@openai/codex@0.180.0 ;; \
      claude-cloud) pkg=@anthropic-ai/claude-code@2.1.358 ;; \
      *) exit 1 ;; \
    esac && npm install --global "$pkg" \
    && npm cache clean --force \
    && mkdir -p /home/node/.gemini /home/node/.codex /home/node/.claude \
    && chown -R node:node /home/node
WORKDIR /app
RUN npm install --ignore-scripts --no-audit --no-fund express@5.3.0 zod@4.6.7 && npm cache clean --force
COPY --chmod=0644 shared/managedHarness.ts ./shared/
COPY --chmod=0644 server/managedHarnessWorker.ts server/managedHarnessWorkerMain.ts ./server/
RUN chmod 0755 ./shared ./server
USER node
ENV PORT=4401
EXPOSE 4401
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/managedHarnessWorkerMain.ts"]
