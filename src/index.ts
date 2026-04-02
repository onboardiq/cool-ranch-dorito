import 'dotenv/config';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import simpleGit from 'simple-git';

import { createOctokitClient, fetchDependabotAlerts, createPullRequest, getDefaultBranch } from './github';
import { resolveDependencyInfo } from './resolver';
import { scanUsages } from './scanner';
import { fetchPackageInfo } from './registry';
import { createAnthropicClient, analyzeVulnerability } from './analyzer';
import { applyFix, buildPRBody, buildBranchName } from './fixer';
import { createNotionClient, postVulnerabilityReport } from './notion';
import { DependabotAlert, VulnerabilityReport } from './types';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

interface Config {
  ghToken: string;
  ghOwner: string;
  ghRepo: string;
  anthropicApiKey: string;
  notionToken: string;
  notionDatabaseId: string;
}

function loadConfig(): Config {
  return {
    ghToken: requireEnv('GH_TOKEN'),
    ghOwner: requireEnv('GH_OWNER'),
    ghRepo: requireEnv('GH_REPO'),
    anthropicApiKey: requireEnv('ANTHROPIC_API_KEY'),
    notionToken: requireEnv('NOTION_TOKEN'),
    notionDatabaseId: requireEnv('NOTION_DATABASE_ID'),
  };
}

async function cloneRepoForAnalysis(
  owner: string,
  repo: string,
  token: string,
  defaultBranch: string
): Promise<{ repoDir: string; cleanup: () => void }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-scan-'));
  const cloneUrl = `https://x-access-token:${token}@github.com/${owner}/${repo}.git`;
  await simpleGit().clone(cloneUrl, tmpDir, ['--depth', '1', '--branch', defaultBranch]);
  const cleanup = () => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  return { repoDir: tmpDir, cleanup };
}

async function processAlert(
  alert: DependabotAlert,
  config: Config,
  repoDir: string,
  defaultBranch: string,
  octokit: ReturnType<typeof createOctokitClient>,
  anthropic: ReturnType<typeof createAnthropicClient>,
  notion: ReturnType<typeof createNotionClient>
): Promise<VulnerabilityReport> {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`[${alert.number}] ${alert.packageName} (${alert.severity})`);
  console.log(`  GHSA: ${alert.ghsaId}  CVE: ${alert.cveId ?? 'N/A'}`);

  // 1. Dependency type resolution
  console.log('  → Resolving dependency type...');
  const dependencyInfo = resolveDependencyInfo(alert.packageName, repoDir);
  console.log(`     Type: ${dependencyInfo.type}, version: ${dependencyInfo.currentVersion ?? 'unknown'}`);

  // 2. Scan for usages
  console.log('  → Scanning codebase for usages...');
  const usages = scanUsages(alert.packageName, repoDir);
  console.log(`     Found ${usages.length} usage(s)`);

  // 3. npm registry info
  console.log('  → Fetching npm registry info...');
  const registryInfo = await fetchPackageInfo(alert.packageName);
  console.log(`     Latest: ${registryInfo.latestVersion}, deprecated: ${registryInfo.deprecated}`);

  // 4. Claude analysis
  console.log('  → Running Claude analysis...');
  const analysis = await analyzeVulnerability(anthropic, alert, dependencyInfo, usages, registryInfo);
  console.log(`     Recommended action: ${analysis.recommendedAction}`);

  // 5. Apply fix + open PR
  let prUrl: string | null = null;
  if (analysis.recommendedAction === 'bump-version' && alert.patchedVersion) {
    try {
      console.log(`  → Applying fix: bump ${alert.packageName} → ${alert.patchedVersion}...`);
      const fixResult = await applyFix({
        owner: config.ghOwner,
        repo: config.ghRepo,
        token: config.ghToken,
        alert,
        analysis,
        dependencyInfo,
        defaultBranch,
      });

      const prBody = buildPRBody(alert, analysis);
      prUrl = await createPullRequest(octokit, {
        owner: config.ghOwner,
        repo: config.ghRepo,
        title: `fix(deps): bump ${alert.packageName} to ${alert.patchedVersion}`,
        body: prBody,
        head: fixResult.branchName,
        base: defaultBranch,
      });

      console.log(`  ✓ PR created: ${prUrl}`);
      fixResult.cleanup();
    } catch (err) {
      console.warn(`  ⚠ Could not create PR: ${(err as Error).message}`);
    }
  } else {
    const reason = analysis.recommendedAction !== 'bump-version'
      ? `action is '${analysis.recommendedAction}' (manual intervention needed)`
      : 'no patched version available yet';
    console.log(`  → Skipping automated PR: ${reason}`);
  }

  // 6. Post to Notion
  console.log('  → Posting report to Notion...');
  const report: VulnerabilityReport = {
    alert,
    dependencyInfo,
    usages,
    registryInfo,
    analysis,
    prUrl,
    notionPageUrl: null,
  };

  try {
    const notionPageUrl = await postVulnerabilityReport(notion, config.notionDatabaseId, report);
    report.notionPageUrl = notionPageUrl;
    console.log(`  ✓ Notion page: ${notionPageUrl}`);
  } catch (err) {
    console.warn(`  ⚠ Could not post to Notion: ${(err as Error).message}`);
  }

  return report;
}

async function main(): Promise<void> {
  console.log('Dependabot Fix Bot starting...');

  const config = loadConfig();

  const octokit = createOctokitClient(config.ghToken);
  const anthropic = createAnthropicClient(config.anthropicApiKey);
  const notion = createNotionClient(config.notionToken);

  // Fetch alerts
  console.log(`\nFetching Dependabot alerts for ${config.ghOwner}/${config.ghRepo}...`);
  const alerts = await fetchDependabotAlerts(octokit, config.ghOwner, config.ghRepo);
  console.log(`Found ${alerts.length} open alert(s)`);

  if (alerts.length === 0) {
    console.log('No open Dependabot alerts. Exiting.');
    return;
  }

  const defaultBranch = await getDefaultBranch(octokit, config.ghOwner, config.ghRepo);
  console.log(`Default branch: ${defaultBranch}`);

  // Clone repo once for static analysis (resolver + scanner)
  console.log('\nCloning repository for analysis...');
  const { repoDir, cleanup: cleanupRepo } = await cloneRepoForAnalysis(
    config.ghOwner,
    config.ghRepo,
    config.ghToken,
    defaultBranch
  );
  console.log(`Cloned to: ${repoDir}`);

  const reports: VulnerabilityReport[] = [];
  const errors: Array<{ alert: DependabotAlert; error: Error }> = [];

  try {
    for (const alert of alerts) {
      try {
        const report = await processAlert(
          alert,
          config,
          repoDir,
          defaultBranch,
          octokit,
          anthropic,
          notion
        );
        reports.push(report);
      } catch (err) {
        console.error(`  ✗ Failed to process alert #${alert.number}: ${(err as Error).message}`);
        errors.push({ alert, error: err as Error });
      }
    }
  } finally {
    cleanupRepo();
  }

  // Summary
  console.log(`\n${'═'.repeat(60)}`);
  console.log('Summary');
  console.log(`${'═'.repeat(60)}`);
  console.log(`Total alerts:   ${alerts.length}`);
  console.log(`Processed:      ${reports.length}`);
  console.log(`PRs created:    ${reports.filter((r) => r.prUrl).length}`);
  console.log(`Notion pages:   ${reports.filter((r) => r.notionPageUrl).length}`);
  console.log(`Errors:         ${errors.length}`);

  if (errors.length > 0) {
    console.log('\nFailed alerts:');
    errors.forEach(({ alert, error }) => {
      console.log(`  #${alert.number} ${alert.packageName}: ${error.message}`);
    });
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
