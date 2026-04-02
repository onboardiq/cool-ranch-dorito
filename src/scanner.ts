import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { UsageLocation } from './types';

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.nuxt']);

export function scanUsages(packageName: string, repoDir: string): UsageLocation[] {
  // Prefer ripgrep if available — much faster for large repos
  if (isRipgrepAvailable()) {
    return scanWithRipgrep(packageName, repoDir);
  }
  return scanWithRegex(packageName, repoDir);
}

function isRipgrepAvailable(): boolean {
  try {
    execSync('rg --version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function scanWithRipgrep(packageName: string, repoDir: string): UsageLocation[] {
  const usages: UsageLocation[] = [];

  // Build patterns that match both ESM imports and CJS require calls
  // We escape the package name for use in regex (handles scoped packages like @org/pkg)
  const escapedName = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\/');
  const pattern = `(from\\s+['"]${escapedName}(\\/[^'"]*)?['"]|require\\(\\s*['"]${escapedName}(\\/[^'"]*)?['"]\\s*\\))`;

  try {
    const output = execSync(
      `rg --json -n "${pattern}" ${repoDir}`,
      { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 }
    );

    for (const line of output.trim().split('\n')) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.type !== 'match') continue;

        const filePath = entry.data.path.text as string;
        const ext = path.extname(filePath);
        if (!SOURCE_EXTENSIONS.includes(ext)) continue;

        usages.push({
          file: path.relative(repoDir, filePath),
          line: entry.data.line_number as number,
          snippet: (entry.data.lines.text as string).trim(),
        });
      } catch {
        // skip malformed JSON lines
      }
    }
  } catch (err: unknown) {
    // rg exits with code 1 when no matches found — that's fine
    const exitCode = (err as NodeJS.ErrnoException & { status?: number }).status;
    if (exitCode !== 1) {
      console.warn(`[scanner] ripgrep warning for ${packageName}:`, (err as Error).message);
    }
  }

  return usages;
}

function scanWithRegex(packageName: string, repoDir: string): UsageLocation[] {
  const usages: UsageLocation[] = [];
  const escapedName = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const importPattern = new RegExp(
    `(from\\s+['"]${escapedName}(\\/[^'"]*)?['"]|require\\(\\s*['"]${escapedName}(\\/[^'"]*)?['"]\\s*\\))`
  );

  walkDir(repoDir, (filePath) => {
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      const lines = content.split('\n');
      lines.forEach((lineText, idx) => {
        if (importPattern.test(lineText)) {
          usages.push({
            file: path.relative(repoDir, filePath),
            line: idx + 1,
            snippet: lineText.trim(),
          });
        }
      });
    } catch {
      // skip unreadable files
    }
  });

  return usages;
}

function walkDir(dir: string, callback: (filePath: string) => void): void {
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
      walkDir(fullPath, callback);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.includes(path.extname(entry.name))) {
      callback(fullPath);
    }
  }
}
