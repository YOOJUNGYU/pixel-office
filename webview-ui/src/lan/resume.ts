// The command that reopens a past session in its own terminal: `cd` to where it ran, then the
// CLI's resume. Copied from the usage panel's session rows and the session window. LOCAL ONLY.

/** A Windows path (`C:\…`, `\\server\…`): PowerShell syntax, else POSIX sh. */
const isWindowsPath = (p: string) => /^[A-Za-z]:[\\/]|^\\\\/.test(p);

/** `claude --resume <id>` / `codex resume <id>`, after a `cd` to `cwd` when known. */
export function resumeCommand(provider: string, session: string, cwd?: string): string {
  const run = provider === 'codex' ? `codex resume ${session}` : `claude --resume ${session}`;
  if (!cwd) return run;
  // ponytail: PowerShell only on Windows (Windows Terminal's default); cmd.exe users edit the `;`.
  if (isWindowsPath(cwd)) return `cd -LiteralPath '${cwd.replace(/'/g, "''")}'; ${run}`;
  return `cd '${cwd.replace(/'/g, `'\\''`)}' && ${run}`;
}

/** Copies `text`; the phone page is plain http (no navigator.clipboard): the old execCommand. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall back below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}
