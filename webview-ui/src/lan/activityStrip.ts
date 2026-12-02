// Work categories of transcript entries (the session window's minimap colours), most telling
// first.
import { exitCodeOf, isFailure, isPrompt } from '../../../core/src/lan.js';
import type { TranscriptEntry } from '../../../core/src/messages.js';

export type StripCat = 'fail' | 'edit' | 'run' | 'read' | 'tool' | 'think' | 'user';
/** Earlier = shown over later ones in the same minute. */
export const STRIP_ORDER: readonly StripCat[] = [
  'fail',
  'edit',
  'run',
  'read',
  'tool',
  'think',
  'user',
];

const EDIT = /^(Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/;
const RUN = /^(Bash|BashOutput|exec_command|local_shell_call|shell|write_stdin|KillShell)$/;
const READ = /^(Read|Grep|Glob|LS|WebFetch|WebSearch|web_search|web__run|view_image|mcp__.*)$/;

/** `command` = the call's command, to tell probes (grep finding nothing) from failures. The
 *  rule is the one the bubble's failure drop uses (`isFailure`). */
export function stripCat(e: TranscriptEntry, command = ''): StripCat | null {
  if (e.kind === 'result') {
    const flagged = e.error === true || (exitCodeOf(e.text) ?? 0) !== 0;
    return flagged && isFailure(e.text, command) ? 'fail' : null;
  }
  if (e.kind === 'tool') {
    const tool = e.tool ?? '';
    return EDIT.test(tool) ? 'edit' : RUN.test(tool) ? 'run' : READ.test(tool) ? 'read' : 'tool';
  }
  if (e.kind === 'assistant' || e.kind === 'thinking') return 'think';
  return e.kind === 'user' ? 'user' : null;
}

/** The session minimap's mark for an entry: its strip category, a reply on its own; null = none. */
export type MapMark = StripCat | 'reply';
export function mapMark(e: TranscriptEntry): MapMark | null {
  if (e.kind === 'user') return isPromptEntry(e) ? 'user' : null;
  return e.kind === 'assistant' ? 'reply' : stripCat(e);
}

/** A prompt I typed (not a task notification or another injected user line). */
export const isPromptEntry = (e: TranscriptEntry): boolean => e.kind === 'user' && isPrompt(e.text);
