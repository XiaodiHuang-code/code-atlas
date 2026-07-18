import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCallTreeAction } from '../../src/lib/callTreeAction.js';

test('registers a Monaco command id that CodeLens can invoke and forwards the function key', async () => {
  let descriptor;
  let selected;
  const disposable = { dispose() {} };
  const editor = {
    getId: () => 'editor-7',
    addAction: (value) => { descriptor = value; return disposable; },
  };
  const registered = registerCallTreeAction(editor, (funcKey) => { selected = funcKey; });
  assert.equal(registered.commandId, 'editor-7:code-atlas.show-call-info');
  assert.equal(registered.disposable, disposable);
  await descriptor.run(editor, 'Service.run');
  assert.equal(selected, 'Service.run');
});
