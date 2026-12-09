import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/transport/index.js', () => ({ transport: { send: () => {} } }));

import { viewModeAction } from '../src/lan/viewMode.js';

describe('viewModeAction', () => {
  it('shows the chooser when neither side has chosen', () => {
    expect(viewModeAction(undefined, null)).toBe('choose');
  });
  it('hands a pre-chooser page choice to the server', () => {
    expect(viewModeAction(undefined, 'usage')).toEqual({ send: 'usage' });
  });
  it('stays when the page already shows the server mode', () => {
    expect(viewModeAction('usage', 'usage')).toBeNull();
    expect(viewModeAction('office', null)).toBeNull();
  });
  it('reloads into the server mode otherwise', () => {
    expect(viewModeAction('usage', null)).toBe('reload');
    expect(viewModeAction('office', 'usage')).toBe('reload');
  });
});
