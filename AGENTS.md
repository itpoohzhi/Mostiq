# AGENTS.md — правила проекта Mostiq (`Most + IQ` / «Мостик»)

> **Общий канон (читать первым):** перед любой работой обязательно прочитай и соблюдай общий глобальный канон **`~/Мой диск/Context/AGENTS.md`** целиком (если в контексте нет маркера `<!-- КАНОН-КОНЕЦ -->`, дочитай файл до первого действия).
> Этот файл не дублирует общий канон, а задаёт стек, команды проверок, подключаемые политики и жёсткие инварианты проекта `Mostiq`. Контекст архитектуры, замеров и плана переноса — в `./HANDOFF.md`.

## 1. О проекте и стек

- **Репозиторий:** основной `https://gl.eye.sbdv.ru/gigawebaccess/mostiq`, зеркало `https://github.com/itpoohzhi/Mostiq` · **Базовая ветка:** `main` (не `dev`).
- **Назначение:** десктопный AI-native клиент для корпоративного Mattermost на macOS.
- **Стек:**
  - **Desktop Shell:** Electron 39 (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`).
  - **UI:** React 19 + TypeScript + Vite 6 + CSS + `@tanstack/react-virtual`.
  - **Headless Core (`mostiq-core` / `mm-core`):** Node.js 26 + встроенный нативный `node:sqlite` (`WAL` + `FTS5 trigram`), запускается и автономно, и из Electron `main` (`ELECTRON_RUN_AS_NODE=1`).
  - **Агентный слой:** loopback HTTP/SSE + CLI + MCP (`stdio`).

## 2. Стек-профиль и проектные политики

- **Скиллы разработки (`ai-sdlc`):**
  - Универсальный контур ролей: `~/Мой диск/skils/ai-sdlc/SKILL.md` и `~/Мой диск/skils/ai-sdlc/universal/`.
  - Стек-профиль проекта (`typescript-electron-node`): `~/Мой диск/skils/ai-sdlc/typescript/aisdlc-electron-node/SKILL.md` (единый профиль для Electron 39, React 19 + Vite 6 + `@tanstack/react-virtual` и Node.js 26 `node:sqlite` + CLI + `stdio` MCP; справочники `references/{electron-security,node26-sqlite-mcp,react19-vite-ui,testing-gates}.md`).
  - **Доменный UX-скилл проекта (читать обязательно перед любой UI/Core-задачей):** `./.agents/skills/mostiq-domain-ux/SKILL.md` (`mostiq-domain-ux`).
  - Манифест стеков, маршрутизации путей и гейтов (SSOT): `./.ai-sdlc.json` (`ai-sdlc-project/v1`, инстансы `node-core` для `packages/**` и `desktop-app` для `apps/desktop/**`).
- **Удалённые фичефлаги (`GigaRC` / `dynamic_config` / `FEATURE_FLAG_PROVIDER`): `N/A`** — локальное десктопное приложение `Mostiq` не использует GigaRC и удалённые фичефлаги; соответствующая проверка в разработке и ревью не применяется.
- **Корпоративные контуры (`Jira EYE-*`, `Outline doc.eye.salute.ru`, Python-стек `aisdlc-gcge` / `ruff` / `basedpyright` / `pytest`): `N/A`** для кода `Mostiq`.

## 3. Проверки и сборка (`Full Suite Gate` / `CI Parity`)

Все проверки перед ревью, коммитом и MR прогонять полностью:

- **Резолвер харнесса:** `python3 "$HOME/Мой диск/skils/ai-sdlc/universal/scripts/stack_resolver.py" --repo . --resolve --format json`
- **Синтаксис JS/ESM:** `node --check` (и `node_check_runner.py` → `node-check-json`)
- **Тесты ядра (Node.js 26):** `node --test --test-reporter=tap packages/*/test/*.test.js` (`node-test-tap`)
- **Тесты Desktop UI и security/IPC:** `npm --prefix apps/desktop run test` (`vitest run --reporter=json`)
- **Типизация и сборка UI:** `npm --prefix apps/desktop run build` (`tsc --noEmit --listFiles && vite build`)
- **Гидратация и аудит зависимостей (`OPEN-09(S)`):** установка строго с `--ignore-scripts` (`npm ci --ignore-scripts`), smoke-проверка `npm ls --json` (без `node -e`), аудит `npm audit --ignore-scripts --omit=dev --json` (после появления `package-lock.json`)
- **Границы кода:** `file-loc-only` (`head_loc <= 300`, маркер `PASS(DEGRADED: NO_AST)`) и `T-ISO-I1` (`mutation_ast: "N/A"`).
- **Песочница и ветки:** базовая ветка `main` (при инициализации песочницы на GitHub-репо без `origin/dev` использовать `--allow-non-dev-base`); рабочие ветки — `<type>/no-ticket-<kebab>`; прямые коммиты в `main` запрещены.
- **Стиль:** идентификаторы/API/типы — на английском; комментарии, документация и описания коммитов — на русском (`[agent]`/`[assisted]`/`[manual]` + Conventional Commits).

## 4. Жёсткие инварианты проекта

1. **Политика доступа к корпоративному Mattermost (`https://mm.sberdevices.ru`):**
   - Чтение разрешено без ограничений; отправка сообщений в MM (`POST /api/v4/posts`) — только по явному согласованию (явное подтверждение пользователя через Electron Main IPC HMAC + одноразовый confirm_token, без автоотправки и скрытых write-запросов).
   - Секреты и токены (`MMAUTHTOKEN`, `session-token`, `MM_SEND_IPC_SECRET`) запрещены в git, логах и снапшотах.
2. **Никакой записи в Google Drive (`~/Мой диск/...`):**
   - Архив `~/Мой диск/Работа/Sber/knowledge-base/mattermost/index.sqlite3` открывается строго `read-only`.
   - Рабочие SQLite/WAL, индексы, кэши, логи, токены и `node_modules` хранятся только на локальном APFS (`~/work/mm-client-data/mostiq/` или `MM_CLIENT_DATA_DIR`).
3. **Agent-First граница:**
   - GUI не является источником правды; агенты никогда не парсят GUI.
   - SQLite, поиск, антишум и логика триажа остаются в автономном headless-ядре (`mostiq-core`), доступном по loopback HTTP/SSE, CLI и MCP даже при закрытом окне Electron.
4. **Безопасность Electron:**
   - Сохранять `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, фильтрацию `onBeforeRequest` (только loopback), валидацию IPC в `preload`/`security.mjs` и тихие неактивируемые тосты (`BrowserWindow.showInactive()`).
5. **UX-инварианты:**
   - Флаг `title_locked` защищает ручной заголовок треда от перезаписи фоновой LLM.
   - 4-уровневый мьют (`thread > user_in_channel > user_global > channel`) всегда поддерживает `Explain` и `dry-run Replay`.
   - Визуальные правки (теги, бейджи, отступы, цвета) должны оставаться простыми правками стандартного CSS в 1–3 строки с быстрой пересборкой.
   - **Стратегия притягивания к углам (Corner Anchoring):** при вёрстке карточек, строк списка, шапок сообщений и футеров элементы распределяются по краям и углам контейнера, а не сбиваются в одну сторону (левый верх — заголовок/основной текст, правый верх — меню `...`, левый низ — статус/источник/тогглы, правый низ — дата, время и счётчик сообщений/непрочитанных).
   - **Анти-кнопочный принцип (Minimal Chrome):** не добавлять кнопки-пилюли там, где должен быть кликабельный текст/иконка/`...`-меню (`header.topbar button` = `0`, канал в ленте — кликабельной надписью, заголовок треда в Паспорте — не кнопка, действия карточек — в `...`).
   - **Сквозная проверка поверхностей (Cross-Surface Parity):** любой фикс («Ответить», аватарки, маркдаун/`:emoji:`, теги/`@mentions`, авто-скролл, сброс unread) обязан проверяться и работать на всех поверхностях сразу (`GlobalFeedView`, `ChannelFeedPanel`, `ThreadOrContext`/`ThreadView`, `ThreadRow`/`TopicRow`, `PassportPanel`, системные тосты).
   - **Реальное состояние при старте (No Hardcoded Defaults):** никаких хардкодных `'offline'` / `'Личная переписка'` / пустых аватарок — при монтировании UI загружает статус/данные из `mostiq-core`, скроллит DM/ленту к последнему сообщению и сбрасывает unread при возврате.
   - **Наблюдаемый визуальный эффект настроек:** любая настройка внешнего вида (хвостики, компактный/карточка, пастельные фоны, шрифт тостов) обязана менять реальный CSS/DOM-класс и иметь регрессионный тест.
   - **`BRAND-NO-ULTRA` (храповик брендинга):** слово и логотип `ULTRA` запрещены в брендинге TopBar. TopBar содержит только текст `GIGA MostIQ МостИк`, без иконки. Заголовок окна строго `GIGA MostIQ — МостИк`. macOS Dock-иконка `apps/desktop/electron/assets/app-icon.png` сохраняется (`512x512 RGBA`, стиль Mattermost с диагональной лентой «Гига Мост»); PNG-сигнатура, IHDR, sha256 и deny-list legacy-хешей проверяются в `scripts/lib/brand-invariants.mjs`, регрессия — `apps/desktop/electron/test/app-icon.test.mjs`.
   - **R-BRAND-01:** `TopBar.tsx` не содержит `<img`, `topbar-logo`, `giga-mostiq-logo`, `.png`; файл `apps/desktop/src/assets/giga-mostiq-logo.png` не существует.
   - **R-BRAND-02:** `app-icon.png`: PNG-сигнатура, IHDR 512×512, colorType=6 (RGBA), утверждённый sha256 и запрет legacy-хешей.
   - **R-BRAND-03:** заголовок окна строго `GIGA MostIQ — МостИк` (U+2014, заглавная И): `index.html`, `windows.mjs`, `displayBrand.ts`; `main.tsx` устанавливает `document.title = DISPLAY_WINDOW_TITLE`.
   - **R-IDX-01:** `done_channels` учитывает только `phase='complete'`; в `posts_fts` нет дублей (`rowid = posts.seq`, `fts_rows == posts_count`).
   - **R-IDX-02:** не более одного живого Worker индексатора; `node:sqlite` импортируется только в `indexer-bg-worker.js`, в `indexer-worker.js` запрещён.
   - **R-SEARCH-01:** `/search` не блокируется LLM (`llm=0` мгновенно); `llm_status` ∈ {off,ok,fallback,disabled,skipped}; при fallback/disabled есть `llm_error.code`.
   - **R-UI-01:** `header.topbar button === 0`, включая `IndexerPill`.
   - **Храповик регрессий (Bug-to-Invariant Ratchet):** каждый повторный баг от владельца закрепляется в `AGENTS.md`, `scripts/check-invariants.mjs` и регрессионных тестах.

### UX-v19: храповик регрессий

- **R-TOAST-01:** заголовок тоста до двух строк; канал и тред на отдельных строках, hit-test совпадает с геометрией CSS, цвета только через токены.
- **R-NAV-01:** семь вкладок: Лента, Каналы, Треды, @Упоминания, Активные, ToDo, Поиск (`threads,mentions,active,todo`, alias `pinned -> todo`); старт и миграция старых вкладок → mentions; topbar без button.
- **R-UNREAD-01:** локальное прочтение обнуляет счётчики всех поверхностей; старый sync/CRT/SSE не воскрешает unread до нового сообщения.
- **R-CRT-01:** стартовый режим all_threads; source=local|crt и crt_tab сохраняют фильтр и выбранный тред.
- **R-SEARCH-LLM-01:** FTS доступен сразу; LLM ищет по локальной БД, причины привязаны к результатам; fallback честно сохраняет FTS.
- **R-FEED-JUMP-01:** вне актуального края ленты виден переход «К новым» даже без новых событий; учитываются mount, resize и частичное окно истории.
- **R-COMPOSER-01:** панель форматирования минимум 40px, инструменты минимум 36×36px; цвета только через токены.

### UX-v20: храповик регрессий

- **R-AVATAR-BOT-01:** проекции inbox/CRT/канала сохраняют актора, is_bot/from_webhook/override_icon_url; вебхук очищает author_id; списки не запрашивают фото владельца вебхука, human DM сохраняет собеседника.
- **R-SEARCH-TRIGGER-01:** FTS запускается отдельно от LLM; LLM только после простоя или Enter, без повторов нормализованного запроса и во время IME; устаревшие запросы отменяются.
- **R-RIGHT-UNIFIED-01:** правая панель объединяет Суть и чат, без вкладок и дублей контекста шапки.
- **R-HEADER-2LINE-01:** заголовок треда до двух строк с полным title; контекст в шапке; компактное состояние при прокрутке.
- **R-NO-LLM-01:** недоступность LLM синхронно отключает поиск, Суть и чат; одна ссылка настройки, без повторных баннеров.
- **R-FEED-EXCLUDE-01:** include сохраняет OR-группу; исключения каналов/авторов приоритетны в SQL и SSE; миграция сохранённых фильтров без потери include.
- **R-NO-LOAD-BTN-01:** списки тредов и ленты подгружаются пассивно; кнопки ручной загрузки отсутствуют, in-flight guard исключает дубли.

### UX-v21: храповик регрессий

- **R-FEED-ASC-01:** ленты идут по возрастанию времени, новые сообщения внизу.
- **R-TODO-01:** ToDo сохраняет задачи и навигацию; pinned мигрирует в todo.
- **R-MAC-APP-01:** автономная .app содержит unpacked Core; обновления проверяют SHA-256, подпись, идентификатор и версию; при сбое откат.
- **R-SEARCH-SEMANTIC-01:** семантический поиск использует embeddings; FTS доступен при отказе модели.

### UX-v22: храповик регрессий

- **R-PIN-01:** закрепление сообщений и навигация ToDo (строго без счётчика `ToDo1`) работают детерминированно; события `pins.changed` тихо обновляют список без дублей.
- **R-MENU-RU-01:** системное меню macOS (`menu.mjs`) полностью на русском (`Giga MostIQ`, `Правка`, `Окно`), без англоязычных ролей (`editMenu`, `windowMenu`, `services`, `appMenu`) и английских подписей.
- **R-CUSTOM-MENU-01:** пользовательские меню хранятся в `dataDir/custom-menus.json` (`0o600`, атомарная запись с mutex, защита от симлинков и перезаписи повреждённого файла), URL строго `http:`/`https:`, изменения применяются к `Menu` без перезапуска.
- **R-NAV-RAIL-01:** левая панель всегда отображается на всех 7 вкладках (включая Ленту и Поиск), сохраняя активный список без утечки состояния и с защитой от гонок запросов.
- **R-UPDATER-01:** автообновление обходит env-прокси прямым `https.Agent`, использует полный корпоративный CA-пул, различает `404` без токена как `needs_token`, проверяет редиректы в пределах origin/path без утечки токена, скрывает тихий `network_offline` при автопроверке и использует абсолютные пути `/usr/bin/{ditto,codesign,xattr}`.
