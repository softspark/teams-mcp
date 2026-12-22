# SPDX-License-Identifier: Apache-2.0
# Copyright 2024-2026 Lukasz Krzemien (biuro@softspark.eu)
# Source: https://github.com/softspark/teams-mcp
#
# Build from the root of the repository:
#   docker build -f relay/Dockerfile -t teams-mcp-relay .

FROM node:22-alpine AS build
WORKDIR /build
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
# One bundled file and nothing to install.
COPY --from=build /build/dist/relay.js /build/dist/THIRD-PARTY-LICENSES.txt /build/LICENSE /build/NOTICE ./
# Node.js treats a .js file as a module only when a package says so.
RUN echo '{"type":"module"}' > package.json && install -d -o node -g node -m 0700 /data
ENV NODE_ENV=production \
    RELAY_HOST=0.0.0.0 \
    RELAY_PORT=8080 \
    RELAY_DATA_DIR=/data \
    RELAY_MAILBOXES_FILE=/config/mailboxes.json
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.RELAY_PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "relay.js"]
