import { VIEW_MODE_KEY } from '../constants.js';
import { transport } from '../transport/index.js';

export type ViewMode = 'office' | 'usage';

/** What the page stored, if anything (null = never chosen here, or no storage). */
function rawViewMode(): ViewMode | null {
  try {
    const v = localStorage.getItem(VIEW_MODE_KEY);
    return v === 'usage' || v === 'office' ? v : null;
  } catch {
    return null;
  }
}

/** The desktop page's stored mode (UsageOnly.tsx); anything else, or no storage, = office. */
export function storedViewMode(): ViewMode {
  return rawViewMode() ?? 'office';
}

/**
 * The server keeps the mode (config.json: usage mode = no LAN, no relay) and says it in every
 * officeAccess; the page's copy only picks the UI before the socket is up.
 * - none on the server: a page that chose before 1.0.97 hands its choice over, else the chooser;
 * - another one than the page's: store it and reload into it (not if storage is blocked: the
 *   reload would land in the same UI again and again).
 * @internal exported for tests.
 */
export function viewModeAction(
  server: ViewMode | undefined,
  page: ViewMode | null,
): { send: ViewMode } | 'choose' | 'reload' | null {
  if (!server) return page ? { send: page } : 'choose';
  return server === (page ?? 'office') ? null : 'reload';
}

/** officeAccess.viewMode arrived: act on it. True = the chooser should show. */
export function applyServerViewMode(server: ViewMode | undefined): boolean {
  const a = viewModeAction(server, rawViewMode());
  if (a === 'choose') return true;
  if (a === 'reload' && server) {
    try {
      localStorage.setItem(VIEW_MODE_KEY, server);
    } catch {
      return false;
    }
    if (storedViewMode() === server) location.reload();
  } else if (a && typeof a === 'object') transport.send({ type: 'setViewMode', mode: a.send });
  return false;
}

/** Ask the server to switch; its officeAccess answer reloads the page into the mode. */
export function switchViewMode(mode: ViewMode): void {
  transport.send({ type: 'setViewMode', mode });
}
