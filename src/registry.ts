import { PackageRegistryInfo } from './types';

const NPM_REGISTRY = 'https://registry.npmjs.org';
const NPM_DOWNLOADS_API = 'https://api.npmjs.org/downloads/point/last-week';

interface NpmPackageData {
  name: string;
  description?: string;
  'dist-tags'?: { latest?: string };
  time?: Record<string, string>;
  versions?: Record<string, { deprecated?: string }>;
  repository?: { url?: string } | string;
  bugs?: { url?: string };
  homepage?: string;
}

interface NpmDownloadsResponse {
  downloads?: number;
}

export async function fetchPackageInfo(packageName: string): Promise<PackageRegistryInfo> {
  const encodedName = encodeURIComponent(packageName).replace('%40', '@').replace('%2F', '/');

  let data: NpmPackageData;
  try {
    const response = await fetch(`${NPM_REGISTRY}/${encodedName}`);
    if (!response.ok) {
      throw new Error(`npm registry returned ${response.status} for ${packageName}`);
    }
    data = (await response.json()) as NpmPackageData;
  } catch (err) {
    console.warn(`[registry] Failed to fetch npm data for ${packageName}:`, (err as Error).message);
    return buildUnknownInfo(packageName);
  }

  const latestVersion = data['dist-tags']?.latest ?? 'unknown';
  const latestVersionData = data.versions?.[latestVersion];
  const deprecated = !!latestVersionData?.deprecated;
  const deprecationMessage = latestVersionData?.deprecated ?? null;

  const suggestedReplacement = deprecated
    ? extractSuggestedReplacement(deprecationMessage)
    : null;

  const repositoryUrl = extractRepositoryUrl(data.repository);

  const lastPublished = data.time?.[latestVersion] ?? null;

  const weeklyDownloads = await fetchWeeklyDownloads(packageName);

  return {
    name: packageName,
    latestVersion,
    description: data.description ?? '',
    deprecated,
    deprecationMessage: deprecationMessage ?? null,
    suggestedReplacement,
    repositoryUrl,
    weeklyDownloads,
    lastPublished,
  };
}

async function fetchWeeklyDownloads(packageName: string): Promise<number | null> {
  try {
    const encodedName = encodeURIComponent(packageName);
    const response = await fetch(`${NPM_DOWNLOADS_API}/${encodedName}`);
    if (!response.ok) return null;
    const data = (await response.json()) as NpmDownloadsResponse;
    return data.downloads ?? null;
  } catch {
    return null;
  }
}

function extractSuggestedReplacement(deprecationMessage: string | null | undefined): string | null {
  if (!deprecationMessage) return null;

  // Common patterns in deprecation messages that reference a replacement package
  const patterns = [
    /use\s+([`'"]?[@\w\/-]+[`'"]?)\s+instead/i,
    /replaced?\s+by\s+([`'"]?[@\w\/-]+[`'"]?)/i,
    /migrate\s+to\s+([`'"]?[@\w\/-]+[`'"]?)/i,
    /please\s+use\s+([`'"]?[@\w\/-]+[`'"]?)/i,
  ];

  for (const pattern of patterns) {
    const match = deprecationMessage.match(pattern);
    if (match?.[1]) {
      // Strip surrounding quotes/backticks
      return match[1].replace(/^[`'"]+|[`'"]+$/g, '');
    }
  }

  return null;
}

function extractRepositoryUrl(
  repository: NpmPackageData['repository']
): string | null {
  if (!repository) return null;
  if (typeof repository === 'string') return repository;
  return repository.url ?? null;
}

function buildUnknownInfo(packageName: string): PackageRegistryInfo {
  return {
    name: packageName,
    latestVersion: 'unknown',
    description: '',
    deprecated: false,
    deprecationMessage: null,
    suggestedReplacement: null,
    repositoryUrl: null,
    weeklyDownloads: null,
    lastPublished: null,
  };
}
