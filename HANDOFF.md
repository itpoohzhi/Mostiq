# HANDOFF — Mostiq (`Most + IQ` / «Мостик»)

> **Репозиторий:** `https://github.com/itpoohzhi/Mostiq`
> **Локальная рабочая директория:** `/Users/aazhiry1/work/Mostiq`
> **Дата хендова:** 2026-11-28
> **Статус:** Название выбрано (`Mostiq`), целевой стек утверждён панелью аналитиков (`Electron + React 19 + TS + CSS` поверх локального headless-ядра `Node 26 + node:sqlite WAL + FTS5`), рабочий PoC проверен на полном корпусе **416 239 постов**. Следующий этап — перенос и развитие в этом репозитории.

---

## 1. О проекте и названии

**`Mostiq`** (`Most + IQ`, в русской речи — **«Мостик»**) — десктопный AI-native клиент для корпоративного Mattermost на macOS, заменяющий штатный клиент:
- по-английски — формула **`Most + IQ`** (Mattermost + интеллект фоновой LLM и ИИ-агентов);
- по-русски — **капитанский мостик** (визуальный обзор всей картины тредов с первого взгляда) и **мост** между перепиской, человеком и внешними агентами (`MCP` / `CLI` / `REST`).

---

## 2. Все требования владельца (обязательные ориентиры)

### А. Главный фокус разработки и развития
1. **Качество генерации кода ИИ-агентами (КРИТИЧНО):** разработка ведётся в основном через coding-агентов, поэтому стек выбран так, чтобы модели писали код максимально точно, типизированно и с минимальным трением (`TypeScript + React + CSS` на всех слоях).
2. **Лёгкость мелких визуальных доработок «как с CSS» (КРИТИЧНО):** подкраска тегов, бейджи статусов, отступы, скругления, ховеры должны правиться в 1–3 строки стандартного CSS/Tailwind с пересборкой за доли секунды.

### Б. Продуктовые и UX-требования
3. **Настоящее десктопное приложение в стиле мессенджера (Slack / Telegram Desktop):** быстрое, отзывчивое, удобное — не консольное и не «сухая служебная программа».
4. **Визуальное ориентирование № 1 (Zero-Context Reading):**
   - у пользователя открыто множество чатов, перечитывать контекст некогда — при взгляде на список и тред сразу понятно **что за тред**, **в каком канале**, **ключевые боли**;
   - **Sticky Thread Passport** (не скроллится из вида): AI-заголовок (с **защитным замком `title_locked`** от перезаписи фоновым LLM), суть/боли, статус триажа, кнопки действий;
   - **Живая чат-лента вместо «сплошняка»:** свои ответы (`Вы ✓✓`) прижаты **справа** (синий пузырь), чужие — **слева**; в списке тредов сразу видны статусы **`✓ Вы ответили`** / **`⏳ Ждёт ответа`** и превью `Вы: ...`;
   - **Burst Coalescing:** склейка серий сообщений одного автора («пишет по одной букве») с раскрытием в 1 клик; чистый UI без пустых заглушек.
5. **Отличный поиск и Agent-First:**
   - быстрый полнотекстовый/подстрочный поиск по всей истории (взамен плохого поиска Mattermost);
   - **Agent-First:** GUI не является источником правды, **агенты никогда не парсят GUI** — работают через локальное headless-ядро (loopback HTTP/SSE, CLI, **MCP-сервер**);
   - фоновая/плагинная LLM поверх локального индекса (разметка паспортов, агентный поиск).
6. **Широкая настраиваемость и антишум:**
   - **4-уровневый мьют:** тред → человек в канале → человек глобально → канал (приоритет: `thread > user_in_channel > user_global > channel`) + `Explain` и `dry-run Replay`;
   - уведомления **без звука**, но со **всплывашками** (неактивируемые toast-окна `BrowserWindow.showInactive()`), дебаунс всплывашек от серий сообщений;
   - вкладки триажа (`Нужен ответ`, `@Упоминания`, `Активные`, `Закреплённые`, `Замьюченные`), палитра `⌘K`.

---

## 3. Решение панели аналитиков и утверждённый стек

Сравнение трёх живых PoC (`poc-qt` PySide6/Widgets, `poc-tauri` Rust+WKWebView, `poc-electron` Electron+React+TS) панелью аналитиков (`QUORUM_FULL`) дало итоговый рейтинг:
- **1 место — `poc-electron`: `8.70 / 10.00`** *(принят в разработку)*
- **2 место — `poc-tauri`: `7.49 / 10.00`** *(резервный fallback на случай, если бы Electron не укладывался в память/энергию; сохраняет весь React/TS/CSS UI)*
- **3 место — `poc-qt`: `5.16 / 10.00`** *(отклонён из-за потолка QSS и стоимости UI-эволюции)*

**Целевой стек `Mostiq`:**
- **Desktop Shell:** Electron 39 (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, блокировка внешних запросов из renderer).
- **UI:** React 19 + TypeScript + Vite 6 + CSS + `@tanstack/react-virtual`.
- **Headless Core (`mm-core` → `mostiq-core`):** Node.js v26.13.0 (встроенный нативный `node:sqlite`, WAL + `FTS5 trigram`) в отдельном процессе (запускается и автономно, и из Electron `main` с `ELECTRON_RUN_AS_NODE=1`).
- **Агентный слой:** REST + SSE на loopback + CLI + MCP (`@modelcontextprotocol/sdk` / stdio).

---

## 4. Что уже сделано и где лежит рабочий референс

Перед созданием репозитория `Mostiq` вся архитектура была собрана, отлажена и проверена на реальном архиве в **`/Users/aazhiry1/work/mm-poc-electron`** (ветка `feature/LOCAL-poc-electron`):

### Готовые модули в `/Users/aazhiry1/work/mm-poc-electron`
- **Ядро (`packages/mm-core/src/`):**
  - `schema.js`, `db.js` (SQLite WAL, `synchronous = NORMAL`, `temp_store = MEMORY`, `cache_size = -16384`), `paths.js` (жёсткий запрет записи в Google Drive);
  - `ingest.js`, `sources.js`, `normalize.js` — включая **`ingestSnapshotFast`**, который стримингово батчами по 5 000 строк импортирует `index.sqlite3` strictly read-only, автоопределяет `me_user_id` и резолвит DM-каналы;
  - `inbox.js`, `api.js`, `server.js` — `buildInbox` (возвращает `last_is_me`, пропускает тяжёлые `burstSummaries` при >500 тредах), курсорное окно `threadView` (`limit=200`, `before_seq`, `has_more_before`, `oldest_seq`, `posts_count`);
  - `search.js` — `FTS5 trigram` (с единым `JOIN posts` и без `likeRows`-фуллскана на пустой выдаче FTS5);
  - `anti-noise.js`, `bursts.js`, `notifications.js`, `passport.js`, `triage.js`, `llm.js`, `mm-ro.js`.
- **CLI и MCP:** `packages/mm-cli`, `packages/mm-mcp`.
- **Desktop (`apps/desktop/`):**
  - `electron/main.mjs`, `electron/core-process.mjs`, `electron/preload.cjs`, `electron/security.mjs` (`setSpellCheckerEnabled(false)`, `backgroundThrottling: true`, пул тихих non-activating тостов `showInactive()`);
  - `src/App.tsx`, `src/api.ts`, `src/styles.css` (чат-баблы справа/слева, статус-плашки, sliding window до 1 500 постов в состоянии);
  - `src/components/MessageFeed.tsx` и `src/components/Navigation.tsx` — обе ленты виртуализированы через **`@tanstack/react-virtual`** (`useVirtualizer`, динамический `measureElement`, `React.memo`, безопасный `ResizeObserver` fallback для JSDOM в тестах);
  - `src/components/ThreadPassport.tsx`, `SearchDialog.tsx`, `AntiNoiseModal.tsx`.
- **Тесты и сборка в `mm-poc-electron` (все зелёные на 2026-11-28):**
  - `node --test packages/mm-core/test/*.test.js` → **52/52 passed**
  - `npm --prefix apps/desktop run test` (`vitest run`) → **19/19 passed** (включая security/IPC тесты)
  - `npm --prefix apps/desktop run build` (`tsc --noEmit && vite build`) → **432 ms**

### Подтверждённые замеры на реальных 416 239 постах
Тестовая локальная БД уже развёрнута в `/Users/aazhiry1/work/mm-client-data/poc-electron-416k/` (`416 239` постов, `88 914` тредов, `6 495` пользователей, `88` каналов, `me_user_id = q45hr9wu63rx3cx7drgocubmch` — Алексей Жиряков):
- **Импорт `ingestSnapshotFast`:** **29.9 с** на весь архив 416k + построение `FTS5 trigram`.
- **Поиск `FTS5` на 416 239 постах:** `p50 = 5.57 мс`, `p95 = 12.99 мс` (при снятии ограничения `max * 5` → `max * 2` и batch-получении заголовков легко уйдёт `< 10 мс`); `INBOX 120` = **10.72 мс**; окно самого длинного треда (`1 445` постов) = **1.36 мс**.
- **Живой soak-прогон Electron (`120` переключений тредов + скролл 1 445-постного треда с окном 794/1445 + поиски + 30 с idle):**
  - Холодный старт: **~625–735 мс**;
  - DOM на 1 445-постном треде (`scrollHeight: 55 786 px`): всего **23–24 строки `.feed-row`** (**276 DOM-нод** всего), `jsHeapUsed`: **3.7–4.9 МБ**;
  - Физический `footprint` (macOS): пик **704.8 МБ** при скролле, плато `673.6–679.9 МБ`, в idle через 30 с — **239.6 МБ** (`mm-core` = **47.4 МБ** ровно, `Renderer` = **53.1 МБ**, `GPU` = **67.3 МБ**);
  - `ps RSS`: пик **644.1 МБ** (ниже kill-порога 1 024 МБ);
  - Энергия / CPU в idle (30 с): **0.1% CPU**.

### Прочие референсы и артефакты (не обязательны, но полезны для контекста)
- Незатронутый источник архива переписки: `~/Мой диск/Работа/Sber/knowledge-base/mattermost/index.sqlite3` (878 МБ, **strictly read-only**).
- Инкрементальный живой сборщик переписки: `~/.local/share/mm-index/` (обновляет JSONL каждые 5 мин) и данные в `~/work/mm-index/` (проверить наличие).
- Альтернативные PoC (оставлены на диске для сравнения): `/Users/aazhiry1/work/mm-poc-tauri`, `/Users/aazhiry1/work/mm-poc-qt`.
- Документы панели аналитиков (матрица выбора стека): `/private/tmp/cel-runs/mm-poc-stack-matrix/analyst/consolidated-rca-decision.md`.
- Документы панели нейминга: `/private/tmp/cel-runs/mm-project-naming-v2/panel/ranked-20-names-v2.md`.
- Примечание по macOS Electron `node_modules/electron/dist`: если `npm install` не распаковал бинарник Electron из-за `allowScripts`, в `/Users/aazhiry1/work/mm-poc-electron/node_modules/electron/dist` уже лежит рабочий `Electron.app` v39.8.9 + `path.txt`.

---

## 5. Жёсткие инварианты и ограничения окружения

1. **Строго Read-Only к корпоративному Mattermost (`https://mm.sberdevices.ru`):**
   - На текущем этапе клиент ничего не отправляет в корпоративный Mattermost (в `mm-core` нет write-эндпоинтов к MM API; ответы/действия — только в локальную БД либо открытие ссылки в браузере при явном действии пользователя, если будет добавлено).
   - Никаких секретов/токенов (`MMAUTHTOKEN`, `session-token`) в git и в логи.
2. **Google Drive (`~/Мой диск/...`) — только чтение, никогда не писать туда БД/кэши/`node_modules`:**
   - Рабочие SQLite, WAL, логи, токены и конфиги держать в локальном APFS-каталоге (`~/work/mm-client-data/mostiq/` или `MM_CLIENT_DATA_DIR`), как это защищено в `paths.js` и `security.mjs`.
3. **Agent-First граница:**
   - Не переносить SQLite/индекс/логику триажа внутрь Electron `main`: ядро должно оставаться самостоятельным сервисом (`mostiq-core` / `mm-core`), доступным через `mostiq` CLI и MCP даже при закрытом окне GUI.
4. **Безопасность Electron:**
   - Всегда сохранять `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, фильтрацию `onBeforeRequest` (только loopback) и валидацию IPC-вызовов в `preload` / `security.mjs`.

---

## 6. План следующих шагов для продолжения работы в `~/work/Mostiq`

1. **Перенос и ребрендинг базы из `/Users/aazhiry1/work/mm-poc-electron`:**
   - Перенести `packages/mm-core`, `packages/mm-cli`, `packages/mm-mcp`, `apps/desktop`, `package.json` в `/Users/aazhiry1/work/Mostiq`.
   - Выполнить аккуратный ребрендинг имён/UI/CLI на **`Mostiq`** (`@mostiq/core`, `@mostiq/desktop`, CLI `mostiq` / `mq`, `MM_CLIENT_DATA_DIR` дефолт `~/work/mm-client-data/mostiq`, локальная БД и токены, проверить распаковку `Electron.app`).
   - Подготовить стартовый конфиг (`.gitignore`, `README.md`, `LICENSE`) и прогнать все 52+19 тестов.
2. **Подключение живых обновлений (`mm-index` + безопасный RO-адаптер):**
   - Подключить инкрементальную синхронизацию новых сообщений из `~/work/mm-index/` (или JSONL инкрементов `~/.local/share/mm-index/`), чтобы клиент автоматически подхватывал свежие сообщения каждые N секунд/минут и генерировал тихие всплывашки `BrowserWindow.showInactive()`.
   - Проверить переключение на реальной БД `416 239` постов (`ingestSnapshotFast` + инкрементальная дельта).
3. **Реальное фоновое AI-обогащение (`Thread Passport`):**
   - Подключить локальную LLM (LM Studio `http://127.0.0.1:1234/v1` или настраиваемый loopback-endpoint) к очереди обогащения свежих активных тредов: авто-генерация заголовка (с уважением `title_locked = 1`), 1–2 строк сути (`gist`) и списка `pain_points[]`.
4. **UX и производительность следующей итерации:**
   - Дожать FTS5 поиск `p95 < 10 мс` (уменьшить `max * 5` в `search.js` до `max * 2` и делать batch-подзапрос заголовков).
   - Подкраска тегов/статусов, подсветка найденных фрагментов при переходе из `⌘K`, кнопка «Вниз к новым сообщениям», горячие клавиши триажа (`j`/`k`, `e`, `s`, `⌘K`), полноценный конструктор/список правил антишума в `AntiNoiseModal` с `Explain` и `Undo`.
   - Длительный multi-hour soak и проверка `footprint` / энергии на реальной нагрузке.
