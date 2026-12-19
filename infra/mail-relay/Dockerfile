# Prodtus mail relay: brands outgoing tool emails, then forwards them to the SMTP relay (Brevo).
# Build context is the repo root (needs packages/core/dist from `npm run build`).
FROM node:22-alpine
WORKDIR /app
COPY infra/mail-relay/package.json infra/mail-relay/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY packages/core/dist/index.cjs /opt/prodtus/core/index.cjs
COPY infra/mail-relay/server.mjs ./
USER node
CMD ["node", "server.mjs"]
