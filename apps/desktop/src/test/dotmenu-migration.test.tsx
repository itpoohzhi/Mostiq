import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SettingsPanel from '../components/SettingsPanel';

afterEach(() => { cleanup(); delete window.mmApi; vi.restoreAllMocks(); });

describe('W3-G: DotMenu migration removes standalone secondary buttons (REQ-09)', () => {
  it('moves secondary buttons into DotMenu across Settings, Appearance & Indexer/AgentHome', () => {
    render(
      <SettingsPanel
        threadId="t1"
        channelId="c1"
        channelName="dev"
        appearance={{ sidebar_mode: 'normal', feed_style: 'bubbles', density: 'cozy', bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {} }}
        onUpdateAppearance={vi.fn()}
        onSetOverride={vi.fn()}
        onResetToPreset={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('reset-preset-btn')).toBeNull();
    expect(screen.getByTestId('appearance-menu')).toBeTruthy();
    expect(screen.getByTestId('channel-settings-menu')).toBeTruthy();
    expect(screen.getByTestId('mm-connection-menu')).toBeTruthy();
    expect(screen.getByTestId('anti-noise-menu')).toBeTruthy();
    expect(screen.getByTestId('llm-menu')).toBeTruthy();
    expect(screen.getByTestId('indexer-menu')).toBeTruthy();
    expect(screen.getByTestId('agent-home-menu')).toBeTruthy();
    expect(screen.queryByTestId('indexer-run-btn')).toBeNull();
    expect(screen.queryByTestId('agent-home-save-btn')).toBeNull();
  });
});
