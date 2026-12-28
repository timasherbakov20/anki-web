# Карта — offline-first карточки и интервальные повторения

Веб-приложение (PWA) в духе Anki для iPhone (iOS Safari) и компьютера. Работает полностью без собственного бэкенда: коллекция хранится в **IndexedDB**, опциональная синхронизация идёт напрямую через GitHub API в ваш приватный репозиторий данных, а публичные колоды читаются из статического `index.json` без токена.

## Публикация на GitHub Pages

1. Создайте репозиторий на GitHub и отправьте код в ветку `main`.
2. Откройте **Settings → Pages** и в разделе **Build and deployment → Source** выберите **GitHub Actions**.
3. Workflow `.github/workflows/deploy.yml` использует **Bun** (`bun.lock`), автоматически проверяет типы (`bun run lint`), собирает `./dist` и публикует сайт.
4. Все пути в сборке относительные (`base: './'`), роутинг работает через hash (`#/decks`, `#/library`, `#/study/:deckId`), поэтому обновление страницы не вызывает 404.

## Подключение синхронизации (`anki-data`)

1. Создайте **отдельный приватный** репозиторий (например, `anki-data`) с веткой `main`.
2. Создайте **Fine-grained Personal Access Token** (GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens):
   - **Repository access:** Only select repositories → выберите `anki-data`.
   - **Permissions → Repository permissions → Contents:** Read and write.
3. В приложении откройте **Настройки → Синхронизация с GitHub**, укажите владельца, имя репозитория, ветку и токен.
4. Токен хранится **только локально в IndexedDB** и никогда не попадает в экспорт JSON, URL или код.

## Установка на iPhone (iOS Safari)

1. Откройте опубликованный сайт в **Safari**.
2. Нажмите кнопку **«Поделиться»** в нижней панели.
3. Выберите **«На экран “Домой”»** и подтвердите **«Добавить»**.
4. Запускайте «Карту» с иконки на рабочем столе — она работает в полноэкранном режиме и офлайн.

## Безопасное обновление PWA

Service Worker использует режим `prompt` и **не перезагружает** приложение посреди повторения карточек. Когда выйдет новая версия, вне экрана изучения появится аккуратная плашка «Доступна новая версия — обновить». Проверить версию и наличие обновлений вручную можно в разделе **Настройки → О приложении**.

## Публичная библиотека (`library/index.json`)

В приложении уже встроен демонстрационный каталог `./library/index.json` с двумя колодами (`en-travel`, `web-basics`). Вы можете опубликовать свой публичный репозиторий / GitHub Pages с таким же форматом и добавить его URL (`https://...`) в **Настройки → Источники публичной библиотеки** — токен (PAT) для него не нужен.

### Формат `index.json`

```json
{
  "schemaVersion": 1,
  "libraryId": "my-public-library",
  "title": "Моя библиотека",
  "description": "Подборка готовых колод",
  "updatedAt": 1735300000000,
  "decks": [
    {
      "id": "spanish-a1",
      "title": "Испанский A1",
      "description": "Базовые слова и фразы",
      "language": "ES / RU",
      "version": "1.0.0",
      "cardCount": 40,
      "noteCount": 20,
      "hasAudio": false,
      "deckUrl": "./decks/spanish-a1.json",
      "tags": ["испанский", "a1"]
    }
  ]
}
```

### Формат файла колоды (`decks/spanish-a1.json`)

```json
{
  "schemaVersion": 1,
  "libraryId": "my-public-library",
  "deckId": "spanish-a1",
  "version": "1.0.0",
  "title": "Испанский A1",
  "description": "Базовые слова и фразы",
  "hasAudio": false,
  "notes": [
    {
      "remoteId": "es-1",
      "noteTypeId": "nt-basic-reversed",
      "fields": {
        "Front": "hola",
        "Back": "привет",
        "Example": "¡Hola! ¿Cómo estás?"
      },
      "tags": ["база"]
    }
  ]
}
```

При добавлении в режиме **«Подписка»** сохраняются `libraryId`, `remoteDeckId` и `remoteVersion`, а заметки связываются по `remoteId`. Когда вы увеличиваете `version` в `index.json` и файле колоды, пользователи могут обновить контент и получить новые карточки **без сброса прогресса (`CardState`) и истории повторений (`revlog`)**.

Необязательный массив `media` в файле колоды позволяет ссылаться на публичные аудиофайлы/изображения с SHA-256 — при установке они кэшируются в локальный IndexedDB (и при подключённой синхронизации ставятся в очередь `media_queue`).

## Локальные команды

```bash
bun install
bun run dev      # локальная разработка
bun run lint     # проверка типов TypeScript
bun run build    # продакшн-сборка в ./dist
npx --yes tsx --test src/core/**/*.test.ts
```
