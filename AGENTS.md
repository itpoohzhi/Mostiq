# AGENTS.md — правила проекта Mostiq (`Most + IQ` / «Мостик»)

> **Общий канон (читать первым):** перед любой работой обязательно прочитай и соблюдай общий глобальный канон **`~/Мой диск/Context/AGENTS.md`** целиком (если в контексте нет маркера `<!-- КАНОН-КОНЕЦ -->`, дочитай файл до первого действия).
> Этот файл не дублирует общий канон, а задаёт стек, команды проверок, подключаемые политики и жёсткие инварианты проекта `Mostiq`. Контекст архитектуры, замеров и плана переноса — в `./HANDOFF.md`.

## 1. О проекте и стек

- **Репозиторий:** `https://github.com/itpoohzhi/Mostiq` · **Базовая ветка:** `main` (не `dev`).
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
   - **`BRAND-NO-ULTRA` (храповик брендинга):** слово и логотип `ULTRA` запрещены в брендинге TopBar; TopBar-логотип `apps/desktop/src/assets/giga-mostiq-logo.png` (`256x256 RGBA`) и macOS Dock-иконка `apps/desktop/electron/assets/app-icon.png` (`512x512 RGBA`, стиль Mattermost с диагональной лентой «Гига Мост») проверяются по PNG-сигнатуре, IHDR и sha256 (deny-list legacy-хешей) в `scripts/lib/brand-invariants.mjs` / `scripts/check-invariants.mjs`; регрессия иконки — `apps/desktop/electron/test/app-icon.test.mjs`.
   - **Храповик регрессий (Bug-to-Invariant Ratchet):** каждый повторный баг от владельца закрепляется в `AGENTS.md`, `scripts/check-invariants.mjs` и регрессионных тестах.
