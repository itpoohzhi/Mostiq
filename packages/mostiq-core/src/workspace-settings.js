// Персистентные настройки геометрии и вкладок рабочей области (app_settings['ui_workspace_v1']).
import { getSetting, setSetting, withTransaction } from './db.js';
import { clampInt, fail } from './util.js';

export const UI_WORKSPACE_KEY = 'ui_workspace_v1';
export const WORKSPACE_SSE_SCOPE = 'ui_workspace';

export const LEFT_WIDTH_MIN = 220;
export const LEFT_WIDTH_MAX = 420;
export const DEFAULT_LEFT_WIDTH = 260;

export const RIGHT_WIDTH_MIN = 260;
export const RIGHT_WIDTH_MAX = 520;
export const DEFAULT_RIGHT_WIDTH = 340;

export const CENTER_WIDTH_MIN = 380;
export const DRAWER_BREAKPOINT_PX = 900;
export const WORKSPACE_BORDER_PX = 2;

export const RIGHT_PANEL_TABS = Object.freeze(['passport', 'settings']);
export const DEFAULT_RIGHT_TAB = 'passport';

export const DEFAULT_WORKSPACE_SETTINGS = Object.freeze({
  left_width: DEFAULT_LEFT_WIDTH,
  right_width: DEFAULT_RIGHT_WIDTH,
  right_panel_open: true,
  active_right_tab: DEFAULT_RIGHT_TAB,
});

const SECRET_MARKERS = ['token', 'secret', 'password', 'api_key', 'api-key', 'apikey', 'bearer'];
const PATCH_KEYS = new Set([
  'left_width',
  'right_width',
  'right_panel_open',
  'active_right_tab',
  'rev',
  'expected_rev',
  'viewport_width',
]);

function badRequest(code, message) {
  const err = fail(400, code, message);
  err.statusCode = 400;
  return err;
}

function hasSecretMarker(text) {
  const low = String(text).toLowerCase();
  return SECRET_MARKERS.some((marker) => low.includes(marker));
}

function assertNoSecretFields(value) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoSecretFields(item);
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    if (hasSecretMarker(key)) {
      throw badRequest('SETTING_SECRET_FORBIDDEN', `Ключ настройки похож на секрет: ${key}`);
    }
    if (typeof val === 'string' && hasSecretMarker(val)) {
      throw badRequest('SETTING_SECRET_FORBIDDEN', `Значение поля ${key} похоже на секрет`);
    }
    if (val && typeof val === 'object') assertNoSecretFields(val);
  }
}

function hasAppSettingsTable(db) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'app_settings'").get();
  return row !== undefined;
}

function clampWidth(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return clampInt(Math.round(value), min, max, fallback);
}

// Канонический clamp геометрии 3 колонок: >=900px сохраняет center>=380 (сначала сжимает right, затем left).
export function clampWorkspaceWidths(vw, left, right, { rightPanelOpen = true } = {}) {
  let clampedLeft = clampWidth(left, LEFT_WIDTH_MIN, LEFT_WIDTH_MAX, DEFAULT_LEFT_WIDTH);
  let clampedRight = clampWidth(right, RIGHT_WIDTH_MIN, RIGHT_WIDTH_MAX, DEFAULT_RIGHT_WIDTH);
  const viewport = typeof vw === 'number' && Number.isFinite(vw) ? Math.trunc(vw) : 1280;

  if (viewport < DRAWER_BREAKPOINT_PX) {
    const safeVw = Math.max(0, viewport);
    return {
      left: Math.min(clampedLeft, safeVw),
      right: Math.min(clampedRight, safeVw),
      center: safeVw,
      drawer: true,
    };
  }

  if (!rightPanelOpen) {
    const maxLeft = Math.max(LEFT_WIDTH_MIN, viewport - 1 - CENTER_WIDTH_MIN);
    clampedLeft = Math.min(clampedLeft, maxLeft);
    return {
      left: clampedLeft,
      right: clampedRight,
      center: viewport - 1 - clampedLeft,
      drawer: false,
    };
  }

  const maxPanels = viewport - WORKSPACE_BORDER_PX - CENTER_WIDTH_MIN;
  let overflow = clampedLeft + clampedRight - maxPanels;
  if (overflow > 0) {
    const shrinkRight = Math.min(overflow, clampedRight - RIGHT_WIDTH_MIN);
    clampedRight -= shrinkRight;
    overflow -= shrinkRight;
  }
  if (overflow > 0) {
    const shrinkLeft = Math.min(overflow, clampedLeft - LEFT_WIDTH_MIN);
    clampedLeft -= shrinkLeft;
  }
  return {
    left: clampedLeft,
    right: clampedRight,
    center: viewport - WORKSPACE_BORDER_PX - clampedLeft - clampedRight,
    drawer: false,
  };
}

// Безопасная нормализация без побочных записей (поддерживает readOnly-снапшоты).
export function normalizeWorkspaceSettings(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const activeTab = typeof src.active_right_tab === 'string' && RIGHT_PANEL_TABS.includes(src.active_right_tab)
    ? src.active_right_tab
    : DEFAULT_RIGHT_TAB;
  const rev = Number.isInteger(src.rev) && src.rev >= 0 ? src.rev : 0;
  return {
    settings: {
      left_width: clampWidth(src.left_width, LEFT_WIDTH_MIN, LEFT_WIDTH_MAX, DEFAULT_LEFT_WIDTH),
      right_width: clampWidth(src.right_width, RIGHT_WIDTH_MIN, RIGHT_WIDTH_MAX, DEFAULT_RIGHT_WIDTH),
      right_panel_open: typeof src.right_panel_open === 'boolean' ? src.right_panel_open : true,
      active_right_tab: activeTab,
    },
    rev,
  };
}

export function getWorkspaceSettings(db) {
  if (!hasAppSettingsTable(db)) {
    return { settings: { ...DEFAULT_WORKSPACE_SETTINGS }, rev: 0 };
  }
  const stored = getSetting(db, UI_WORKSPACE_KEY, null);
  return normalizeWorkspaceSettings(stored);
}

function assertNonNegIntRev(value, name) {
  if (!Number.isInteger(value) || value < 0) {
    throw badRequest('INVALID_WORKSPACE', `${name} должен быть целым числом >= 0`);
  }
}

function validateWorkspacePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw badRequest('INVALID_WORKSPACE', 'Ожидается объект настроек рабочей области');
  }
  assertNoSecretFields(patch);
  for (const key of Object.keys(patch)) {
    if (!PATCH_KEYS.has(key)) {
      throw badRequest('INVALID_WORKSPACE', `Неизвестное поле настроек рабочей области: ${key}`);
    }
  }
  if (Object.hasOwn(patch, 'left_width') && patch.left_width !== undefined) {
    if (typeof patch.left_width !== 'number' || !Number.isFinite(patch.left_width)) {
      throw badRequest('INVALID_WORKSPACE', 'left_width должен быть конечным числом');
    }
  }
  if (Object.hasOwn(patch, 'right_width') && patch.right_width !== undefined) {
    if (typeof patch.right_width !== 'number' || !Number.isFinite(patch.right_width)) {
      throw badRequest('INVALID_WORKSPACE', 'right_width должен быть конечным числом');
    }
  }
  if (Object.hasOwn(patch, 'right_panel_open') && patch.right_panel_open !== undefined) {
    if (typeof patch.right_panel_open !== 'boolean') {
      throw badRequest('INVALID_WORKSPACE', 'right_panel_open должен быть boolean');
    }
  }
  if (Object.hasOwn(patch, 'active_right_tab') && patch.active_right_tab !== undefined) {
    if (typeof patch.active_right_tab !== 'string' || !RIGHT_PANEL_TABS.includes(patch.active_right_tab)) {
      throw badRequest('INVALID_WORKSPACE', `Недопустимая вкладка правой панели: ${String(patch.active_right_tab)}`);
    }
  }
  if (Object.hasOwn(patch, 'viewport_width') && patch.viewport_width !== undefined) {
    if (typeof patch.viewport_width !== 'number' || !Number.isFinite(patch.viewport_width) || patch.viewport_width <= 0) {
      throw badRequest('INVALID_WORKSPACE', 'viewport_width должен быть положительным числом');
    }
  }
  if (Object.hasOwn(patch, 'rev') && patch.rev !== undefined) assertNonNegIntRev(patch.rev, 'rev');
  if (Object.hasOwn(patch, 'expected_rev') && patch.expected_rev !== undefined) {
    assertNonNegIntRev(patch.expected_rev, 'expected_rev');
  }
}

function assertExpectedRev(patch, currentRev, currentState) {
  const expected = patch.expected_rev ?? patch.rev;
  if (expected !== undefined && expected !== currentRev) {
    const err = fail(409, 'WORKSPACE_REV_CONFLICT', `Конфликт ревизии настроек рабочей области: ${expected} != ${currentRev}`);
    err.statusCode = 409;
    err.current = currentState;
    throw err;
  }
}

function buildNextWorkspaceSettings(base, patch) {
  let left = Object.hasOwn(patch, 'left_width') && patch.left_width !== undefined
    ? clampWidth(patch.left_width, LEFT_WIDTH_MIN, LEFT_WIDTH_MAX, base.left_width)
    : base.left_width;
  let right = Object.hasOwn(patch, 'right_width') && patch.right_width !== undefined
    ? clampWidth(patch.right_width, RIGHT_WIDTH_MIN, RIGHT_WIDTH_MAX, base.right_width)
    : base.right_width;
  const rightOpen = Object.hasOwn(patch, 'right_panel_open') && patch.right_panel_open !== undefined
    ? patch.right_panel_open
    : base.right_panel_open;
  const activeTab = Object.hasOwn(patch, 'active_right_tab') && patch.active_right_tab !== undefined
    ? patch.active_right_tab
    : base.active_right_tab;
  if (Object.hasOwn(patch, 'viewport_width') && patch.viewport_width !== undefined) {
    const fitted = clampWorkspaceWidths(patch.viewport_width, left, right, { rightPanelOpen: rightOpen });
    if (!fitted.drawer) {
      left = fitted.left;
      right = fitted.right;
    }
  }
  return { left_width: left, right_width: right, right_panel_open: rightOpen, active_right_tab: activeTab };
}

function isSameWorkspaceSettings(a, b) {
  return a.left_width === b.left_width
    && a.right_width === b.right_width
    && a.right_panel_open === b.right_panel_open
    && a.active_right_tab === b.active_right_tab;
}

// Атомарное обновление: валидация, clamp, no-op rev без записи, SSE строго после COMMIT.
export function updateWorkspaceSettings(db, patch = {}, { now, emit } = {}) {
  validateWorkspacePatch(patch);
  const opts = now === undefined ? undefined : { now };
  const result = withTransaction(db, () => {
    const current = getWorkspaceSettings(db);
    assertExpectedRev(patch, current.rev, current);
    const nextSettings = buildNextWorkspaceSettings(current.settings, patch);
    const changed = !isSameWorkspaceSettings(current.settings, nextSettings);
    const rev = changed ? current.rev + 1 : current.rev;
    if (changed) {
      setSetting(db, UI_WORKSPACE_KEY, { schema_version: 1, ...nextSettings, rev }, opts);
    }
    return { settings: nextSettings, rev, changed };
  });
  if (result.changed && typeof emit === 'function') {
    emit('settings.updated', {
      scope: WORKSPACE_SSE_SCOPE,
      settings: result.settings,
      rev: result.rev,
    });
  }
  return result;
}
