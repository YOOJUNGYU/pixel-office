import { describe, expect, it } from 'vitest';

import { resumeCommand } from '../src/lan/resume.js';

describe('resumeCommand', () => {
  const id = 'aaaaaaaa-0000-0000-0000-000000000001';
  it('cds to a POSIX cwd, quoting a single quote', () => {
    expect(resumeCommand('claude', id, '/w/proj')).toBe(`cd '/w/proj' && claude --resume ${id}`);
    expect(resumeCommand('claude', id, "/w/it's")).toBe(
      `cd '/w/it'\\''s' && claude --resume ${id}`,
    );
  });
  it('uses PowerShell for a Windows cwd', () => {
    expect(resumeCommand('claude', id, "C:\\a b\\o'k")).toBe(
      `cd -LiteralPath 'C:\\a b\\o''k'; claude --resume ${id}`,
    );
  });
  it('codex resume; no cwd = the bare command', () => {
    expect(resumeCommand('codex', id, '/w')).toBe(`cd '/w' && codex resume ${id}`);
    expect(resumeCommand('codex', id)).toBe(`codex resume ${id}`);
  });
});
