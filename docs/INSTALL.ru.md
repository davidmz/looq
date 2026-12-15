# Установка Looq

[English](INSTALL.md) · **Русский**

Hub состоит из двух контейнеров:

- `ghcr.io/davidmz/looq-server` — API, фоновые задачи и база SQLite;
- `ghcr.io/davidmz/looq-web` — веб-интерфейс и встроенные пакеты агента (`/agent/`).

По умолчанию Hub работает **за внешним обратным прокси** на хосте (Caddy, nginx, Traefik и т. д.) и слушает только `127.0.0.1:3000` (API) и `127.0.0.1:8080` (веб). Если на сервере нет своего прокси, используйте готовый `compose.tls.yml` — тогда `looq-web` сам займёт порты 80 и 443 и получит сертификат Let's Encrypt.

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

## Сборка образов из исходников

Если нужно собрать образы локально без GHCR (потребуются Docker и [just](https://just.systems)):

```bash
just build
```

Для доставки локально собранных образов на сервер используется `just deploy <ssh-хост>` или `docker save` / `docker load`.

## Дальше

- **Обслуживание, локальные и внешние бэкапы, обновление:** [OPERATIONS.ru.md](OPERATIONS.ru.md)
- **Свои плагины, табличные отчёты и встроенные плагины:** [PLUGINS.ru.md](PLUGINS.ru.md)
