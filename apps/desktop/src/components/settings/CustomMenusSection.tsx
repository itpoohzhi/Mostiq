import { useCallback, useEffect, useState } from 'react';
import type { CustomMenuGroup, CustomMenuItem } from '../../api/customMenuTypes';
import './custom-menus.css';

const MAX_MENUS = 10;
const MAX_ITEMS = 25;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

let seq = 0;
function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

function validateUrlClient(raw: string): string | null {
  if (CONTROL_CHAR_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function validateDraft(menus: CustomMenuGroup[]): { ok: true; menus: CustomMenuGroup[] } | { ok: false; message: string } {
  if (menus.length > MAX_MENUS) {
    return { ok: false, message: `Допускается не более ${MAX_MENUS} пользовательских меню` };
  }
  const normalized: CustomMenuGroup[] = [];
  for (let i = 0; i < menus.length; i += 1) {
    const m = menus[i];
    const mLabel = m.label.trim();
    if (CONTROL_CHAR_RE.test(m.label) || mLabel.length < 1 || mLabel.length > 40) {
      return { ok: false, message: `Меню #${i + 1}: введите название от 1 до 40 символов` };
    }
    if (m.items.length > MAX_ITEMS) {
      return { ok: false, message: `В меню «${mLabel}» допускается не более ${MAX_ITEMS} ссылок` };
    }
    const items: CustomMenuItem[] = [];
    for (let j = 0; j < m.items.length; j += 1) {
      const it = m.items[j];
      const iLabel = it.label.trim();
      if (CONTROL_CHAR_RE.test(it.label) || iLabel.length < 1 || iLabel.length > 60) {
        return { ok: false, message: `Меню «${mLabel}», ссылка #${j + 1}: название от 1 до 60 символов` };
      }
      const safeUrl = validateUrlClient(it.url);
      if (!safeUrl) {
        return { ok: false, message: `Меню «${mLabel}», «${iLabel}»: введите корректный http/https URL без учётных данных` };
      }
      items.push({ id: it.id, label: iLabel, url: safeUrl });
    }
    normalized.push({ id: m.id, label: mLabel, items });
  }
  return { ok: true, menus: normalized };
}

function swapItems<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return list;
  const copy = [...list];
  [copy[index], copy[target]] = [copy[target], copy[index]];
  return copy;
}

export default function CustomMenusSection() {
  const bridge = window.mostiqDesktop;
  const getMenus = bridge?.getCustomMenus;
  const saveMenus = bridge?.saveCustomMenus;
  const [menus, setMenus] = useState<CustomMenuGroup[]>([]);
  const [loading, setLoading] = useState(Boolean(getMenus));
  const [saving, setSaving] = useState(false);
  const [corruptError, setCorruptError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!getMenus) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getMenus();
      if (res.ok) {
        setMenus(res.config?.menus ?? []);
        setCorruptError(null);
      } else if (res.errorCode === 'CUSTOM_MENUS_CORRUPT' || res.errorCode === 'CUSTOM_MENUS_SYMLINK') {
        setCorruptError(res.errorMessage || 'Файл custom-menus.json повреждён и не был перезаписан');
      } else {
        setError(res.errorMessage || 'Не удалось загрузить пользовательские меню');
      }
    } catch {
      setError('Не удалось прочитать настройки пользовательских меню');
    } finally {
      setLoading(false);
    }
  }, [getMenus]);

  useEffect(() => { void load(); }, [load]);

  if (!getMenus || !saveMenus) {
    return (
      <section className="settings-section custom-menus" data-testid="custom-menus-section">
        <p className="muted-text" data-testid="custom-menus-unavailable">
          Редактор пользовательских меню доступен в десктопном приложении Giga MostIQ.
        </p>
      </section>
    );
  }

  const updateMenu = (idx: number, patch: Partial<CustomMenuGroup>) => {
    setStatus(null);
    setMenus((prev) => prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  };

  const addMenu = () => {
    if (menus.length >= MAX_MENUS) return;
    setStatus(null);
    setError(null);
    setMenus((prev) => [...prev, { id: nextId('menu'), label: 'Новое меню', items: [] }]);
  };

  const addItem = (menuIdx: number) => {
    setStatus(null);
    setError(null);
    setMenus((prev) => prev.map((m, i) => (i === menuIdx && m.items.length < MAX_ITEMS
      ? { ...m, items: [...m.items, { id: nextId('item'), label: '', url: 'https://' }] }
      : m)));
  };

  const updateItem = (menuIdx: number, itemIdx: number, patch: Partial<CustomMenuItem>) => {
    setStatus(null);
    setMenus((prev) => prev.map((m, i) => (i === menuIdx
      ? { ...m, items: m.items.map((it, j) => (j === itemIdx ? { ...it, ...patch } : it)) }
      : m)));
  };

  const onSave = async () => {
    if (corruptError) return;
    const validated = validateDraft(menus);
    if (!validated.ok) {
      setError(validated.message);
      setStatus(null);
      return;
    }
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const res = await saveMenus({ version: 1, menus: validated.menus });
      if (res.ok) {
        setMenus(res.config?.menus ?? validated.menus);
        setStatus('Меню сохранены и обновлены в строке меню macOS');
      } else {
        setError(res.errorMessage || 'Не удалось сохранить пользовательские меню');
      }
    } catch {
      setError('Ошибка сохранения пользовательских меню');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section custom-menus" data-testid="custom-menus-section">
      <p className="muted-text">
        Пункты верхнего меню macOS с быстрыми ссылками (сохраняются в custom-menus.json и обновляются без перезапуска).
      </p>
      {corruptError ? (
        <div role="alert" className="custom-menus__alert" data-testid="custom-menus-corrupt">
          <p>{corruptError}</p>
          <button type="button" className="btn-secondary btn-compact" onClick={() => void load()} disabled={loading}>
            Перечитать файл
          </button>
        </div>
      ) : (
        <>
          <div className="custom-menus__toolbar">
            <button type="button" className="btn-secondary btn-compact" data-testid="custom-menus-add-menu" onClick={addMenu} disabled={loading || saving || menus.length >= MAX_MENUS}>
              Добавить меню
            </button>
            <button type="button" className="btn-primary btn-compact" data-testid="custom-menus-save" onClick={() => void onSave()} disabled={loading || saving}>
              {saving ? 'Сохранение…' : 'Сохранить меню'}
            </button>
          </div>
          {menus.length === 0 && !loading && (
            <p className="muted-text" data-testid="custom-menus-empty">Пользовательских меню пока нет.</p>
          )}
          <div className="custom-menus__list">
            {menus.map((menu, menuIdx) => (
              <div className="custom-menus__card" key={menu.id} data-testid={`custom-menu-${menuIdx}`}>
                <div className="custom-menus__card-head">
                  <input type="text" aria-label={`Название меню ${menuIdx + 1}`} data-testid={`custom-menu-label-${menuIdx}`} placeholder="Название меню (например, Аналитика)" maxLength={40} value={menu.label} disabled={saving} onChange={(e) => updateMenu(menuIdx, { label: e.target.value })} />
                  <div className="custom-menus__actions">
                    <button type="button" className="btn-secondary btn-compact" aria-label={`Переместить меню ${menuIdx + 1} вверх`} data-testid={`custom-menu-up-${menuIdx}`} disabled={saving || menuIdx === 0} onClick={() => { setStatus(null); setMenus((p) => swapItems(p, menuIdx, -1)); }}>↑</button>
                    <button type="button" className="btn-secondary btn-compact" aria-label={`Переместить меню ${menuIdx + 1} вниз`} data-testid={`custom-menu-down-${menuIdx}`} disabled={saving || menuIdx === menus.length - 1} onClick={() => { setStatus(null); setMenus((p) => swapItems(p, menuIdx, 1)); }}>↓</button>
                    <button type="button" className="btn-secondary btn-compact" aria-label={`Удалить меню ${menuIdx + 1}`} data-testid={`custom-menu-delete-${menuIdx}`} disabled={saving} onClick={() => { setStatus(null); setMenus((p) => p.filter((_, i) => i !== menuIdx)); }}>Удалить</button>
                  </div>
                </div>
                <div className="custom-menus__items">
                  {menu.items.map((item, itemIdx) => (
                    <div className="custom-menus__item-row" key={item.id} data-testid={`custom-menu-${menuIdx}-item-${itemIdx}`}>
                      <input type="text" aria-label={`Название ссылки ${itemIdx + 1}`} data-testid={`custom-menu-${menuIdx}-item-label-${itemIdx}`} placeholder="Название ссылки" maxLength={60} value={item.label} disabled={saving} onChange={(e) => updateItem(menuIdx, itemIdx, { label: e.target.value })} />
                      <input type="url" aria-label={`URL ссылки ${itemIdx + 1}`} data-testid={`custom-menu-${menuIdx}-item-url-${itemIdx}`} placeholder="https://..." maxLength={2048} value={item.url} disabled={saving} onChange={(e) => updateItem(menuIdx, itemIdx, { url: e.target.value })} />
                      <div className="custom-menus__actions">
                        <button type="button" className="btn-secondary btn-compact" aria-label={`Переместить ссылку ${itemIdx + 1} вверх`} data-testid={`custom-menu-${menuIdx}-item-up-${itemIdx}`} disabled={saving || itemIdx === 0} onClick={() => updateMenu(menuIdx, { items: swapItems(menu.items, itemIdx, -1) })}>↑</button>
                        <button type="button" className="btn-secondary btn-compact" aria-label={`Переместить ссылку ${itemIdx + 1} вниз`} data-testid={`custom-menu-${menuIdx}-item-down-${itemIdx}`} disabled={saving || itemIdx === menu.items.length - 1} onClick={() => updateMenu(menuIdx, { items: swapItems(menu.items, itemIdx, 1) })}>↓</button>
                        <button type="button" className="btn-secondary btn-compact" aria-label={`Удалить ссылку ${itemIdx + 1}`} data-testid={`custom-menu-${menuIdx}-item-delete-${itemIdx}`} disabled={saving} onClick={() => updateMenu(menuIdx, { items: menu.items.filter((_, j) => j !== itemIdx) })}>×</button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="custom-menus__card-foot">
                  <button type="button" className="btn-secondary btn-compact" data-testid={`custom-menu-add-item-${menuIdx}`} disabled={saving || menu.items.length >= MAX_ITEMS} onClick={() => addItem(menuIdx)}>
                    + Добавить ссылку
                  </button>
                  <span className="muted-text">{menu.items.length}/{MAX_ITEMS}</span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {status && <p className="custom-menus__status" data-testid="custom-menus-status">{status}</p>}
      {error && <p role="alert" className="custom-menus__alert" data-testid="custom-menus-error">{error}</p>}
    </section>
  );
}
