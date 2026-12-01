import { describe, expect, it, vi } from 'vitest';

import { INSTALL_SNOOZE_MS } from '../src/constants.js';
import type { InstallInputs } from '../src/lan/installMode.js';
import { installMode, installSnoozed } from '../src/lan/installMode.js';

const NOW = 1_800_000_000_000;
const SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0';
const tab: InstallInputs = {
  standalone: false,
  readOnly: false,
  secure: true,
  installed: false,
  canPrompt: true,
  chromium: true,
  userAgent: '',
  dismissedAt: null,
  now: NOW,
};

describe('installMode', () => {
  it('offers the install button when Chromium fired beforeinstallprompt', () => {
    expect(installMode(tab)).toBe('prompt');
  });
  it('is hidden in the app, after install, when read-only and on plain http', () => {
    expect(installMode({ ...tab, standalone: true })).toBe('hidden');
    expect(installMode({ ...tab, installed: true })).toBe('hidden');
    expect(installMode({ ...tab, readOnly: true })).toBe('hidden');
    expect(installMode({ ...tab, secure: false })).toBe('hidden');
  });
  it('stays hidden for 7 days after [Later]', () => {
    expect(installMode({ ...tab, dismissedAt: NOW - INSTALL_SNOOZE_MS + 1 })).toBe('hidden');
    expect(installMode({ ...tab, dismissedAt: NOW - INSTALL_SNOOZE_MS })).toBe('prompt');
  });
  it('Chromium without the event (already installed / not installable) shows nothing', () => {
    expect(installMode({ ...tab, canPrompt: false })).toBe('hidden');
  });
  it('gives manual steps where beforeinstallprompt does not exist', () => {
    const manual = { ...tab, canPrompt: false, chromium: false };
    expect(installMode({ ...manual, userAgent: SAFARI })).toBe('safari');
    expect(installMode({ ...manual, userAgent: FIREFOX })).toBe('other');
  });
});

describe('mobile install controls', () => {
  it('calls the direct browser API on the tap without an install event and allows retry after rejection', async () => {
    const install = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('Canceled', 'AbortError'))
      .mockResolvedValueOnce({});
    vi.stubGlobal('navigator', { install });
    try {
      const { promptInstall } = await import('../src/pwa.js');
      const firstTap = promptInstall();
      expect(install).toHaveBeenCalledTimes(1);
      expect(await firstTap).toBe(false);
      expect(await promptInstall()).toBe(true);
      expect(install).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('snoozes the invitation but keeps native installation one tap away', () => {
    expect(installSnoozed(NOW - 1, NOW)).toBe(true);
    expect(installMode({ ...tab, dismissedAt: NOW - 1 }, 'mobile')).toBe('prompt');
  });

  it('keeps manual installation available before a native event or after consuming it', () => {
    const manual = { ...tab, canPrompt: false, dismissedAt: NOW - 1 };
    expect(installMode(manual, 'mobile')).toBe('other');
    expect(installMode({ ...manual, userAgent: 'iPhone' }, 'mobile')).toBe('safari');
    expect(installMode({ ...manual, userAgent: SAFARI, maxTouchPoints: 5 }, 'mobile')).toBe(
      'safari',
    );
  });

  it('explains the HTTPS requirement on an insecure mobile connection', () => {
    expect(installMode({ ...tab, secure: false }, 'mobile')).toBe('connection');
  });

  it('hides both controls in standalone mode or after installation', () => {
    for (const override of [{ standalone: true }, { installed: true }]) {
      expect(installMode({ ...tab, ...override }, 'mobile')).toBe('hidden');
    }
  });
});
