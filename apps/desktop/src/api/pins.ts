import { apiFetch } from './client';
import type { PinEntityType } from './pinTypes';

export interface PinRecord { entityType: PinEntityType; entityId: string; pinnedAt: number }
export interface PinResult { ok: true; pinned: boolean; entityType: PinEntityType; entityId: string; pinnedAt?: number; changed: boolean }
export function listPins(entityType?: PinEntityType): Promise<{ pins: PinRecord[] }> {
  return apiFetch(`/pins${entityType ? `?entityType=${encodeURIComponent(entityType)}` : ''}`);
}
export function pinEntity(entityType: PinEntityType, entityId: string): Promise<PinResult> {
  return apiFetch('/pins', { method: 'POST', body: { entityType, entityId } });
}
export function unpinEntity(entityType: PinEntityType, entityId: string): Promise<PinResult> {
  return apiFetch(`/pins/${entityType}/${encodeURIComponent(entityId)}`, { method: 'DELETE' });
}
