# looq-server: Hub, only the API (docs/SERVER.md). TypeScript is run by Node itself, there is no build.

FROM --platform=$BUILDPLATFORM node:24-slim AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production \
    LOOQ_DATA_DIR=/data \
    LOOQ_HOST=0.0.0.0 \
    LOOQ_PORT=3000 \
    LOOQ_TRUST_PROXY=1
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# Service commands: docker compose exec server looq backup | run --rm --no-deps server looq restore <id>
RUN printf '#!/bin/sh\nexec node --disable-warning=ExperimentalWarning /app/src/cli.ts "$@"\n' > /usr/local/bin/looq \
 && chmod +x /usr/local/bin/looq \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/v1/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# node is PID 1 and handles SIGTERM itself: it waits for requests, stops the jobs, closes the database
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
