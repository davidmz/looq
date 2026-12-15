# looq-web: the client's static files and a Caddy that serves them and proxies the API to looq-server.
# The build context is the repository root, to build the agent packages alongside the web client: docker build -f web/Dockerfile .
# What gets into the context is listed in web/Dockerfile.dockerignore.

FROM --platform=$BUILDPLATFORM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/index.html web/vite.config.ts web/tsconfig.json ./
COPY web/src ./src
COPY web/public ./public
RUN pnpm build

FROM --platform=$BUILDPLATFORM golang:1.26 AS agent
ARG AGENT_VERSION=
WORKDIR /src/agent
COPY agent/go.mod agent/go.sum agent/VERSION ./
RUN go mod download
COPY agent/cmd ./cmd
COPY agent/internal ./internal
COPY agent/dist ./dist
RUN set -e; \
    ver="${AGENT_VERSION:-$(cat VERSION)}"; \
    mkdir -p "/out/$ver"; \
    for arch in amd64 arm64; do \
      GOOS=linux GOARCH=$arch CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$ver" \
        -o "dist/build/looq-agent-linux-$arch" ./cmd/looq-agent; \
      cp "dist/build/looq-agent-linux-$arch" dist/build/looq-agent-linux; \
      VERSION="$ver" ARCH="$arch" go run github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.48.0 \
        package -p deb -f dist/nfpm.yaml -t "/out/$ver/looq-agent_${ver}_${arch}.deb"; \
    done; \
    GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$ver" \
      -o "/out/$ver/looq-agent-windows-amd64.exe" ./cmd/looq-agent; \
    GOOS=freebsd GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$ver" \
      -o "/out/$ver/looq-agent-freebsd-amd64" ./cmd/looq-agent; \
    cp dist/install.sh dist/install.ps1 dist/looq-agent.sh /out/; \
    printf '%s\n' "$ver" > /out/latest

FROM --platform=$BUILDPLATFORM alpine:edge AS agent-apk
ARG AGENT_VERSION=
WORKDIR /src/agent
COPY --from=agent /out /out
COPY --from=agent /src/agent/VERSION ./
COPY --from=agent /src/agent/dist ./dist
RUN set -e; \
    ver="${AGENT_VERSION:-$(cat VERSION)}"; \
    sh dist/build-apk.sh "$ver" x86_64 dist/build/looq-agent-linux-amd64 "/out/$ver/looq-agent_${ver}_x86_64.apk"; \
    sh dist/build-apk.sh "$ver" aarch64_generic dist/build/looq-agent-linux-arm64 "/out/$ver/looq-agent_${ver}_aarch64_generic.apk"; \
    (cd "/out/$ver" && sha256sum -t looq-agent* > SHA256SUMS)

FROM caddy:2.10
COPY web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
COPY --from=agent-apk /out /srv-agent
