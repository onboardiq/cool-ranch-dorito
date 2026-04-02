import { Client } from '@notionhq/client';
import {
  BlockObjectRequest,
  CreatePageParameters,
} from '@notionhq/client/build/src/api-endpoints';
import { VulnerabilityReport } from './types';

export function createNotionClient(token: string): Client {
  return new Client({ auth: token });
}

export async function postVulnerabilityReport(
  notion: Client,
  databaseId: string,
  report: VulnerabilityReport
): Promise<string> {
  const { alert, dependencyInfo, usages, registryInfo, analysis, prUrl } = report;

  const severityEmoji: Record<string, string> = {
    critical: '🔴',
    high: '🟠',
    medium: '🟡',
    low: '🔵',
  };

  const emoji = severityEmoji[alert.severity] ?? '⚪';
  const title = `${emoji} ${alert.packageName} — ${alert.severity.toUpperCase()} (${alert.ghsaId})`;

  const blocks: BlockObjectRequest[] = [
    heading2('Overview'),
    richParagraph([
      bold('Package: '),
      text(alert.packageName),
      text('  |  '),
      bold('Severity: '),
      text(alert.severity.toUpperCase()),
      text('  |  '),
      bold('Dependency Type: '),
      text(dependencyInfo.type),
    ]),
    richParagraph([
      bold('Vulnerable versions: '),
      text(alert.vulnerableVersionRange),
      text('  →  '),
      bold('Patched version: '),
      text(alert.patchedVersion ?? 'No patch available'),
    ]),
    richParagraph([
      bold('CVE: '),
      text(alert.cveId ?? 'N/A'),
      text('  |  '),
      bold('GHSA: '),
      link(alert.ghsaId, alert.url),
    ]),

    divider(),
    heading2('What does this package do?'),
    paragraph(analysis.surfaceArea),

    divider(),
    heading2('How could this affect our system?'),
    paragraph(analysis.systemImpact),

    divider(),
    heading2('Vulnerability Details'),
    paragraph(alert.summary),
    paragraph(alert.description),

    divider(),
    heading2('Proposed Fix'),
    paragraph(analysis.proposedFix),

    divider(),
    heading2('Potential Side Effects'),
    ...analysis.sideEffects.map((effect) => bulletItem(effect)),

    divider(),
    heading2('Registry Info'),
    richParagraph([
      bold('Latest version: '),
      text(registryInfo.latestVersion),
      text('  |  '),
      bold('Weekly downloads: '),
      text(registryInfo.weeklyDownloads?.toLocaleString() ?? 'unknown'),
    ]),
    ...(registryInfo.deprecated
      ? [
          richParagraph([bold('⚠️ DEPRECATED: '), text(registryInfo.deprecationMessage ?? '')]),
          ...(registryInfo.suggestedReplacement
            ? [richParagraph([bold('Suggested replacement: '), text(registryInfo.suggestedReplacement)])]
            : []),
        ]
      : []),

    divider(),
    heading2('Usages in Codebase'),
    ...(usages.length === 0
      ? [paragraph('No direct import/require usages found in the source code.')]
      : usages.slice(0, 20).map((u) =>
          codeBlock(`${u.file}:${u.line}\n${u.snippet}`)
        )),
    ...(usages.length > 20
      ? [paragraph(`… and ${usages.length - 20} more usages not shown.`)]
      : []),

    divider(),
    heading2('Pull Request'),
    ...(prUrl
      ? [richParagraph([bold('PR: '), link(prUrl, prUrl)])]
      : [paragraph('No automated PR was created for this alert (manual review required).')]),
  ];

  const pageParams: CreatePageParameters = {
    parent: { database_id: databaseId },
    properties: {
      Name: { title: [{ text: { content: title } }] },
      Package: { rich_text: [{ text: { content: alert.packageName } }] },
      Severity: { select: { name: alert.severity } },
      'Dependency Type': { select: { name: dependencyInfo.type } },
      'Recommended Action': { select: { name: analysis.recommendedAction } },
      GHSA: { rich_text: [{ text: { content: alert.ghsaId } }] },
      'PR URL': prUrl
        ? { url: prUrl }
        : { url: null },
    },
    children: blocks,
  };

  const response = await notion.pages.create(pageParams);
  const pageUrl = `https://notion.so/${response.id.replace(/-/g, '')}`;
  console.log(`[notion] Created report page: ${pageUrl}`);
  return pageUrl;
}

// ---- Block builder helpers ----

function heading2(content: string): BlockObjectRequest {
  return {
    type: 'heading_2',
    heading_2: { rich_text: [{ type: 'text', text: { content } }] },
  };
}

function paragraph(content: string): BlockObjectRequest {
  return {
    type: 'paragraph',
    paragraph: { rich_text: [{ type: 'text', text: { content } }] },
  };
}

interface RichTextFragment {
  type?: 'text';
  text: { content: string; link?: { url: string } | null };
  annotations?: { bold?: boolean; code?: boolean };
}

function richParagraph(fragments: RichTextFragment[]): BlockObjectRequest {
  return {
    type: 'paragraph',
    paragraph: {
      rich_text: fragments.map((f) => ({
        type: 'text' as const,
        text: f.text,
        annotations: f.annotations ?? {},
      })),
    },
  };
}

function text(content: string): RichTextFragment {
  return { text: { content } };
}

function bold(content: string): RichTextFragment {
  return { text: { content }, annotations: { bold: true } };
}

function link(label: string, url: string): RichTextFragment {
  return { text: { content: label, link: { url } } };
}

function bulletItem(content: string): BlockObjectRequest {
  return {
    type: 'bulleted_list_item',
    bulleted_list_item: { rich_text: [{ type: 'text', text: { content } }] },
  };
}

function codeBlock(content: string): BlockObjectRequest {
  return {
    type: 'code',
    code: {
      rich_text: [{ type: 'text', text: { content } }],
      language: 'plain text',
    },
  };
}

function divider(): BlockObjectRequest {
  return { type: 'divider', divider: {} };
}
