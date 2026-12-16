# Build stage: install everything, test-free build of SPA + server bundles.
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# Runtime: the bundles carry their dependencies, so no node_modules.
FROM node:22-alpine
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION \
    NODE_ENV=production \
    NODE_OPTIONS=--enable-source-maps \
    WEB_DIR=/app/dist/web \
    MIGRATIONS_DIR=/app/migrations \
    PORT=8080
WORKDIR /app
COPY --from=build /src/dist ./dist
COPY migrations ./migrations
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "dist/server/main.js"]
