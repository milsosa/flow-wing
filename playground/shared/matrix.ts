import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlatformReport, TestResult } from './tests.ts';

const PLATFORM_ORDER = ['sqlite', 'dbos', 'inngest', 'restate', 'cloudflare', 'aws'] as const;

const SHORT_NAMES: Record<string, string> = {
  'Cloudflare, its local runtime': 'Cloudflare',
  'AWS durable functions, their local simulator': 'AWS (sim)',
};

const shortPlatformName = (name: string) => SHORT_NAMES[name] ?? name;

const platformRank = (name: string) => {
  const lower = name.toLowerCase();
  const idx = PLATFORM_ORDER.findIndex((prefix) => lower.startsWith(prefix));
  return idx === -1 ? PLATFORM_ORDER.length : idx;
};

const escapeCell = (text: string) => text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');

const escapeInline = (text: string) => text.replace(/\r?\n/g, ' ').replaceAll('`', "'");

const capitalize = (text: string) => (text ? text[0]!.toUpperCase() + text.slice(1) : text);

function formatKnownLimit(label: string): string {
  if (label === 'right') return '✅ Right';
  if (label === 'carries on') return '✅ Carries on';
  if (label === 'waits') return '⏳ Waits';
  if (label === 'stops') return '🛑 Stops';
  if (label === 'undoes it all') return '↩️ Undoes all';
  if (label.startsWith('repeats ') && !label.includes('never undoes')) return `⚠️ ${capitalize(label)}`;
  return `❌ ${capitalize(label)}`;
}

function summarizeCell(tests: readonly TestResult[]): string {
  if (tests.length === 0) return '—';

  const failed = tests.filter((t) => t.status === 'fail');
  if (failed.length > 0) {
    if (tests.length === 1) {
      const actual = failed[0]!.actual ?? 'error';
      return `🚨 FAIL (${escapeCell(actual)})`;
    }
    return `🚨 FAIL (${failed.length}/${tests.length})`;
  }

  const active = tests.filter((t) => t.status === 'pass');
  if (active.length === 0) return '⏭️ Skipped';

  const partial = active.length < tests.length ? ` (${active.length}/${tests.length} run)` : '';
  const limits = [...new Set(active.map((t) => t.expected).filter((e) => e !== 'right'))];
  if (limits.length === 0) return `✅ Right${partial}`;
  return `${escapeCell(limits.map(formatKnownLimit).join('; '))}${partial}`;
}

export function renderMatrix(input: readonly PlatformReport[]): string {
  if (input.length === 0) return '## Durable execution platform matrix\n\n_No platform reports found._\n';

  const reports = [...input].sort(
    (a, b) => platformRank(a.platform) - platformRank(b.platform) || a.platform.localeCompare(b.platform),
  );

  // Preserve canonical row order from the reports
  const rowOrder: { row: string; label: string }[] = [];
  const seenRows = new Set<string>();
  for (const report of reports) {
    for (const result of report.results) {
      if (!seenRows.has(result.row)) {
        seenRows.add(result.row);
        rowOrder.push({ row: result.row, label: result.rowLabel });
      }
    }
  }

  const header = ['Scenario', ...reports.map((r) => escapeCell(shortPlatformName(r.platform)))];
  const sep = header.map(() => '---');
  const lines = [
    '## Durable execution platform matrix',
    '',
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
  ];

  for (const { row, label } of rowOrder) {
    const cells = reports.map((report) => summarizeCell(report.results.filter((r) => r.row === row)));
    lines.push(`| ${escapeCell(label)} | ${cells.join(' | ')} |`);
  }

  lines.push(
    '',
    '_Legend: ✅ Right / Carries on · ⏳ Waits · 🛑 Stops · ↩️ Undoes all · ⚠️ Repeats step · ❌ Known platform limit · ⏭️ Skipped · 🚨 Unexpected failure_',
  );

  const failures = reports.flatMap((report) =>
    report.results
      .filter((r) => r.status === 'fail')
      .map((r) => ({ platform: shortPlatformName(report.platform), result: r })),
  );

  if (failures.length > 0) {
    lines.push('', `<details><summary>${failures.length} unexpected failure(s)</summary>`, '');
    for (const { platform, result } of failures) {
      lines.push(
        `- **${escapeCell(platform)}** — \`${escapeInline(result.id)}\` (${escapeInline(result.title)}): expected \`${escapeInline(result.expected)}\`, got \`${escapeInline(result.actual ?? 'error')}\`${result.error ? ` — ${escapeInline(result.error.split(/\r?\n/)[0]!)}` : ''}`,
      );
    }
    lines.push('', '</details>');
  }

  return `${lines.join('\n')}\n`;
}

function collectJsonFiles(paths: readonly string[]): string[] {
  const files: string[] = [];
  for (const entry of paths) {
    if (!existsSync(entry)) continue;
    const stat = statSync(entry);
    if (stat.isDirectory()) {
      for (const child of readdirSync(entry)) {
        files.push(...collectJsonFiles([join(entry, child)]));
      }
    } else if (entry.endsWith('.json')) {
      files.push(entry);
    }
  }
  return files;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const inputs = process.argv.slice(2);
  if (inputs.length === 0) {
    console.error('Usage: node shared/matrix.ts <report.json | dir> [...]');
    process.exit(1);
  }
  const files = collectJsonFiles(inputs);
  const reports = files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as PlatformReport);
  process.stdout.write(renderMatrix(reports));
}
