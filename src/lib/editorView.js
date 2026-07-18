export function viewAfterPrerequisites(previousView, hasNotebook) {
  if (previousView === 'code') return 'code';
  if (previousView === 'notebook' && hasNotebook) return 'notebook';
  return hasNotebook ? 'notebook' : 'code';
}
