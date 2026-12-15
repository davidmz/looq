# Repository commands: https://just.systems. List: just --list.

# sh also on Windows (from Git): a binary stream docker save | ssh through PowerShell 5 gets corrupted.
set windows-shell := ["sh", "-cu"]

# The image tag is the version from the package's own package.json (docs/INSTALL.md, "Release").
server_version := `node -p "require('./server/package.json').version"`
web_version := `node -p "require('./web/package.json').version"`
# The agent is versioned apart from the Hub (agent/VERSION), as is its package.
agent_version := `cat agent/VERSION`

# Image registry prefix (matches deploy/docker-compose.yml and .github/workflows/release.yml)
image_prefix := "ghcr.io/davidmz"

# For the processor of the server; on a Mac with Apple Silicon without this an arm64 image is built.
platform := "linux/amd64"

# Checks of both packages: types, linter, tests (end-to-end ones are pnpm e2e in web, separately)
check:
    pnpm --dir server check
    pnpm --dir web check

# Bump Hub version: updates server/package.json, web/package.json, and deploy/docker-compose.yml, commits the change
bump version:
    @node -e "const fs = require('fs'); \
        for (const c of ['server', 'web']) { \
            const p = './' + c + '/package.json'; \
            const pkg = require(p); \
            pkg.version = '{{version}}'; \
            fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n'); \
        } \
        const f = 'deploy/docker-compose.yml'; \
        const updated = fs.readFileSync(f, 'utf8') \
            .replace(/looq-(server|web):[^\\s]+/g, 'looq-\$1:{{version}}'); \
        fs.writeFileSync(f, updated); \
        console.log('Updated server, web, and deploy/docker-compose.yml to {{version}}');"
    git add server/package.json web/package.json deploy/docker-compose.yml
    git commit -m "bump to {{version}}"

# A local environment to look at: Hub, web client and agents, state in .dev/ (Ctrl+C stops it)
dev:
    node scripts/dev.mjs

# Build both images
build: build-server build-web

# The image is built from the working directory and must match the tags in compose (docs/INSTALL.md, "Release")
[private]
release-ready:
    @test -z "$(git status --porcelain -- server web deploy)" || \
        { echo 'server/, web/ or deploy/ have uncommitted changes: they would get into the image' >&2; exit 1; }
    @grep -q 'image: {{image_prefix}}/looq-server:{{server_version}}$' deploy/docker-compose.yml && \
        grep -q 'image: {{image_prefix}}/looq-web:{{web_version}}$' deploy/docker-compose.yml || \
        { echo "deploy/docker-compose.yml: the tags do not match package.json ({{image_prefix}}/looq-server:{{server_version}}, {{image_prefix}}/looq-web:{{web_version}})" >&2; exit 1; }

# Build looq-server
build-server: release-ready
    docker build --platform {{platform}} -t {{image_prefix}}/looq-server:{{server_version}} server

# Build looq-web (the context is the root: the image also builds the agent packages)
build-web: release-ready
    docker build --platform {{platform}} -f web/Dockerfile -t {{image_prefix}}/looq-web:{{web_version}} .

# Build both images and load them to the server; the argument is its ssh name (for example from ~/.ssh/config): just deploy my-server
# Through a temporary file and scp, which shows progress and speed (a pipe into ssh is silent); the file is removed on both sides.
deploy host: build
    f=$(mktemp) && trap 'rm -f "$f"' EXIT && \
        docker save {{image_prefix}}/looq-server:{{server_version}} {{image_prefix}}/looq-web:{{web_version}} | gzip > "$f" && \
        scp "$f" {{quote(host)}}:/tmp/looq-images.tgz && \
        ssh {{quote(host)}} "docker load -i /tmp/looq-images.tgz && rm -f /tmp/looq-images.tgz"

# Build the agent's .deb (amd64, arm64), OpenWrt .apk (x86_64, aarch64_generic), Windows exe, FreeBSD binary and SHA256SUMS in agent/dist/build/release/<version>/
build-agent:
    rm -rf agent/dist/build/release
    mkdir -p agent/dist/build/release/{{agent_version}}
    cd agent && for arch in amd64 arm64; do \
        GOOS=linux GOARCH=$arch CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version={{agent_version}}" -o "dist/build/looq-agent-linux-$arch" ./cmd/looq-agent && \
        cp "dist/build/looq-agent-linux-$arch" dist/build/looq-agent-linux && \
        VERSION={{agent_version}} ARCH=$arch go run github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.48.0 package -p deb -f dist/nfpm.yaml -t "dist/build/release/{{agent_version}}/looq-agent_{{agent_version}}_$arch.deb" || exit 1; \
    done
    cd agent && MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W 2>/dev/null || pwd):/work" -w /work alpine:edge sh -eu -c ' \
        sh dist/build-apk.sh "$1" x86_64 dist/build/looq-agent-linux-amd64 "dist/build/release/$1/looq-agent_${1}_x86_64.apk" && \
        sh dist/build-apk.sh "$1" aarch64_generic dist/build/looq-agent-linux-arm64 "dist/build/release/$1/looq-agent_${1}_aarch64_generic.apk" \
    ' _ "{{agent_version}}"
    cd agent && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version={{agent_version}}" -o dist/build/release/{{agent_version}}/looq-agent-windows-amd64.exe ./cmd/looq-agent
    cd agent && GOOS=freebsd GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version={{agent_version}}" -o dist/build/release/{{agent_version}}/looq-agent-freebsd-amd64 ./cmd/looq-agent
    cd agent/dist/build/release/{{agent_version}} && sha256sum -t looq-agent* > SHA256SUMS

# Put the agent packages, the Windows exe, the FreeBSD binary and the install scripts where the Hub serves them
# (./agent next to its docker-compose.yml on the server): just release-agent my-server [/opt/looq].
# "latest" is written last: hosts see a version only once it is complete.
release-agent host dir="/opt/looq": build-agent
    ssh {{quote(host)}} "mkdir -p {{quote(dir)}}/agent/{{agent_version}}"
    scp agent/dist/build/release/{{agent_version}}/* {{quote(host)}}:{{quote(dir)}}/agent/{{agent_version}}/
    scp agent/dist/install.sh agent/dist/install.ps1 agent/dist/looq-agent.sh {{quote(host)}}:{{quote(dir)}}/agent/
    ssh {{quote(host)}} "echo {{agent_version}} > {{quote(dir)}}/agent/latest"
