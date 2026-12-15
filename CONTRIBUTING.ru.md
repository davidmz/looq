# Разработка Looq

[English](CONTRIBUTING.md) · **Русский**

## Структура репозитория

- `server/` — Hub API, SQLite и фоновые задачи (Node.js 24+, TypeScript без шага сборки, Fastify, `node:sqlite`).
- `web/` — веб-интерфейс (React 19, Vite, Mantine, TanStack Query, uPlot).
- `agent/` — агент на Go (`cmd/looq-agent`, `cmd/fakehub`, встроенные метрики в `internal/builtin/`) и пакеты/плагины в `agent/dist/`.
- `deploy/` — файлы Docker Compose, пример Caddyfile и скрипты внешних бэкапов.
- `scripts/` — локальная среда разработки (`dev.mjs`) и тесты конфигурации.

## Требования

- Node.js 24+ и pnpm (`pnpm@12`)
- Go 1.26+ (для сборки и тестов агента)
- [just](https://just.systems) (необязательно, но удобно для общих команд)

## Локальный запуск

Самый быстрый способ поднять всё вместе (Hub, веб-интерфейс на `:5173` и локального агента):

```bash
pnpm --dir server install
pnpm --dir web install
just dev
```

Состояние локальной среды (база, ключи, токены, логи) хранится в `.dev/` и не попадает в Git.

Отдельный запуск компонентов описан в [server/README.md](server/README.md), [web/README.md](web/README.md) и [agent/README.md](agent/README.md).

## Проверки

Перед отправкой изменений запустите проверки:

```bash
just check                    # server (tsc, Biome, тесты с покрытием) и web (tsc, Biome, Vitest)
cd agent && go test ./...     # тесты Go-агента
pnpm --dir web e2e            # сквозные тесты Playwright (требуют установленных браузеров)
```

## Обновление схемы OpenAPI

Если вы изменили маршруты или схемы ответов на сервере, перегенерируйте `server/openapi.json` и типы клиента (тесты проверяют их актуальность):

```bash
pnpm --dir server openapi
pnpm --dir web api-types
```

## Соглашения

- Комментарии в коде и сообщения коммитов пишутся на английском языке.
- Каждое изменение кода сопровождается тестами.
- Поднятие версии Hub (`server/package.json`, `web/package.json` и `deploy/docker-compose.yml`) выполняется через `just bump <version>`. Агент версионируется отдельно в `agent/VERSION` и поднимается только при изменениях в самом агенте.
