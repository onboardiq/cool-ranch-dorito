import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import simpleGit, { SimpleGit } from 'simple-git';
import { DependabotAlert, AnalysisResult, DependencyInfo } from './types';
import { findAllPackageJsonFiles } from './resolver';

export interface FixResult {
  branchName: string;
  repoDir: string;
  commitSha: string;
  cleanup: () => void;
}

export interface FixOptions {
  owner: string;
  repo: string;
  token: string;
  alert: DependabotAlert;
  analysis: AnalysisResult;
  dependencyInfo: DependencyInfo;
  defaultBranch: string;
}

export async function applyFix(options: FixOptions): Promise<FixResult> {
  const { owner, repo, token, alert, analysis, dependencyInfo, defaultBranch } = options;

  if (analysis.recommendedAction !== 'bump-version') {
    throw new Error(
      `[fixer] Automated fix is only supported for 'bump-version'. ` +
      `This alert requires '${analysis.recommendedAction}' — skipping automated fix.`
    );
  }

  if (!alert.patchedVersion) {
    throw new Error(`[fixer] No patched version available for ${alert.packageName}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-fix-'));
  const cleanup = () => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };

  try {
    // Clone via HTTPS with token auth
    const cloneUrl = `https://x-access-token:${token}@github.com/${owner}/${repo}.git`;
    const git: SimpleGit = simpleGit();
    await git.clone(cloneUrl, tmpDir, ['--depth', '1', '--branch', defaultBranch]);

    const repoGit = simpleGit(tmpDir);

    // Configure git identity for the commit
    await repoGit.addConfig('user.name', 'dependabot-fix-bot');
    await repoGit.addConfig('user.email', 'bot@github-actions');

    const branchName = buildBranchName(alert);
    await repoGit.checkoutLocalBranch(branchName);

    // Apply the version bump across all workspace package.json files
    const bumpedFiles = bumpPackageVersionsInMonorepo(
      tmpDir,
      alert.packageName,
      alert.patchedVersion,
      dependencyInfo.workspaces
    );

    // Regenerate the root lockfile (npm workspaces hoists everything)
    console.log(`[fixer] Running npm install in ${tmpDir}...`);
    execSync('npm install --package-lock-only', {
      cwd: tmpDir,
      stdio: 'inherit',
      timeout: 120_000,
    });

    // Stage all bumped package.json files + the root lockfile
    const filesToCommit = [...bumpedFiles, 'package-lock.json'];
    await repoGit.add(filesToCommit);
    const commitResult = await repoGit.commit(
      `fix: bump ${alert.packageName} to ${alert.patchedVersion}\n\nResolves ${alert.ghsaId}${alert.cveId ? ` (${alert.cveId})` : ''}`
    );

    const commitSha = commitResult.commit;

    // Push the branch
    await repoGit.push('origin', branchName);

    return { branchName, repoDir: tmpDir, commitSha, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * Bumps the version of packageName in every package.json across the monorepo.
 *
 * workspaceRelPaths: relative paths recorded by the resolver (e.g. ["package.json",
 * "packages/api/package.json"]). When empty (transitive dep), we fall back to scanning
 * every package.json in the repo so we don't miss pinned overrides.
 *
 * Returns the list of relative paths that were actually modified (for git add).
 */
function bumpPackageVersionsInMonorepo(
  repoDir: string,
  packageName: string,
  targetVersion: string,
  workspaceRelPaths: string[]
): string[] {
  // Decide which files to inspect
  const absolutePaths: string[] =
    workspaceRelPaths.length > 0
      ? workspaceRelPaths.map((rel) => path.join(repoDir, rel))
      : findAllPackageJsonFiles(repoDir);

  const modified: string[] = [];

  for (const absPath of absolutePaths) {
    let raw: string;
    let pkg: Record<string, unknown>;
    try {
      raw = fs.readFileSync(absPath, 'utf-8');
      pkg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }

    let changed = false;
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      const section = pkg[field] as Record<string, string> | undefined;
      if (section?.[packageName]) {
        const prefix = section[packageName].match(/^[\^~>=<]+/)?.[0] ?? '';
        section[packageName] = `${prefix}${targetVersion}`;
        changed = true;
      }
    }

    if (changed) {
      fs.writeFileSync(absPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
      const relPath = path.relative(repoDir, absPath);
      console.log(`[fixer] Bumped ${packageName} → ${targetVersion} in ${relPath}`);
      modified.push(relPath);
    }
  }

  if (modified.length === 0) {
    throw new Error(
      `[fixer] ${packageName} not found in any package.json in the repo. ` +
      `It may be a transitive dependency — manual intervention required.`
    );
  }

  return modified;
}

export function buildBranchName(alert: DependabotAlert): string {
  const safeName = alert.packageName.replace(/[^a-zA-Z0-9-]/g, '-');
  const safeVersion = (alert.patchedVersion ?? 'latest').replace(/[^a-zA-Z0-9.-]/g, '-');
  return `dependabot-fix/${safeName}-${safeVersion}`;
}

export function buildPRBody(
  alert: DependabotAlert,
  analysis: AnalysisResult
): string {
  const sideEffects = analysis.sideEffects.map((s) => `- ${s}`).join('\n');

  return `## Security Fix: ${alert.packageName}

**Severity:** ${alert.severity.toUpperCase()}
**GHSA:** [${alert.ghsaId}](${alert.url})${alert.cveId ? `\n**CVE:** ${alert.cveId}` : ''}

---

### What is the vulnerability?
${alert.summary}

### What does this package do?
${analysis.surfaceArea}

### How could this affect our system?
${analysis.systemImpact}

### Proposed fix
${analysis.proposedFix}

### Potential side effects
${sideEffects || '- None identified'}

---
*This PR was created automatically by the Dependabot Fix Bot.*`;
}
