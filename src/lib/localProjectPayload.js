import { isDependencySourcePath } from '../../shared/analysis/dependencyScanner.js';

export const MAX_LOCAL_ANALYSIS_BODY_BYTES = 22 * 1024 * 1024;
export const MAX_LOCAL_MODULE_BODY_BYTES = 22 * 1024 * 1024;

const encoder = new TextEncoder();

function byteLength(value) {
  return encoder.encode(value).length;
}

function serializedItem(value) {
  const json = JSON.stringify(value);
  return { value, json, bytes: byteLength(json) };
}

/**
 * Build one bounded JSON request while prioritizing compact relationship facts
 * over expensive deep-read bodies. Omitted scans/files are visible to the server
 * as missing coverage; they are never silently counted as analyzed.
 */
export function buildLocalProjectAnalysisRequest(project = {}, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? Math.floor(options.maxBytes)
    : MAX_LOCAL_ANALYSIS_BODY_BYTES;
  const textCandidates = (Array.isArray(project.textFiles) ? project.textFiles : []).map(serializedItem);
  const scanCandidates = (Array.isArray(project.dependencyScans) ? project.dependencyScans : []).map(serializedItem);
  const requiredSource = textCandidates.find((item) => isDependencySourcePath(item.value?.path));
  if (!requiredSource) throw new Error('本地项目没有可上传的深度阅读源码');

  const payload = {
    projectName: project.projectName,
    allFiles: project.allFiles,
    textFiles: [],
    dependencyScans: [],
    fingerprint: project.fingerprint,
    analysisMode: project.analysisMode,
    analysisPreference: project.analysisPreference,
    projectProfile: project.projectProfile,
  };
  let usedBytes = byteLength(JSON.stringify(payload));
  // Reserve one source file. The extra comma is conservative when it is not the
  // first retained text entry.
  const requiredReserve = requiredSource.bytes + 1;
  if (usedBytes + requiredReserve > maxBytes) {
    throw new Error(`本地项目请求超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 安全上限`);
  }

  for (const candidate of scanCandidates) {
    const delta = candidate.bytes + (payload.dependencyScans.length ? 1 : 0);
    if (usedBytes + delta + requiredReserve > maxBytes) continue;
    payload.dependencyScans.push(candidate.value);
    usedBytes += delta;
  }

  let requiredAdded = false;
  for (const candidate of textCandidates) {
    const isRequired = candidate === requiredSource;
    const delta = candidate.bytes + (payload.textFiles.length ? 1 : 0);
    const remainingReserve = requiredAdded || isRequired ? 0 : requiredReserve;
    if (usedBytes + delta + remainingReserve > maxBytes) continue;
    payload.textFiles.push(candidate.value);
    usedBytes += delta;
    if (isRequired) requiredAdded = true;
  }
  if (!requiredAdded) throw new Error('本地项目请求预算不足，无法保留最少一份源码');

  const body = JSON.stringify(payload);
  const bodyBytes = byteLength(body);
  if (bodyBytes > maxBytes) throw new Error('本地项目请求体积计算失败');
  return {
    body,
    bodyBytes,
    payload,
    omittedTextFiles: textCandidates.length - payload.textFiles.length,
    omittedDependencyScans: scanCandidates.length - payload.dependencyScans.length,
  };
}

function uniquePaths(values = []) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value))];
}

/**
 * Build the local module request independently from the project-upload shape.
 * A module drill-down needs only its scoped inventory, source bodies, and scoped
 * scan facts. Keeping the original project inventory here adds no resolution
 * value and can push JSON escaping beyond Express' 24 MB parser limit.
 */
export function buildLocalModuleAnalysisRequest(project = {}, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? Math.floor(options.maxBytes)
    : MAX_LOCAL_MODULE_BODY_BYTES;
  const explicitScope = uniquePaths(Array.isArray(project.scopeFiles) ? project.scopeFiles : []);
  const textInput = Array.isArray(project.textFiles) ? project.textFiles : [];
  const scanInput = Array.isArray(project.dependencyScans) ? project.dependencyScans : [];
  const scopeFiles = explicitScope.length
    ? explicitScope
    : uniquePaths(textInput.map((file) => file?.path));
  if (!scopeFiles.length) throw new Error('本地模块没有可分析的文件范围');

  const scope = new Set(scopeFiles);
  const textCandidates = textInput
    .filter((file) => file && scope.has(file.path) && typeof file.content === 'string')
    .map(serializedItem);
  const scanCandidates = scanInput
    .filter((scan) => scan && scope.has(scan.path))
    .map(serializedItem);
  const requiredSource = textCandidates.find((item) => isDependencySourcePath(item.value?.path));
  if (!requiredSource) throw new Error('本地模块没有可上传的源码');

  const payload = {
    projectName: project.projectName,
    allFiles: scopeFiles,
    textFiles: [],
    dependencyScans: [],
    scopeFiles,
    moduleId: project.moduleId,
    truncated: project.truncated === true,
  };
  let usedBytes = byteLength(JSON.stringify(payload));
  const requiredDelta = requiredSource.bytes;
  if (usedBytes + requiredDelta > maxBytes) {
    throw new Error(`本地模块请求超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 安全上限`);
  }
  payload.textFiles.push(requiredSource.value);
  usedBytes += requiredDelta;

  for (const candidate of textCandidates) {
    if (candidate === requiredSource) continue;
    const delta = candidate.bytes + 1;
    if (usedBytes + delta > maxBytes) continue;
    payload.textFiles.push(candidate.value);
    usedBytes += delta;
  }

  for (const candidate of scanCandidates) {
    const delta = candidate.bytes + (payload.dependencyScans.length ? 1 : 0);
    if (usedBytes + delta > maxBytes) continue;
    payload.dependencyScans.push(candidate.value);
    usedBytes += delta;
  }

  const omittedTextFiles = textCandidates.length - payload.textFiles.length;
  const omittedDependencyScans = scanCandidates.length - payload.dependencyScans.length;
  if (omittedTextFiles > 0 || omittedDependencyScans > 0) payload.truncated = true;
  const body = JSON.stringify(payload);
  const bodyBytes = byteLength(body);
  if (bodyBytes > maxBytes) throw new Error('本地模块请求体积计算失败');
  return {
    body,
    bodyBytes,
    payload,
    omittedTextFiles,
    omittedDependencyScans,
    ignoredOutOfScopeTextFiles: textInput.length - textCandidates.length,
    ignoredOutOfScopeDependencyScans: scanInput.length - scanCandidates.length,
  };
}
