FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
# better-sqlite3 is a native module; build tools are needed when no prebuilt binary matches.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY scripts/prepare-hooks.js ./scripts/prepare-hooks.js
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-bookworm-slim AS runtime
ARG APP_VERSION=development
ENV NODE_ENV=production PORT=3000 APP_VERSION=$APP_VERSION
WORKDIR /app
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package*.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node packages ./packages
RUN echo "$APP_VERSION" > /app/BUILD_SHA
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
