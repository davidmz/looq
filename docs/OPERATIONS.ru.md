# Эксплуатация Looq Hub

[English](OPERATIONS.md) · **Русский**

Эта страница описывает обслуживание установленного Hub: обновление, локальные и внешние резервные копии, восстановление, сроки хранения данных, настройку почты и Telegram и запуск второго агента на одной машине.

## Обновление и откат

Проще всего обновляться скриптом `update.sh` рядом с `docker-compose.yml`:

```bash
./update.sh           # обновить до последнего релиза на GitHub
./update.sh 0.4.2     # или указать конкретную версию
```

Скрипт делает резервную копию, обновляет теги `looq-server` и `looq-web` в `docker-compose.yml`, скачивает новые образы (при ошибке скачивания возвращает прежний `docker-compose.yml`) и перезапускает стек через `docker compose up -d --wait`. Если используется `compose.tls.yml`, добавьте `COMPOSE_FILE=docker-compose.yml:compose.tls.yml` в `.env`, чтобы `update.sh` подхватывал его автоматически.

Либо вручную:

1. Сделайте резервную копию перед обновлением:

   ```bash
   ./looq backup
   ```

2. Обновите теги `ghcr.io/davidmz/looq-server` и `ghcr.io/davidmz/looq-web` в `docker-compose.yml`, скачайте образы и перезапустите стек:

   ```bash
   docker compose pull
   docker compose up -d --wait
   ```

   *(Если используете встроенный TLS без `COMPOSE_FILE` в `.env`, добавьте `-f docker-compose.yml -f compose.tls.yml`.)*

Миграции базы применяются автоматически при старте. Если открытая в браузере страница старше мажорной версии API сервера, интерфейс предложит обновить вкладку.

**Версии агента.** Агент версионируется отдельно от Hub (`agent/VERSION`). Обновление Hub не требует обновлять агенты на машинах, если в релизе не менялась версия самого агента — когда она меняется, интерфейс Hub помечает машины со старым агентом.

**Откат.** Прежние образы остаются в локальном Docker (`docker image ls ghcr.io/davidmz/looq-server`). Верните старые теги в `docker-compose.yml` и выполните `docker compose up -d`. Миграции идут только вперёд: если новая версия содержала миграцию базы, перед запуском старого образа восстановите резервную копию.

**Переносимый пакет Node.js.** Выполняйте команды от имени учётной записи службы `looq` из `/opt/looq`, чтобы Hub нашёл `.env`, а база и резервные копии остались во владении `looq`. Создайте резервную копию, остановите службу, удалите старую статику и миграции, распакуйте новый пакет и снова запустите службу. Удаление `web/` и `migrations/` перед распаковкой предотвращает использование устаревших хешированных файлов статики и удалённых файлов миграций; `.env`, `agent/` и `LOOQ_DATA_DIR` останутся на месте:

```bash
cd /opt/looq
sudo -u looq node looq-hub.mjs backup
sudo systemctl stop looq
sudo rm -rf /opt/looq/web /opt/looq/migrations
curl -fsSL https://github.com/davidmz/looq/releases/latest/download/looq-hub.tar.gz | sudo tar -xz --no-same-owner --strip-components=1 -C /opt/looq
sudo systemctl start looq
```

## Резервные копии

Сервер автоматически делает копию раз в сутки (`LOOQ_MAINTENANCE_HOUR`, по умолчанию 03:00 UTC) и хранит `LOOQ_BACKUP_KEEP` (7) последних автоматических копий. Ручные копии не удаляются автоматически. Каждая копия проверяется сразу после создания.

Копии лежат на хосте в `/srv/looq/backups` (вне тома `looq-data`). Копия — это каталог со сжатым gzip-файлом `hub.db.gz`, `manifest.json` и результатом проверки (старые несжатые копии с `hub.db` по-прежнему проверяются и восстанавливаются).

```bash
./looq backup         # создать копию сейчас (сервер может работать)
./looq backup list    # список копий
./looq backup verify  # проверить последнюю копию заново
```

Те же действия доступны администратору в интерфейсе: **Система → Резервные копии**.

> Копия содержит хэши паролей и зашифрованный токен бота Telegram; защищайте каталог `/srv/looq/backups` так же, как данные базы. Храните `LOOQ_SECRET_KEY` из `.env` отдельно вместе с копиями.

### Внешние резервные копии (restic + B2 / S3)

Чтобы пережить потерю сервера, можно раз в сутки копировать `/srv/looq` и `.env` в зашифрованный репозиторий `restic` на Backblaze B2 или в любое S3-совместимое хранилище. Готовые файлы уже входят в архив `looq-deploy.tar.gz` (каталог `/opt/looq/offsite/`, в репозитории — [`deploy/offsite/`](../deploy/offsite/)):

- `offsite-backup.sh` — делает снимок `restic`, удаляет снимки старше 30 дней, по воскресеньям запускает `restic prune` и `restic check`, опционально пингует `HC_URL` (healthchecks.io).
- `offsite-backup.service` и `offsite-backup.timer` — запуск ежедневно в 05:00 UTC (через два часа после ночного бэкапа сервера).
- `offsite-backup.env.example` — шаблон `/etc/looq/offsite-backup.env` (включая пример переменных для S3 вместо B2).

Настройка для Backblaze B2:

1. Создайте приватный бакет (например, `looq-offsite`) и включите в Lifecycle Settings хранение прежних версий 30 дней.
2. Создайте ключ без права `deleteFiles` через `b2 CLI` — тогда удаление снимков остаётся обратимым даже при компрометации сервера:

   ```bash
   b2 key create --bucket looq-offsite looq-offsite listBuckets,listFiles,readFiles,writeFiles
   ```

3. Установите `restic` 0.15+, скопируйте `offsite-backup.env.example` в `/etc/looq/offsite-backup.env` (`chmod 600`) и заполните его. Сохраните пароль репозитория и ключ B2 вне сервера.
4. Установите скрипт и юниты systemd от `root` (из каталога установки `/opt/looq`):

   ```bash
   install -m 0755 offsite/offsite-backup.sh /usr/local/bin/looq-offsite-backup
   cp offsite/offsite-backup.service /etc/systemd/system/looq-offsite-backup.service
   cp offsite/offsite-backup.timer /etc/systemd/system/looq-offsite-backup.timer
   systemctl daemon-reload
   set -a && . /etc/looq/offsite-backup.env && set +a && restic init
   systemctl start looq-offsite-backup && journalctl -u looq-offsite-backup -n 30
   systemctl enable --now looq-offsite-backup.timer
   ```

**Восстановление на новом сервере из restic:**

```bash
set -a && . /etc/looq/offsite-backup.env && set +a
restic restore latest --target /
```

Затем положите рядом с `.env` файлы `docker-compose.yml` и `looq`, загрузите образы и восстановите нужную копию по инструкции ниже.

## Восстановление из резервной копии

Восстановление выполняется при остановленном сервере. Команда сначала проверяет копию и при ошибке ничего не меняет; текущую базу она переносит в `/data/pre-restore-<id>/`.

```bash
docker compose stop server
docker compose run --rm --no-deps server looq restore <id>
docker compose start server
```

При установке без Docker остановите службу, выполните `cd /opt/looq && sudo -u looq node looq-hub.mjs restore <id>`, затем снова запустите службу.

При переносе на другую машину:

1. Установите Looq с тем же `LOOQ_SECRET_KEY`.
2. Остановите сервер и скопируйте каталог копии с владельцем `1000:1000`:

   ```bash
   docker compose stop server
   sudo cp -r ./backups/<id> /srv/looq/backups/
   sudo chown -R 1000:1000 /srv/looq/backups/<id>
   docker compose run --rm --no-deps server looq restore <id>
   docker compose start server
   ```

Копию, созданную более новой версией сервера, восстановить нельзя — сначала обновите образ. Убедившись, что данные на месте, удалите отложенную копию:

```bash
docker compose run --rm --no-deps --entrypoint sh server -c "rm -rf /data/pre-restore-*"
```

## Сроки хранения, свёртки и обслуживание БД

Метрики хранятся в SQLite и автоматически сворачиваются по цепочке `сырые замеры → 5 минут → 1 час → 1 сутки`:

| Уровень | Переменная | По умолчанию | Диапазон на графике |
|---|---|---|---|
| Сырые замеры (`samples`) | `LOOQ_RETAIN_RAW_HOURS` | 24 ч | до 3 ч |
| 5 минут (`rollup_5m`) | `LOOQ_RETAIN_5M_DAYS` | 30 дней | до 3.5 суток |
| 1 час (`rollup_1h`) | `LOOQ_RETAIN_1H_DAYS` | 365 дней (1 год) | до 6 недель |
| 1 сутки (`rollup_1d`) | `LOOQ_RETAIN_1D_DAYS` | 0 (бессрочно) | больше 6 недель |

- На длинных диапазонах свёртка заканчивается на последнем закрытом интервале, поэтому самые свежие минуты (или часы на годовом графике) появляются после закрытия интервала.
- Раз в `LOOQ_VACUUM_DAYS` (30) дней ночью сервер запускает `VACUUM` (если на диске достаточно свободного места). На время `VACUUM` приём метрик и изменяющие запросы отвечают `503`; агенты буферизуют данные (до часа) и отправляют их после завершения.
- Для 10 машин × 20 рядов база в установившемся режиме занимает около 650 МБ (~4.5 ГБ с 7 копиями бэкапа).

## Почта и Telegram

- **Почта (SMTP):** задаётся в `.env` переменными `LOOQ_SMTP_URL` и `LOOQ_MAIL_FROM`. Используется для уведомлений, приглашений и сброса пароля. Без SMTP приглашения передаются ссылкой вручную.
- **Telegram:** токен бота администратор задаёт в интерфейсе (**Система → Telegram**). Токен хранится в базе в зашифрованном виде (ключ — `LOOQ_SECRET_KEY`). Если сервер не может обращаться к `api.telegram.org` напрямую, задайте `LOOQ_TELEGRAM_PROXY` в `.env`.

## Второй агент на той же машине

Бизнес-метрики или показатели отдельного сервиса удобно вынести на отдельную «машину» в интерфейсе. Создайте её через **Добавить машину**, но **не** запускайте скрипт установки (он перезапишет токен основного агента). Вместо этого запустите второй экземпляр с отдельным токеном, своим каталогом плагинов и флагом `--no-builtin`:

```bash
sudo install -d -m 0755 /etc/looq/app-plugins
sudo install -m 0640 -g looq /dev/null /etc/looq/app.token   # запишите сюда токен
systemctl cat looq-agent | sed \
  -e 's/^Description=.*/Description=Looq agent (app)/' \
  -e 's|--token-file [^ ]*|--token-file /etc/looq/app.token --plugins /etc/looq/app-plugins --no-builtin|' \
  | sudo tee /etc/systemd/system/looq-agent-app.service
sudo systemctl enable --now looq-agent-app
```

После обновления `.deb`-пакета основной службы перезапустите дополнительный юнит вручную (`sudo systemctl restart looq-agent-app`).
