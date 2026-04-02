import * as fs from 'fs';
import * as path from 'path';
import { DependencyInfo, DependencyType } from './types';

interface PackageJson {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface LockfilePackageV2 {
  version?: string;
  dev?: boolean;
  peer?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  requires?: Record<string, string>;
}

interface PackageLockV2 {
  lockfileVersion: number;
  packages?: Record<string, LockfilePackageV2>;
  dependencies?: Record<string, { version: string; requires?: Record<string, string> }>;
}

const IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.nuxt', '.turbo',
]);

export function resolveDependencyInfo(
  packageName: string,
  repoDir: string
): DependencyInfo {
  const packageJsonPaths = findAllPackageJsonFiles(repoDir);

  // Track which workspaces (relative pkg paths) declare this dep, and at what type
  const workspaces: string[] = [];
  let resolvedType: DependencyType = 'unknown';

  // Priority: direct > dev > peer (if found in any workspace, it's not transitive)
  const typeRank: Record<DependencyType, number> = {
    direct: 0, dev: 1, peer: 2, transitive: 3, unknown: 4,
  };

  for (const absPath of packageJsonPaths) {
    let pkg: PackageJson;
    try {
      pkg = JSON.parse(fs.readFileSync(absPath, 'utf-8')) as PackageJson;
    } catch {
      continue;
    }

    const relPath = path.relative(repoDir, absPath);
    let foundType: DependencyType | null = null;

    if (pkg.dependencies?.[packageName]) foundType = 'direct';
    else if (pkg.devDependencies?.[packageName]) foundType = 'dev';
    else if (pkg.peerDependencies?.[packageName]) foundType = 'peer';

    if (foundType) {
      workspaces.push(relPath);
      if (typeRank[foundType] < typeRank[resolvedType]) {
        resolvedType = foundType;
      }
    }
  }

  if (workspaces.length > 0) {
    // Found in at least one workspace's direct/dev/peer deps
    const version = resolveCurrentVersion(packageName, repoDir);
    return { name: packageName, type: resolvedType, currentVersion: version, requiredBy: [], workspaces };
  }

  // Not declared anywhere — look for it as a transitive dep in the lockfile
  const requiredBy = findTransitiveParents(packageName, repoDir);
  if (requiredBy.length > 0) {
    const version = resolveCurrentVersion(packageName, repoDir);
    return { name: packageName, type: 'transitive', currentVersion: version, requiredBy, workspaces: [] };
  }

  return { name: packageName, type: 'unknown', currentVersion: null, requiredBy: [], workspaces: [] };
}

/**
 * Walk the repo directory tree and return absolute paths to every package.json,
 * skipping common non-source directories.
 */
export function findAllPackageJsonFiles(repoDir: string): string[] {
  const results: string[] = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (IGNORE_DIRS.has(entry.name)) continue;

      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name === 'package.json') {
        results.push(fullPath);
      }
    }
  }

  walk(repoDir);
  return results;
}

/**
 * Resolve the currently installed version of a package from the root lockfile.
 * In an npm workspaces monorepo there is a single root package-lock.json.
 */
function resolveCurrentVersion(packageName: string, repoDir: string): string | null {
  // Prefer the root lockfile; some monorepo tools hoist everything there
  const lockfilePath = path.join(repoDir, 'package-lock.json');
  if (!fs.existsSync(lockfilePath)) return null;

  try {
    const lockfile: PackageLockV2 = JSON.parse(fs.readFileSync(lockfilePath, 'utf-8'));

    if (lockfile.lockfileVersion >= 2 && lockfile.packages) {
      // In a workspaces monorepo the hoisted install lives at node_modules/<name>
      const key = `node_modules/${packageName}`;
      if (lockfile.packages[key]?.version) return lockfile.packages[key].version ?? null;

      // Fallback: scan all workspace-scoped installs
      // e.g. "packages/app/node_modules/<name>"
      for (const [k, v] of Object.entries(lockfile.packages)) {
        if (k.endsWith(`/node_modules/${packageName}`)) return v.version ?? null;
      }
    }

    if (lockfile.dependencies) {
      return lockfile.dependencies[packageName]?.version ?? null;
    }
  } catch {
    // malformed lockfile
  }

  return null;
}

function findTransitiveParents(packageName: string, repoDir: string): string[] {
  const lockfilePath = path.join(repoDir, 'package-lock.json');
  if (!fs.existsSync(lockfilePath)) return [];

  try {
    const lockfile: PackageLockV2 = JSON.parse(fs.readFileSync(lockfilePath, 'utf-8'));
    const parents: string[] = [];

    if (lockfile.lockfileVersion >= 2 && lockfile.packages) {
      for (const [key, pkg] of Object.entries(lockfile.packages)) {
        if (!key || key === `node_modules/${packageName}`) continue;

        const deps = {
          ...pkg.dependencies,
          ...pkg.devDependencies,
          ...pkg.peerDependencies,
          ...pkg.requires,
        };

        if (deps[packageName]) {
          const parentName = key.replace(/^.*node_modules\//, '');
          parents.push(parentName);
        }
      }
    } else if (lockfile.dependencies) {
      for (const [name, dep] of Object.entries(lockfile.dependencies)) {
        if (dep.requires?.[packageName]) {
          parents.push(name);
        }
      }
    }

    return [...new Set(parents)];
  } catch {
    return [];
  }
}
