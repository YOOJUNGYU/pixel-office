// This PC's overall CPU and memory, for the usage panel (LOCAL ONLY). CPU % is the busy share
// of every core since the previous call (os.cpus() counters: no process, no file); memory is
// what the OS reports as available (Windows: available physical; Linux: MemAvailable).
import { cpus, freemem, totalmem } from 'node:os';

export interface SystemLoad {
  /** 0–100, all cores together. */
  cpu: number;
  cores: number;
  memUsed: number;
  memTotal: number;
}

function counters(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const { times: t } of cpus()) {
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** A sampler: each call = the load since its previous call (the first, since it was made). */
export function systemSampler(): () => SystemLoad {
  let prev = counters();
  return () => {
    const now = counters();
    const dTotal = now.total - prev.total;
    const busy = dTotal > 0 ? 1 - (now.idle - prev.idle) / dTotal : 0;
    prev = now;
    const memTotal = totalmem();
    return {
      cpu: Math.round(Math.min(1, Math.max(0, busy)) * 1000) / 10,
      cores: cpus().length,
      memUsed: Math.max(0, memTotal - freemem()),
      memTotal,
    };
  };
}
