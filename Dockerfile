# syntax=docker/dockerfile:1.7
# Um único Dockerfile, vários alvos (api, worker, migrate, web) — usado pelo docker-compose.yml/Coolify.

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app

# ---------------------------------------------------------------- dependências
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY apps/tracker/package.json apps/tracker/
COPY packages/shared/package.json packages/shared/
COPY packages/database/package.json packages/database/
COPY packages/integrations/package.json packages/integrations/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile

# ---------------------------------------------------------------------- build
FROM deps AS build
COPY . .
# URL fictícia: o prisma generate só precisa que a variável exista.
ENV DATABASE_ADMIN_URL=postgresql://build:build@localhost:5432/build
RUN pnpm -r run build

# ------------------------------------------------- runtime Node (api/worker/migrate)
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app /app
USER node

FROM runtime AS api
ENV PORT=3001
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/main.js"]

FROM runtime AS worker
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "const t=Number(require('fs').readFileSync('/tmp/worker-alive','utf8'));process.exit(Date.now()-t<90000?0:1)"
CMD ["node", "apps/worker/dist/main.js"]

FROM runtime AS migrate
WORKDIR /app/packages/database
# Migrações → papéis/permissões/RLS → seed (todos idempotentes).
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node dist/scripts/setup-roles.js && node dist/scripts/seed.js"]

# ------------------------------------------------------------------------ web
FROM node:22-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
