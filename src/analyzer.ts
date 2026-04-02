import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import {
  DependabotAlert,
  DependencyInfo,
  UsageLocation,
  PackageRegistryInfo,
  AnalysisResult,
  AnalysisResultSchema,
} from './types';

const MAX_USAGES_IN_PROMPT = 30;

export function createAnthropicClient(apiKey: string): Anthropic {
  return new Anthropic({ apiKey });
}

export async function analyzeVulnerability(
  client: Anthropic,
  alert: DependabotAlert,
  dependencyInfo: DependencyInfo,
  usages: UsageLocation[],
  registryInfo: PackageRegistryInfo
): Promise<AnalysisResult> {
  const prompt = buildPrompt(alert, dependencyInfo, usages, registryInfo);

  const message = await client.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 2048,
    messages: [{ role: 'user', content: prompt }],
  });

  const rawText = extractTextFromResponse(message);
  return parseAndValidateAnalysis(rawText, alert.packageName);
}

function buildPrompt(
  alert: DependabotAlert,
  depInfo: DependencyInfo,
  usages: UsageLocation[],
  registry: PackageRegistryInfo
): string {
  const usageSection = usages.length === 0
    ? 'No direct import/require usages found in the source code.'
    : usages
        .slice(0, MAX_USAGES_IN_PROMPT)
        .map((u) => `  ${u.file}:${u.line}  →  ${u.snippet}`)
        .join('\n') +
      (usages.length > MAX_USAGES_IN_PROMPT
        ? `\n  ... and ${usages.length - MAX_USAGES_IN_PROMPT} more usages not shown`
        : '');

  const deprecationSection = registry.deprecated
    ? `DEPRECATED: ${registry.deprecationMessage ?? 'No deprecation message provided.'}${registry.suggestedReplacement ? `\nSuggested replacement: ${registry.suggestedReplacement}` : ''}`
    : 'Not deprecated.';

  return `You are a security engineer reviewing a dependency vulnerability. Analyze the following and respond with a valid JSON object.

## Vulnerability Alert
- Package: ${alert.packageName}
- Severity: ${alert.severity}
- CVE: ${alert.cveId ?? 'N/A'}
- GHSA: ${alert.ghsaId}
- Vulnerable versions: ${alert.vulnerableVersionRange}
- Patched version: ${alert.patchedVersion ?? 'No patch available yet'}
- Summary: ${alert.summary}
- Description:
  ${alert.description}

## Dependency Information
- Type: ${depInfo.type} dependency
- Current installed version: ${depInfo.currentVersion ?? 'unknown'}
${depInfo.type === 'transitive' ? `- Required by: ${depInfo.requiredBy.join(', ')}` : ''}

## npm Registry Info
- Latest version: ${registry.latestVersion}
- Weekly downloads: ${registry.weeklyDownloads?.toLocaleString() ?? 'unknown'}
- Last published: ${registry.lastPublished ?? 'unknown'}
- ${deprecationSection}

## Usages in Codebase
${usageSection}

## Your Task
Respond ONLY with a JSON object matching this exact schema (no markdown, no explanation outside the JSON):

{
  "surfaceArea": "Plain English explanation of what this package does and which parts of the codebase use it. Write 2-3 sentences max, assume the reader is not a developer.",
  "systemImpact": "Plain English explanation of how exploiting this vulnerability could affect our specific system based on how we use the package. 2-3 sentences max.",
  "proposedFix": "Concrete, step-by-step fix. If a version bump suffices, say so. If the package must be replaced, name the replacement and describe migration effort.",
  "sideEffects": ["Array of strings, each describing one potential side effect or risk from applying the fix"],
  "isDropInReplacement": true | false | null,
  "recommendedAction": "bump-version" | "replace-package" | "manual-review",
  "explanation": "1-2 sentence summary of your reasoning for the recommended action."
}

Rules:
- isDropInReplacement: true if the replacement is API-compatible, false if it requires code changes, null if no replacement is needed or unknown.
- recommendedAction: use "bump-version" if patching by upgrading the version is sufficient; "replace-package" if the package should be swapped; "manual-review" if the situation is complex or no patch exists.
- Keep all strings in plain, non-technical English. Avoid jargon.`;
}

function extractTextFromResponse(message: Anthropic.Message): string {
  for (const block of message.content) {
    if (block.type === 'text') return block.text;
  }
  throw new Error('No text content in Claude response');
}

function parseAndValidateAnalysis(rawText: string, packageName: string): AnalysisResult {
  // Claude sometimes wraps JSON in a markdown code block — strip it
  const jsonMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)\s*```/) ??
    rawText.match(/(\{[\s\S]*\})/);

  const jsonText = jsonMatch ? jsonMatch[1] : rawText.trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error(
      `[analyzer] Failed to parse Claude response as JSON for ${packageName}.\nRaw: ${rawText.slice(0, 500)}`
    );
  }

  const result = AnalysisResultSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      `[analyzer] Claude response did not match expected schema for ${packageName}: ${JSON.stringify(result.error.issues)}`
    );
  }

  return result.data;
}

export type { AnalysisResult };
