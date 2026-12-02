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

В `apps/telegram-bot/.env` укажите тот же `DATABASE_URL`, `UPLOAD_DIR`,
`PUBLIC_APP_URL`, а также:

- `TELEGRAM_BOT_TOKEN`;
- `TELEGRAM_WEBHOOK_SECRET`;
- при необходимости `OPENAI_API_KEY` и `AI_ENABLED=true`.

Зарегистрируйте публичный webhook:

```powershell
node scripts/set-telegram-webhook.mjs
```

Nginx должен проксировать `/telegram/webhook` на `127.0.0.1:3100`, а
веб-приложение — на `127.0.0.1:3000`. Каталог `UPLOAD_DIR` должен быть
доступен на запись пользователю обоих процессов.

## Production

```powershell
npm ci
npm run db:migrate
npm run build
npm start
```

Схема находится в `postgres/schema.sql`; повторный запуск миграции безопасен.
Сессии хранятся в PostgreSQL, пароли — только в виде bcrypt-хешей,
а доступ веб-клиента принудительно ограничивается текущей компанией.
