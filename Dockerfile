# Portable production image for NewJobDay Backend API (Render Docker, Fly.io, VPS, Railway).
# Supports both decoupled API mode (PA2: ALLOWED_ORIGINS, CLIENT_URL, COOKIE_DOMAIN)
# and single-origin mode out of the box.

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY frontend/shared/package.json ./frontend/shared/
COPY frontend/client/package.json ./frontend/client/
COPY frontend/admin/package.json ./frontend/admin/

RUN npm ci

COPY frontend ./frontend
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=10000

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY frontend/shared/package.json ./frontend/shared/
COPY frontend/client/package.json ./frontend/client/
COPY frontend/admin/package.json ./frontend/admin/

RUN npm ci --omit=dev --workspace @newjobday/server && npm cache clean --force

COPY server ./server
COPY --from=builder /app/frontend/client/dist ./frontend/client/dist
COPY --from=builder /app/frontend/admin/dist ./frontend/admin/dist

RUN chown -R node:node /app
USER node

EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1 || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "server/src/server.js"]
