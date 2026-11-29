# Build from the monorepo root so `@resonance/core` is bundled cleanly.
FROM node:22-alpine AS builder
WORKDIR /repo

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY apps/credits-api/package.json ./apps/credits-api/package.json

RUN npm ci --workspace=@resonance/credits-api --workspace=@resonance/core --include-workspace-root=false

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
