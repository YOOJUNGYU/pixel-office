import assert from 'node:assert/strict';

import { test } from 'vitest';

import { stripCat } from '../src/lan/activityStrip.js';

test('categories: edits, commands, reads, failures, thinking', () => {
  assert.equal(stripCat({ kind: 'tool', tool: 'Edit', text: '' }), 'edit');
  assert.equal(stripCat({ kind: 'tool', tool: 'apply_patch', text: '' }), 'edit');
  assert.equal(stripCat({ kind: 'tool', tool: 'exec_command', text: '' }), 'run');
  assert.equal(stripCat({ kind: 'tool', tool: 'Grep', text: '' }), 'read');
  assert.equal(stripCat({ kind: 'tool', tool: 'mcp__x__y', text: '' }), 'read');
  assert.equal(stripCat({ kind: 'tool', tool: 'TodoWrite', text: '' }), 'tool');
  assert.equal(stripCat({ kind: 'result', error: true, text: '' }), 'fail');
  assert.equal(stripCat({ kind: 'result', text: '' }), null);
  assert.equal(stripCat({ kind: 'thinking', text: '' }), 'think');
});
