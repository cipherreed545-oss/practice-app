# The API's container image, for AWS (ECS Fargate). Build from the repository root:
#   docker build -f api/Dockerfile -t practice-api .
# Checked on every pull request (CI job "image"): built, scanned for known problems, smoke-tested.
#
# - Official Node 24 image (Debian 13 slim), pinned by digest so every build starts from the same bytes.
#   To update: look up the new digest of node:24-trixie-slim and change both lines below.
# - Production packages only; no tests, settings files or development tools, and no npm at run time.
# - Debian security updates are installed at build time.
# - Runs as the unprivileged "node" user.
# - NODE_ENV=production: the API then refuses to run as anything but staging or production, and
#   refuses the development sign-in (security review F19).

FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY api/package.json api/package.json
COPY shared/package.json shared/package.json
# Only the API and the shared code it uses; the web app's packages are not installed.
RUN npm ci --omit=dev --workspace api --include-workspace-root=false --no-audit --no-fund \
 && npm cache clean --force

FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143
# Debian security fixes published since the base image was built, and no package tools at run time:
# npm, npx and corepack are only needed to install packages (done in the stage above) and carried
# known problems of their own (found by the image scan, December 2026).
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=3000 \
    APP_DB_CA_FILE=/app/api/certs/rds-global-bundle.pem
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./package.json
COPY api/package.json api/package.json
COPY api/src api/src
COPY api/certs api/certs
COPY shared/package.json shared/package.json
COPY shared/src shared/src
COPY config/consent_notices.json config/consent_notices.json
USER node
WORKDIR /app/api
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/server.ts"]
