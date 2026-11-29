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
  - Универсальный контур ролей: `~/Мой диск/skils/ai-sdlc/SKILL.md`.
  - Фронтенд-профиль (`apps/desktop`): `~/Мой диск/skils/ai-sdlc/typescript/aisdlc-frontend/SKILL.md` (адаптер **React**).
  - Ядро и Electron (`packages/*`, `apps/desktop/electron`): универсальный слой `ai-sdlc/universal/` + правила этого `./AGENTS.md` и `./HANDOFF.md`.
- **Удалённые фичефлаги (`GigaRC` / `dynamic_config` / `FEATURE_FLAG_PROVIDER`): `N/A`** — локальное десктопное приложение `Mostiq` не использует GigaRC и удалённые фичефлаги; соответствующая проверка в разработке и ревью не применяется.
- **Корпоративные контуры (`Jira EYE-*`, `Outline doc.eye.salute.ru`, Python-стек `aisdlc-gcge` / `ruff` / `basedpyright` / `pytest`): `N/A`** для кода `Mostiq`.

## 3. Проверки и сборка (`Full Suite Gate` / `CI Parity`)

Все проверки перед ревью, коммитом и MR прогонять полностью:

- **Тесты ядра:** `node --test packages/*/test/*.test.js`
- **Тесты Desktop UI и security/IPC:** `npm --prefix apps/desktop run test` (`vitest run`)
- **Типизация и сборка UI:** `npm --prefix apps/desktop run build` (`tsc --noEmit && vite build`)
- **Аудит зависимостей:** `npm audit --omit=dev` (после появления `package-lock.json`)
- **Песочница и ветки:** базовая ветка `main` (при инициализации песочницы на GitHub-репо без `origin/dev` использовать `--allow-non-dev-base`); рабочие ветки — `<type>/no-ticket-<kebab>`; прямые коммиты в `main` запрещены.
- **Стиль:** идентификаторы/API/типы — на английском; комментарии, документация и описания коммитов — на русском (`[agent]`/`[assisted]`/`[manual]` + Conventional Commits).

## 4. Жёсткие инварианты проекта

1. **Строго Read-Only к корпоративному Mattermost (`https://mm.sberdevices.ru`):**
   - Никаких write-эндпоинтов к MM API в ядре и UI.
   - Секреты и токены (`MMAUTHTOKEN`, `session-token`) запрещены в git, логах и снапшотах.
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
