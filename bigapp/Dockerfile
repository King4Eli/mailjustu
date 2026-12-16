# Three stages; only the last ships. `output: "standalone"` (next.config.ts)
# makes `next build` emit .next/standalone: a minimal server.js plus just
# the node_modules files the server actually imports -- no dev deps, no
# source, no build cache.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=80 \
    # `next start`/server.js binds to $HOSTNAME, and Docker sets HOSTNAME to
    # the container ID -- without this it binds one interface IP only and
    # refuses connections from the published port.
    HOSTNAME=0.0.0.0
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
# Run via `docker exec ... node scripts/bootstrap-admin.js`. Its imports
# (mysql2, bcryptjs) are serverExternalPackages in next.config.ts, so the
# standalone trace ships them as real packages.
COPY --from=builder /app/scripts ./scripts
EXPOSE 80
CMD ["node", "server.js"]
