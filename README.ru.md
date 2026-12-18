<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="graphics/looq-logo-on-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="graphics/looq-logo-on-white.svg">
    <img alt="Looq" src="graphics/looq-logo-on-white.svg" height="48">
  </picture>
</p>

# Looq

[English](README.md) · **Русский**

**Looq** — self-hosted push-система мониторинга серверов и домашних машин.

Агент на каждой машине собирает системные метрики и запускает плагины, а затем отправляет данные в Hub по HTTPS. Входящих портов на мониторируемых машинах открывать не нужно. Hub хранит историю в SQLite, строит графики, отслеживает пороги и отправляет уведомления.

## Возможности

- **Встроенные метрики без настройки:** CPU, load average, память, swap, место на дисках, дисковый I/O, сетевой трафик и ошибки, uptime.
- **Простые плагины:** любой исполняемый файл, который печатает метрики в текстовом формате в stdout. В пакеты входят плагины для контейнеров Docker, HTTP-метрик, обновлений APT/APK и отслеживания перезагрузки.
- **Табличные отчёты:** помимо графиков плагины могут отдавать структурированные таблицы со статусами (например, список доступных обновлений безопасности).
- **Пороги и уведомления:** настройка порогов в плагине или в интерфейсе Hub, защита от дребезга, уведомления в Telegram и по почте (SMTP), временные заглушки.
- **Пользователи и доступ:** роли, группы машин, разграничение доступа по машинам и категориям графиков.
- **Простое развёртывание:** запуск Hub и веб-интерфейса через Docker Compose на Linux (`amd64`/`arm64`) или переносимый пакет `looq-hub.tar.gz` для Node.js 24+ на Linux, FreeBSD, macOS и Windows без Docker; русский и английский языки, светлая и тёмная темы.

## Поддерживаемые платформы

| Компонент | Платформы | Примечания |
|---|---|---|
| Hub (`server` + `web`) | Linux (`amd64`, `arm64`) с Docker Compose 2.20+; Linux, FreeBSD, macOS, Windows с Node.js 24+ | Docker Compose или переносимый пакет `looq-hub.tar.gz`; пакет не требует Docker |
| Go-агент (`looq-agent`) | Linux (`amd64`, `arm64`), FreeBSD (`amd64`), Windows (`amd64`) | Статический бинарник; пакеты `.deb` для Debian/Ubuntu, `.apk` для OpenWrt 25.12+ |
| Shell-агент (`looq-agent.sh`) | Linux, FreeBSD | Для старых и неподдерживаемых систем без Go-бинарника, только стандартные утилиты и `curl` |

## Быстрый старт

- **Установка Hub и подключение машин:** [docs/INSTALL.ru.md](docs/INSTALL.ru.md)
- **Локальный запуск для разработки:** `just dev` (поднимает Hub, веб-клиент и локального агента в `.dev/`; подробнее в [server/README.md](server/README.md), [web/README.md](web/README.md) и [agent/README.md](agent/README.md))

## Документация

- [Установка и первый запуск](docs/INSTALL.ru.md)
- [Эксплуатация: бэкапы, обновление, хранение](docs/OPERATIONS.ru.md)
- [Мониторинг, пороги и права доступа](docs/MONITORING.ru.md)
- [Плагины и табличные отчёты](docs/PLUGINS.ru.md)
- [API Hub и протокол агента](docs/API.ru.md) ([OpenAPI-схема](server/openapi.json))
- [Агент: сборка, запуск и отладка](agent/README.md)
- [Разработка и проверки](CONTRIBUTING.ru.md)

## Лицензия и сторонние данные

- Исходный код распространяется под лицензией [MIT](LICENSE).
- Определение страны по IP использует [DB-IP Country Lite](https://db-ip.com) (CC BY 4.0).
