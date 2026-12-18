# Official n8n image plus the Prodtus core library, so Code nodes can `require("@prodtus/core")`.
# n8n itself is not modified or forked.
FROM n8nio/n8n:2.50.16
USER root
COPY packages/core/dist/index.cjs /opt/prodtus/node_modules/@prodtus/core/index.cjs
COPY infra/n8n/core-package.json /opt/prodtus/node_modules/@prodtus/core/package.json
ENV NODE_PATH=/opt/prodtus/node_modules
USER node
