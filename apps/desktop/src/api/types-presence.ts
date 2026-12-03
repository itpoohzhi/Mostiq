export type PresenceStatus = 'online' | 'away' | 'dnd' | 'offline';

export interface CustomStatusDto {
  emoji: string;
  text: string;
  duration?: string;
  expires_at?: number;
}

export interface UserPresenceDto {
  status: PresenceStatus;
  customStatus?: CustomStatusDto | null;
}

export type CrtTab = 'all' | 'unreads' | 'favorites';
