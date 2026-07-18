export const CALL_TREE_ACTION_ID = 'code-atlas.show-call-info';

export function registerCallTreeAction(editor, onSelect) {
  const disposable = editor.addAction({
    id: CALL_TREE_ACTION_ID,
    label: 'Show function call details',
    run: (_, funcKey) => onSelect(funcKey),
  });
  return {
    commandId: editor.getId() + ':' + CALL_TREE_ACTION_ID,
    disposable,
  };
}
