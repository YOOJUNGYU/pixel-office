import { VIEW_MODE_KEY } from '../constants.js';

export type ViewMode = 'office' | 'usage';

/** The desktop page's stored mode (UsageOnly.tsx); anything else, or no storage, = office. */
export function storedViewMode(): ViewMode {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'usage' ? 'usage' : 'office';
  } catch {
    return 'office';
  }
}
