export function projectArchitectureIndex(repoData, fileOverviewData) {
  return fileOverviewData?.architectureIndex
    || repoData?.architectureIndex
    || repoData?.dependencyGraph?.architectureIndex
    || null;
}

export function effectiveProjectMode(index, preference = 'auto') {
  if (preference === 'architecture' || preference === 'standard') return preference;
  return index?.profile?.recommendedMode === 'architecture' ? 'architecture' : 'standard';
}

export function moduleSourceFiles(module, overview) {
  const sourceSet = new Set(overview?.files || overview?.allPyFiles || []);
  return [...new Set((module?.files || []).filter((filePath) => sourceSet.has(filePath)))].sort();
}

function count(record) {
  return Object.values(record || {}).reduce((total, values) => total + (values?.length || 0), 0);
}

export function scopeDependencyGraph(overview, module) {
  if (!overview || !module) return null;
  const files = moduleSourceFiles(module, overview);
  const fileSet = new Set(files);
  const dependencies = Object.fromEntries(files.map((filePath) => [
    filePath,
    [...new Set(overview.dependencies?.[filePath] || [])].filter((target) => fileSet.has(target)),
  ]));
  const externalDependencies = Object.fromEntries(files.flatMap((filePath) => {
    const values = overview.externalDependencies?.[filePath] || [];
    return values.length ? [[filePath, values]] : [];
  }));
  const unresolvedImports = Object.fromEntries(files.flatMap((filePath) => {
    const values = overview.unresolvedImports?.[filePath] || [];
    return values.length ? [[filePath, values]] : [];
  }));
  const analyzedFromGraph = files.filter((filePath) => overview.fileInfos?.some((item) => item.path === filePath)).length;
  const analyzed = analyzedFromGraph || (Number.isFinite(module.stats?.analyzedSourceFileCount)
    ? module.stats.analyzedSourceFileCount
    : 0);

  return {
    ...overview,
    files,
    allPyFiles: files,
    dependencies,
    externalDependencies,
    unresolvedImports,
    cycles: (overview.cycles || []).filter((cycle) => cycle.every((filePath) => fileSet.has(filePath))),
    fileInfos: (overview.fileInfos || []).filter((item) => fileSet.has(item.path)),
    callTreeData: null,
    architectureScope: {
      moduleId: module.id,
      moduleName: module.name,
      root: module.root,
      complete: analyzed >= files.length,
    },
    stats: {
      ...(overview.stats || {}),
      fileCount: files.length,
      analyzedFileCount: analyzed,
      edgeCount: count(dependencies),
      externalCount: count(externalDependencies),
      unresolvedCount: count(unresolvedImports),
      cycleCount: (overview.cycles || []).filter((cycle) => cycle.every((filePath) => fileSet.has(filePath))).length,
      truncated: analyzed < files.length,
    },
    coverage: {
      ...(overview.coverage || {}),
      analyzed,
      total: files.length,
      mode: 'module-scope',
      moduleId: module.id,
    },
    descriptions: null,
    aiDescriptionStatus: 'pending',
  };
}
