export function getProjectSummaryMetrics({ selectedRepo, repoData, fileOverviewData }) {
  const analyzed = fileOverviewData?.stats?.analyzedFileCount
    ?? repoData?.dependencyGraph?.stats?.analyzedFileCount
    ?? null;

  return {
    source: selectedRepo?.isLocal ? 'local' : 'github',
    files: repoData?.allFiles?.length ?? 0,
    analyzed: Number.isFinite(analyzed) ? analyzed : null,
  };
}
