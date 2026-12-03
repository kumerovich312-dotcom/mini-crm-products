# Мини-CRM товаров

Next.js 15, обычный PostgreSQL и отдельный Telegram-бот. Supabase не используется.

## Локальный запуск

Требования: Node.js 22+ и Docker.

```powershell
docker compose up -d postgres
npm run db:migrate
npm run dev
```

Откройте `http://127.0.0.1:3000/register` и создайте первую компанию.
Локальная база слушает только `127.0.0.1:55433` (порт меняется переменной
`POSTGRES_PORT`, тогда поправьте и `DATABASE_URL`). Данные PostgreSQL
сохраняются в Docker volume, файлы товаров — в `uploads`.

Описание товара с ИИ в карточке работает, когда в `.env.local` задан
`OPENAI_API_KEY` (после изменения перезапустите приложение). Необязательно:
`AI_TEXT_MODEL` — модель (по умолчанию `gpt-5-mini`), `OPENAI_BASE_URL` — другой
адрес, совместимый с OpenAI, `AI_ENABLED=false` — выключить ИИ, не удаляя ключ.

Telegram-бот:

```powershell
Push-Location apps/telegram-bot
npm run build
npm start
```

## Настройка VPS

Перед публикацией замените тестовый пароль `change-me` одновременно в
`POSTGRES_PASSWORD` и `DATABASE_URL` файла `.env.local`. Укажите абсолютный
`UPLOAD_DIR`, например `/var/lib/mini-crm/uploads`, и публичный HTTPS-адрес
в `PUBLIC_APP_URL`.

Telegram-бот сотрудников — отдельный процесс `apps/telegram-bot` без своей базы:
он спрашивает систему через `/api/internal/telegram`. В `.env.local` системы:
`TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `INTERNAL_API_SECRET` (от 32 случайных
знаков) и при необходимости `OPENAI_API_KEY` (голос и новый товар по фото).
В `apps/telegram-bot/.env` (образец — `apps/telegram-bot/.env.example`):

- тот же `TELEGRAM_BOT_TOKEN` и тот же `INTERNAL_API_SECRET`;
- `CRM_URL=http://127.0.0.1:3000`;
- `BOT_MODE=webhook`, `TELEGRAM_WEBHOOK_SECRET` (от 16 знаков) и
  `TELEGRAM_WEBHOOK_URL` — публичный HTTPS-адрес `/telegram/webhook`.
  Бот сам регистрирует webhook при запуске.

Nginx должен проксировать `/telegram/webhook` на `127.0.0.1:3100`, а
веб-приложение — на `127.0.0.1:3000`. Каталог `UPLOAD_DIR` должен быть
доступен на запись пользователю веб-приложения.

## Production

```powershell
npm ci
npm run db:migrate
npm run build
npm start
```

Схема базы — нумерованные миграции в `postgres/migrations` (`0001_initial.sql`,
`0002_…`). `npm run db:migrate` применяет только новые, каждую в своей транзакции,
и отмечает их в таблице `schema_migrations`; повторный запуск безопасен.
Применённую миграцию не редактируют — изменения схемы идут новым файлом.
Сессии хранятся в PostgreSQL, пароли — только в виде bcrypt-хешей,
а доступ веб-клиента принудительно ограничивается текущей компанией.
Архитектура и этапы развития — в `docs/ARCHITECTURE.md`, правила для разработки — в `AGENTS.md`.
