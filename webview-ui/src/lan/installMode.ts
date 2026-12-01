// Pure decision for the install-as-app popup (src/pwa.ts feeds it the browser state).
import { INSTALL_SNOOZE_MS } from '../constants.js';

/** What the install popup shows: Chromium's install button, manual steps, or nothing. */
export type InstallMode = 'hidden' | 'prompt' | 'safari' | 'other' | 'connection';

export interface InstallInputs {
  /** Already running as the installed app. */
  standalone: boolean;
  /** Read-only connection (server safety net; normally never). */
  readOnly: boolean;
  /** Installing needs a secure context (localhost); LAN `http://<IP>` viewers can't. */
  secure: boolean;
  installed: boolean;
  /** A browser installation API is available for a user gesture. */
  canPrompt: boolean;
  /** The browser has `onbeforeinstallprompt` (Chromium): no event = installed or not installable. */
  chromium: boolean;
  userAgent: string;
  maxTouchPoints?: number;
  /** Epoch ms of the last [Later], or null. */
  dismissedAt: number | null;
  now: number;
}

export function installSnoozed(dismissedAt: number | null, now: number): boolean {
  return dismissedAt !== null && now - dismissedAt < INSTALL_SNOOZE_MS;
}

export function installMode(
  i: InstallInputs,
  surface: 'desktop' | 'mobile' = 'desktop',
): InstallMode {
  if (i.standalone || i.readOnly || i.installed) return 'hidden';
  if (!i.secure) return surface === 'mobile' ? 'connection' : 'hidden';
  // Mobile keeps an install action in the header even while its invitation is snoozed.
  if (surface === 'desktop' && installSnoozed(i.dismissedAt, i.now)) return 'hidden';
  if (i.canPrompt) return 'prompt';
  if (surface === 'mobile') {
    const appleMobile =
      /iPhone|iPad|iPod/.test(i.userAgent) ||
      (/Macintosh/.test(i.userAgent) && (i.maxTouchPoints ?? 0) > 1);
    return appleMobile ? 'safari' : 'other';
  }
  if (i.chromium) return 'hidden';
  return /Safari/.test(i.userAgent) && !/Firefox|FxiOS/.test(i.userAgent) ? 'safari' : 'other';
}
