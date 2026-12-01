// Live state of THIS PC's main sessions, from every officeSnapshot, for the session lists
// (usage panel, finder): working / waiting for me / turn done. A session no agent shows is absent.
import { useSyncExternalStore } from 'react';

import type { OfficeAgent } from '../../../core/src/lan.js';
import { transport } from '../transport/index.js';
import { type LiveState, liveStates } from './transcript.js';

let live = new Map<string, LiveState>();
const listeners = new Set<() => void>();
let started = false;

function start() {
  if (started) return;
  started = true;
  transport.onMessage((msg) => {
    if (msg.type !== 'officeSnapshot') return;
    const m = msg as { agents?: OfficeAgent[]; selfPeerId?: string };
    const next = liveStates(m.agents ?? [], m.selfPeerId);
    if (next.size === live.size && [...next].every(([k, v]) => live.get(k) === v)) return;
    live = next;
    listeners.forEach((l) => l());
  });
}

export function useLiveState(key: string): LiveState | undefined {
  start();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => live.get(key),
  );
}
