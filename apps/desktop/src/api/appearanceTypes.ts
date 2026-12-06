import type { MessageLayout, UiThemeInput } from "../theme";
export type SidebarMode = 'compact' | 'normal' | 'wide';
export type FeedStyle = 'bubbles' | 'list';
export type UiDensity = 'compact' | 'cozy' | 'roomy';
export type BubbleRadius = 'sharp' | 'soft' | 'round';
export type ContrastMode = 'normal' | 'high';
export type WallpaperMode = 'gray' | 'theme' | 'sage' | 'sand' | 'lavender' | 'sky' | 'off';

export interface UiAppearance {
  wallpaper_mode?: WallpaperMode;
  sidebar_mode: SidebarMode; feed_style: FeedStyle; density: UiDensity;
  bubble_radius: BubbleRadius; bubble_tails: boolean; contrast: ContrastMode; overrides: Record<string, string>;
  message_layout?: MessageLayout; bot_collapse?: boolean;
}
export interface UiSettingsV2Response {
  settings: { schema_version: 2; theme: string; appearance: UiAppearance };
  capabilities: { schema: number; overrides: boolean; presets: string[]; group_window_ms?: number }; rev: number;
}
export interface UiSettings { theme: UiThemeInput }
