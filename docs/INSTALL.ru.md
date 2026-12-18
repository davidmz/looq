# Установка Looq

[English](INSTALL.md) · **Русский**

Hub состоит из двух контейнеров:

- `ghcr.io/davidmz/looq-server` — API, фоновые задачи и база SQLite;
- `ghcr.io/davidmz/looq-web` — веб-интерфейс и встроенные пакеты агента (`/agent/`).

По умолчанию Hub работает **за внешним обратным прокси** на хосте (Caddy, nginx, Traefik и т. д.) и слушает только `127.0.0.1:3000` (API) и `127.0.0.1:8080` (веб). Если на сервере нет своего прокси, используйте готовый `compose.tls.yml` — тогда `looq-web` сам займёт порты 80 и 443 и получит сертификат Let's Encrypt.

Для установки без Docker см. раздел [«Установка без Docker (Node.js 24)»](#установка-без-docker-nodejs-24) ниже.

## Что нужно

- Сервер (`linux/amd64` или `linux/arm64`) с Docker и Docker Compose 2.20 или новее.
- Доменное имя, указывающее на этот сервер.
- Обратный прокси на хосте (например, Caddy или nginx) — либо свободные порты 80 и 443 для встроенного TLS (`compose.tls.yml`).
- По желанию: SMTP-сервер для писем и бот Telegram для уведомлений.

## 1. Скачивание файлов установки

Клонировать репозиторий не нужно — готовый архив `looq-deploy.tar.gz` с закреплёнными тегами образов прикладывается к каждому релизу на GitHub:

```bash
sudo mkdir -p /opt/looq && cd /opt/looq
curl -fsSL https://github.com/davidmz/looq/releases/latest/download/looq-deploy.tar.gz | sudo tar -xz
```

В архиве:

- `docker-compose.yml` — основной стек (порты на `127.0.0.1`);
- `compose.tls.yml` — дополнительный файл для встроенного TLS на портах 80/443;
- `.env.example` — шаблон переменных окружения;
- `Caddyfile.example` — готовый конфиг для хостового Caddy;
- `looq` — обёртка для служебных команд (`docker compose exec -T server looq …`);
- `update.sh` — обновление Hub до последнего релиза (бэкап, обновление тегов, скачивание образов и перезапуск);
- `offsite/` — скрипт и systemd-юниты для внешних резервных копий (см. [OPERATIONS.ru.md](OPERATIONS.ru.md#внешние-резервные-копии-restic--b2--s3)).

## 2. Настройка `.env` и запуск Hub

1. Создайте `.env` из шаблона:

   ```bash
   cp .env.example .env
   ```

2. Заполните обязательные параметры в `.env`:
   - `LOOQ_PUBLIC_URL` — полный адрес Hub (например, `https://looq.example.com`);
   - `LOOQ_SECRET_KEY` — ключ шифрования секретов в базе, без него сервер не запустится:

     ```bash
     openssl rand -base64 32
     ```

     Сохраните ключ вместе с резервными копиями: без него токен бота Telegram придётся вводить заново.
   - `LOOQ_SERVER_PORT` и `LOOQ_WEB_PORT` — если `3000` или `8080` на `127.0.0.1` уже заняты.
   - `LOOQ_SMTP_URL` и `LOOQ_MAIL_FROM` — почта (необязательно; без неё не работают письма и сброс пароля, приглашения передаются ссылкой).

   Все параметры с описаниями и значениями по умолчанию перечислены в [`server/src/config.ts`](../server/src/config.ts).

3. Создайте каталог для резервных копий на хосте. Сервер в контейнере работает от `uid 1000`, без этого каталога контейнер не запустится:

   ```bash
   sudo install -d -o 1000 -g 1000 -m 0750 /srv/looq/backups
   ```

4. Запустите стек:

   ```bash
   docker compose up -d --wait
   ```

## 3. Настройка обратного прокси

### Caddy на хосте

Скопируйте `Caddyfile.example` в каталог конфигов Caddy (или подключите через `import` в `/etc/caddy/Caddyfile`), замените `looq.example.com` на свой домен (и порты, если меняли их в `.env`) и перезагрузите Caddy:

```bash
sudo cp /opt/looq/Caddyfile.example /etc/caddy/conf.d/looq.caddy
sudo systemctl reload caddy
```

### Другой HTTP-сервер (nginx, Traefik, HAProxy)

Настройте HTTPS на вашем домене по той же схеме маршрутизации:

- `/api/*` → `http://127.0.0.1:3000` (прямо на `server`, не через `web`):
  - передавайте реальный IP клиента в `X-Forwarded-For` (в контейнере включён `LOOQ_TRUST_PROXY=1`);
  - не ограничивайте размер тела меньше `LOOQ_MAX_BODY` (по умолчанию 1 МБ; в nginx — `client_max_body_size 2m;`).
- всё остальное (`/`) → `http://127.0.0.1:8080` (`web` отдаёт статику интерфейса и пакеты агента `/agent/*`).

> Порт сервера `3000` привязан только к `127.0.0.1`. Не открывайте его наружу напрямую, иначе заголовок `X-Forwarded-For` сможет подделать любой.

### Альтернатива: без внешнего прокси (встроенный TLS)

Если на сервере нет своего обратного прокси и порты 80 и 443 свободны:

1. Раскомментируйте `LOOQ_SITE` в `.env` и укажите ваш домен (`LOOQ_SITE=looq.example.com`).
2. Запускайте стек с дополнительным файлом `compose.tls.yml`:

   ```bash
   docker compose -f docker-compose.yml -f compose.tls.yml up -d --wait
   ```

Чтобы не указывать оба файла в каждой команде, добавьте в `.env`:

```text
COMPOSE_FILE=docker-compose.yml:compose.tls.yml
```

## 4. Первый администратор и проверка

1. Пока пользователей нет, сервер печатает одноразовую ссылку в лог при каждом запуске:

   ```bash
   docker compose logs server | grep "first administrator"
   ```

   Откройте ссылку в браузере и задайте почту, имя и пароль. Ссылку для конкретного адреса также можно получить командой:

   ```bash
   ./looq create-admin you@example.com
   ```

2. Проверьте, что сервер отвечает через ваш домен:

   ```bash
   curl -s https://looq.example.com/api/v1/healthz
   ```

   Ожидаемый ответ: `{"status":"ok","version":…,"apiVersion":"1"}`.

Скрипт `./looq` — сокращение для `docker compose exec -T server looq …`. Без аргументов он выводит список доступных команд (`host`, `create-admin`, `backup`, `restore`).

## 5. Подключение первого агента

Пакеты агента (`.deb` для `amd64`/`arm64`, OpenWrt `.apk` для `x86_64`/`aarch64_generic`, бинарники Windows и FreeBSD, `SHA256SUMS` и скрипты установки) уже вшиты в образ `looq-web` и раздаются по пути `/agent/`.

1. В веб-интерфейсе откройте **Машины → Добавить машину** (или выполните `./looq host add <имя>`).
2. Скопируйте готовую команду установки для нужной ОС:
   - **Debian / Ubuntu:** `curl … | sudo … sh` — ставит `.deb`-пакет, обменивает одноразовый код (действует 10 минут) на токен и запускает службу `looq-agent`. Повторный запуск без кода обновляет агент до последней версии.
   - **OpenWrt 25.12+ (`apk`):** `curl -fsSL 'https://HUB/agent/install.sh' | LOOQ_HUB='https://HUB' LOOQ_CODE='…' sh` (потребуется `curl`: `apk add curl`; без `sudo`, т. к. сессия уже под `root`) — ставит `.apk`-пакет, настраивает службу `procd` и `/lib/upgrade/keep.d/looq-agent` и запускает агент. Повторный запуск `curl -fsSL 'https://HUB/agent/install.sh' | sh` обновляет агент.
   - **Windows (PowerShell от администратора):** `$env:LOOQ_HUB='…'; $env:LOOQ_CODE='…'; irm '…/agent/install.ps1' | iex` — скачивает `looq-agent-windows-amd64.exe`, проверяет `SHA256SUMS`, обменивает код на токен и ставит службу Windows.
   - **FreeBSD, другой Linux или ручной запуск:** бинарники доступны в [GitHub Releases](https://github.com/davidmz/looq/releases); подробнее в [agent/README.md](../agent/README.md).
3. Через 10–20 секунд машина появится на главной странице с первыми графиками.

### Плагины из пакетов `.deb` и `.apk`

Агент запускает только файлы из `/etc/looq/plugins/`. Плагины из пакета лежат в `/usr/share/looq/plugins-available/` и включаются симлинком:

```bash
sudo ln -s /usr/share/looq/plugins-available/<имя> /etc/looq/plugins/<имя>
```

При первой установке `.deb` включаются `apt_updates`, `reboot_required` и `docker`; при первой установке OpenWrt `.apk` включается `apk_updates`. При обновлении пакета каталог `/etc/looq/plugins/` не изменяется: отключённые плагины не возвращаются, а новые нужно включать вручную. Агент перечитывает каталог каждые 10 секунд, перезапуск не требуется.

## Установка без Docker (Node.js 24)

Требуется Node.js 24 или новее. Пакет работает на Linux, FreeBSD, Alpine, macOS и Windows.

Скачайте и распакуйте последний релиз:

```bash
sudo mkdir -p /opt/looq && cd /opt/looq
curl -fsSL https://github.com/davidmz/looq/releases/latest/download/looq-hub.tar.gz | sudo tar -xz --no-same-owner --strip-components=1
```

В архиве находятся `looq-hub.mjs`, `worker.mjs`, `migrations/` и `web/`.

Создайте `/opt/looq/.env`:

```text
LOOQ_PUBLIC_URL=https://looq.example.com
LOOQ_SECRET_KEY=<создайте командой: openssl rand -base64 32>
LOOQ_DATA_DIR=/var/lib/looq
LOOQ_HOST=127.0.0.1
LOOQ_PORT=3000
LOOQ_TRUST_PROXY=1
```

Перед запуском Hub создайте учётную запись службы и каталог данных. В Linux:

```bash
sudo useradd --system --home /var/lib/looq --shell /usr/sbin/nologin looq
sudo install -d -o looq -g looq -m 0750 /var/lib/looq
```

Во FreeBSD выполните `sudo pw useradd looq -d /nonexistent -s /usr/sbin/nologin` и `sudo install -d -o looq -g looq -m 0750 /var/lib/looq`.

Hub автоматически загружает `.env` из текущего каталога; если файл находится в другом месте, задайте `LOOQ_ENV_FILE`. Рядом с `looq-hub.mjs` автоматически используются `./web` и, если каталог существует, `./agent`. Для других каталогов задайте `LOOQ_WEB_DIR` или `LOOQ_AGENT_DIR`.

Hub обслуживает и `/api/*`, и веб-интерфейс на `127.0.0.1:3000`, поэтому для Caddy или nginx достаточно одного правила прокси, например `reverse_proxy 127.0.0.1:3000` в Caddy.

В пакет не входят бинарники агента. Чтобы Hub раздавал `/agent/*` для однострочных команд установки, поместите в `/opt/looq/agent/` (или задайте этот каталог через `LOOQ_AGENT_DIR`) файлы `install.sh`, `install.ps1` и `looq-agent.sh`; текстовый файл `latest` с номером версии агента (например, `0.4.5`); а также каталог `<версия>/` с пакетами, бинарниками и `SHA256SUMS` из соответствующего GitHub Release. Например: `agent/install.sh`, `agent/install.ps1`, `agent/looq-agent.sh`, `agent/latest` и `agent/<version>/` с файлами релиза (например, `agent/0.4.5/`). Иначе устанавливайте агенты напрямую из [GitHub Releases](https://github.com/davidmz/looq/releases).

Запуск службы. Для systemd создайте `/etc/systemd/system/looq.service`:

```ini
[Unit]
Description=Looq Hub
After=network.target

[Service]
User=looq
Group=looq
WorkingDirectory=/opt/looq
StateDirectory=looq
ExecStart=/usr/bin/node /opt/looq/looq-hub.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Затем выполните `sudo systemctl daemon-reload && sudo systemctl enable --now looq`.

Во FreeBSD запустите `daemon(8)` от имени учётной записи службы. В журнале будет ссылка-приглашение первого администратора. Для автоматического запуска при загрузке оберните эту команду в `/usr/local/etc/rc.d/looq`:

```sh
sudo env LOOQ_ENV_FILE=/opt/looq/.env /usr/sbin/daemon -f -o /var/log/looq-hub.log -p /var/run/looq-hub.pid -u looq /usr/local/bin/node /opt/looq/looq-hub.mjs
```

Ищите ссылку-приглашение первого администратора в `/var/log/looq-hub.log`. Остановите службу командой `sudo kill "$(cat /var/run/looq-hub.pid)"`.

Учётная запись службы должна иметь доступ на чтение к `/opt/looq/.env` и запись в `LOOQ_DATA_DIR`.

Команды Hub выполняйте из `/opt/looq` от имени учётной записи службы `looq`, чтобы Hub нашёл `.env`, а база и резервные копии остались во владении `looq`:

```bash
cd /opt/looq
sudo -u looq node looq-hub.mjs create-admin you@example.com
sudo -u looq node looq-hub.mjs backup
sudo -u looq node looq-hub.mjs restore <id>
sudo -u looq node looq-hub.mjs host add <name>
sudo -u looq node looq-hub.mjs --help
```

## Сборка образов из исходников

Если нужно собрать образы локально без GHCR (потребуются Docker и [just](https://just.systems)):

```bash
just build
```

Собрать переносимый пакет Hub локально: `node scripts/build-bundle.mjs` → `dist/looq-hub.tar.gz`.

Для доставки локально собранных образов на сервер используется `just deploy <ssh-хост>` или `docker save` / `docker load`.

## Дальше

- **Обслуживание, локальные и внешние бэкапы, обновление:** [OPERATIONS.ru.md](OPERATIONS.ru.md)
- **Свои плагины, табличные отчёты и встроенные плагины:** [PLUGINS.ru.md](PLUGINS.ru.md)
