import { z } from 'zod';

export const DependabotAlertSchema = z.object({
  number: z.number(),
  state: z.string(),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  packageName: z.string(),
  packageEcosystem: z.string(),
  vulnerableVersionRange: z.string(),
  patchedVersion: z.string().nullable(),
  cveId: z.string().nullable(),
  ghsaId: z.string(),
  summary: z.string(),
  description: z.string(),
  url: z.string(),
});

export type DependabotAlert = z.infer<typeof DependabotAlertSchema>;

export type DependencyType = 'direct' | 'dev' | 'peer' | 'transitive' | 'unknown';

export const DependencyInfoSchema = z.object({
  name: z.string(),
  type: z.enum(['direct', 'dev', 'peer', 'transitive', 'unknown']),
  currentVersion: z.string().nullable(),
  requiredBy: z.array(z.string()),
  // Relative paths to every package.json in the monorepo that declares this dep
  workspaces: z.array(z.string()),
});

export type DependencyInfo = z.infer<typeof DependencyInfoSchema>;

export const UsageLocationSchema = z.object({
  file: z.string(),
  line: z.number(),
  snippet: z.string(),
});

export type UsageLocation = z.infer<typeof UsageLocationSchema>;

export const PackageRegistryInfoSchema = z.object({
  name: z.string(),
  latestVersion: z.string(),
  description: z.string(),
  deprecated: z.boolean(),
  deprecationMessage: z.string().nullable(),
  suggestedReplacement: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  weeklyDownloads: z.number().nullable(),
  lastPublished: z.string().nullable(),
});

export type PackageRegistryInfo = z.infer<typeof PackageRegistryInfoSchema>;

export const AnalysisResultSchema = z.object({
  surfaceArea: z.string(),
  systemImpact: z.string(),
  proposedFix: z.string(),
  sideEffects: z.array(z.string()),
  isDropInReplacement: z.boolean().nullable(),
  recommendedAction: z.enum(['bump-version', 'replace-package', 'manual-review']),
  explanation: z.string(),
});

export type AnalysisResult = z.infer<typeof AnalysisResultSchema>;

export interface VulnerabilityReport {
  alert: DependabotAlert;
  dependencyInfo: DependencyInfo;
  usages: UsageLocation[];
  registryInfo: PackageRegistryInfo;
  analysis: AnalysisResult;
  prUrl: string | null;
  notionPageUrl: string | null;
}
