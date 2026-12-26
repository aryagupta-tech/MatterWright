# Build context: repository root
FROM node:24-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY packages/ir/package.json packages/ir/
COPY packages/emulator/package.json packages/emulator/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund --workspace @matterwright/web --include-workspace-root
COPY tsconfig.json ./
COPY packages/ir packages/ir
COPY packages/emulator packages/emulator
# Used only by the labelled mock mode, which the build type-checks.
COPY workers/common/fixtures/desk-controller.design.json workers/common/fixtures/
COPY apps/web apps/web
RUN npm run build --workspace @matterwright/web

FROM node:24-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN addgroup -g 10001 mw && adduser -D -u 10001 -G mw mw
COPY --from=build --chown=mw:mw /app/apps/web/.next/standalone ./
COPY --from=build --chown=mw:mw /app/apps/web/.next/static apps/web/.next/static
COPY --from=build --chown=mw:mw /app/apps/web/public apps/web/public
USER mw
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/ >/dev/null || exit 1
CMD ["node", "apps/web/server.js"]
