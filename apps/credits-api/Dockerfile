# Build from the monorepo root so `@resonance/core` is bundled cleanly.
FROM node:22-alpine AS builder
WORKDIR /repo

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY packages/screens/package.json ./packages/screens/package.json
COPY packages/theme/package.json ./packages/theme/package.json
COPY packages/ui/package.json ./packages/ui/package.json
COPY apps/credits-api/package.json ./apps/credits-api/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
COPY apps/web/package.json ./apps/web/package.json

# npm install, not npm ci: this is a workspace-scoped install, and
# @resonance/core's wildcard react peer resolves outside the lockfile's
# pinned tree when the mobile/web workspaces are out of scope, which
# makes npm ci fail with "Missing: react@19.3.1 from lock file".
RUN npm install --workspace=@resonance/credits-api --workspace=@resonance/core --include-workspace-root=false --no-audit --no-fund

COPY packages/core/src ./packages/core/src
COPY apps/credits-api ./apps/credits-api

RUN npm run build --workspace=@resonance/credits-api

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /repo/node_modules ./node_modules
COPY --from=builder /repo/apps/credits-api/dist ./dist
COPY --from=builder /repo/apps/credits-api/migrations ./migrations

EXPOSE 8787
CMD ["node", "dist/apps/credits-api/src/server.js"]
