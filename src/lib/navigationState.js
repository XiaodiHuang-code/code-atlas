export function showGitHubImport({ showHomePage, selectedRepo, localImportStatus }) {
  return !showHomePage && !selectedRepo && localImportStatus === 'idle';
}

export function showProjectLoading({ loading, selectedRepo, localImportStatus }) {
  return Boolean(loading && (selectedRepo || localImportStatus === 'loading'));
}
