import { Octokit } from '@octokit/rest';
import { DependabotAlert } from '../types';

export function createOctokitClient(token: string): Octokit {
  return new Octokit({ auth: token });
}

export async function fetchDependabotAlerts(
  octokit: Octokit,
  owner: string,
  repo: string
): Promise<DependabotAlert[]> {
  const alerts: DependabotAlert[] = [];
  let page = 1;

  while (true) {
    const response = await octokit.rest.dependabot.listAlertsForRepo({
      owner,
      repo,
      state: 'open',
      per_page: 100,
      page,
    });

    if (response.data.length === 0) break;

    for (const alert of response.data) {
      const advisory = alert.security_advisory;
      const vulnerability = alert.security_vulnerability;

      alerts.push({
        number: alert.number,
        state: alert.state,
        severity: (advisory.severity as DependabotAlert['severity']) ?? 'medium',
        packageName: vulnerability.package.name,
        packageEcosystem: vulnerability.package.ecosystem,
        vulnerableVersionRange: vulnerability.vulnerable_version_range ?? '',
        patchedVersion: vulnerability.first_patched_version?.identifier ?? null,
        cveId: advisory.cve_id ?? null,
        ghsaId: advisory.ghsa_id,
        summary: advisory.summary,
        description: advisory.description ?? '',
        url: alert.html_url,
      });
    }

    if (response.data.length < 100) break;
    page++;
  }

  return alerts;
}

export interface PROptions {
  owner: string;
  repo: string;
  title: string;
  body: string;
  head: string;
  base: string;
}

export async function createPullRequest(
  octokit: Octokit,
  options: PROptions
): Promise<string> {
  const response = await octokit.rest.pulls.create({
    owner: options.owner,
    repo: options.repo,
    title: options.title,
    body: options.body,
    head: options.head,
    base: options.base,
  });

  return response.data.html_url;
}

export async function getDefaultBranch(
  octokit: Octokit,
  owner: string,
  repo: string
): Promise<string> {
  const response = await octokit.rest.repos.get({ owner, repo });
  return response.data.default_branch;
}
