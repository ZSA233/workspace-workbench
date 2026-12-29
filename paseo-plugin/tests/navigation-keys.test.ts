import assert from 'node:assert/strict';
import test from 'node:test';
import { focusIndex, revealTab } from '../client/navigation-keys.ts';

test('arrows stay on the correct axis and wrap visible destinations', () => {
  const tab = (key: string, index = 0) => focusIndex({ key }, index, 6, 'horizontal');
  assert.equal(tab('ArrowLeft'), 5);
  assert.equal(tab('ArrowRight', 5), 0);
  assert.equal(tab('ArrowUp'), undefined);
  assert.equal(tab('Home', 2), 0);
  assert.equal(tab('End'), 5);
  assert.equal(tab('Tab'), undefined);
  assert.equal(focusIndex({ key: 'ArrowDown' }, 0, 1, 'vertical'), 0);
  assert.equal(focusIndex({ key: 'ArrowUp' }, 0, 4, 'vertical'), 3);
  assert.equal(focusIndex({ key: 'Tab', shiftKey: true }, 0, 4, 'vertical'), 3);
  assert.equal(focusIndex({ key: 'ArrowRight' }, 1, 4, 'vertical'), undefined);
  assert.equal(focusIndex({ key: 'End' }, 0, 0, 'vertical'), undefined);
});

test('host shortcuts, composition and unrelated key presses remain untouched', () => {
  for (const field of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey', 'isComposing', 'defaultPrevented']) {
    assert.equal(focusIndex({ key: 'ArrowRight', [field]: true }, 0, 3, 'horizontal'), undefined);
  }
  for (const key of ['Escape', 'Enter', ' ', 'a']) {
    assert.equal(focusIndex({ key }, 1, 3, 'vertical'), undefined);
  }
});

test('a selected tab scrolls only as far as necessary, including a narrow or unmeasured viewport', () => {
  assert.equal(revealTab(0, 320, 290, 72), 42);
  assert.equal(revealTab(42, 320, 220, 60), 42);
  assert.equal(revealTab(42, 320, 7, 60), 7);
  assert.equal(revealTab(42, 0, 7, 60), 42);
  assert.equal(revealTab(42, 64, 70, 77), 70);
});
