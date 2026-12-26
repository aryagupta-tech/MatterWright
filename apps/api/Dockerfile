# Build context: repository root
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/ir/package.json packages/ir/
COPY packages/catalog/package.json packages/catalog/
COPY packages/engine/package.json packages/engine/
COPY packages/verify/package.json packages/verify/
COPY packages/ai/package.json packages/ai/
COPY packages/emulator/package.json packages/emulator/
COPY apps/api/package.json apps/api/
RUN npm ci --omit=dev --no-audit --no-fund --workspace @matterwright/api --include-workspace-root=false

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -g 10001 mw && adduser -D -u 10001 -G mw mw && mkdir -p /spool/eda /spool/cad /spool/firmware && chown -R mw:mw /spool
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY packages/ir packages/ir
COPY packages/catalog packages/catalog
COPY packages/engine packages/engine
COPY packages/verify packages/verify
COPY packages/ai packages/ai
COPY apps/api apps/api
USER mw
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "--max-old-space-size=384", "apps/api/src/main.ts"]
