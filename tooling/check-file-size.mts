import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const DEFAULT_MAX_LINES = 400;
const SCAN_ROOTS = ["apps", "packages", "tooling"] as const;
const IGNORED_DIRS = new Set([".git", ".turbo", "coverage", "dist", "node_modules", "reports"]);
const GENERATED_FILES = new Set(["apps/web/src/routeTree.gen.ts", "packages/resume/src/china-job-rules/snapshot.ts"]);
const SOURCE_EXT_PATTERN = /\.(?:[cm]?ts|tsx)$/;
const IGNORED_FILE_PATTERN = /(?:\.d\.[cm]?ts|\.(?:test|spec)\.[cm]?tsx?)$/;

export type FileSizeBaseline = {
	maxLines: number;
	files: Record<string, number>;
};

export type FileSizeViolation =
	| { kind: "new"; path: string; lines: number; limit: number }
	| { kind: "grown"; path: string; lines: number; limit: number };

export type FileSizeImprovement =
	| { kind: "shrunk"; path: string; lines: number; previous: number }
	| { kind: "cleared"; path: string; lines: number; previous: number }
	| { kind: "removed"; path: string; previous: number };

export function countLines(content: string): number {
	if (content.length === 0) return 0;
	const withoutTrailingNewline = content.endsWith("\r\n")
		? content.slice(0, -2)
		: content.endsWith("\n")
			? content.slice(0, -1)
			: content;
	return withoutTrailingNewline.length === 0 ? 1 : withoutTrailingNewline.split(/\r?\n/).length;
}

export function shouldCheckFile(relativePath: string): boolean {
	const normalized = relativePath.replaceAll("\\", "/");
	const inScanRoot = SCAN_ROOTS.some((root) => normalized.startsWith(`${root}/`));
	if (!inScanRoot) return false;
	if (GENERATED_FILES.has(normalized)) return false;
	if (!SOURCE_EXT_PATTERN.test(normalized)) return false;
	return !IGNORED_FILE_PATTERN.test(normalized);
}

export function collectSourceLineCounts(repoRoot: string): Map<string, number> {
	const counts = new Map<string, number>();

	function walk(dir: string) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (!IGNORED_DIRS.has(entry.name)) walk(join(dir, entry.name));
				continue;
			}
			if (!entry.isFile()) continue;
			const fullPath = join(dir, entry.name);
			const relPath = relative(repoRoot, fullPath).replaceAll("\\", "/");
			if (!shouldCheckFile(relPath)) continue;
			counts.set(relPath, countLines(readFileSync(fullPath, "utf8")));
		}
	}

	for (const root of SCAN_ROOTS) {
		const target = join(repoRoot, root);
		try {
			walk(target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}

	return counts;
}

export function evaluateFileSizes(counts: Map<string, number>, baseline: FileSizeBaseline) {
	const violations: FileSizeViolation[] = [];
	const improvements: FileSizeImprovement[] = [];

	for (const [path, lines] of Array.from(counts.entries()).sort(([a], [b]) => a.localeCompare(b))) {
		const previous = Object.hasOwn(baseline.files, path) ? baseline.files[path] : undefined;
		if (previous === undefined) {
			if (lines > baseline.maxLines) {
				violations.push({ kind: "new", path, lines, limit: baseline.maxLines });
			}
			continue;
		}
		if (lines > previous) {
			violations.push({ kind: "grown", path, lines, limit: previous });
		} else if (lines <= baseline.maxLines) {
			improvements.push({ kind: "cleared", path, lines, previous });
		} else if (lines < previous) {
			improvements.push({ kind: "shrunk", path, lines, previous });
		}
	}

	for (const [path, previous] of Object.entries(baseline.files).sort(([a], [b]) => a.localeCompare(b))) {
		if (!counts.has(path)) {
			improvements.push({ kind: "removed", path, previous });
		}
	}

	return { violations, improvements };
}

export function buildBaseline(counts: Map<string, number>, maxLines: number): FileSizeBaseline {
	const files: Record<string, number> = {};
	for (const [path, lines] of Array.from(counts.entries()).sort(([a], [b]) => a.localeCompare(b))) {
		if (lines > maxLines) files[path] = lines;
	}
	return { maxLines, files };
}

function main() {
	const { values } = parseArgs({
		options: {
			baseline: { type: "string", default: "tooling/file-size-baseline.json" },
			max: { type: "string" },
			update: { type: "boolean", default: false },
		},
	});

	const repoRoot = fileURLToPath(new URL("../", import.meta.url));
	const baselinePath = resolve(repoRoot, values.baseline);
	const counts = collectSourceLineCounts(repoRoot);

	if (values.update) {
		const maxLines = values.max ? Number.parseInt(values.max, 10) : DEFAULT_MAX_LINES;
		if (!Number.isInteger(maxLines) || maxLines <= 0) {
			throw new Error(`Invalid --max value: ${values.max}`);
		}
		const next = buildBaseline(counts, maxLines);
		writeFileSync(baselinePath, `${JSON.stringify(next, null, "\t")}\n`, "utf8");
		console.log(
			`Updated ${values.baseline}: ${Object.keys(next.files).length} files exceed ${maxLines} lines (scanned ${counts.size} source files).`,
		);
		return;
	}

	const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as FileSizeBaseline;
	const { violations, improvements } = evaluateFileSizes(counts, baseline);

	if (improvements.length > 0) {
		console.log(
			`File-size ratchet: ${improvements.length} baseline file(s) shrank or cleared <= ${baseline.maxLines} lines. Run \`pnpm check:file-size:update\` to lock in the improvement:`,
		);
		for (const item of improvements) {
			if (item.kind === "removed") console.log(`  - ${item.path} (removed; was ${item.previous})`);
			else console.log(`  - ${item.path}: ${item.previous} -> ${item.lines}`);
		}
	}

	if (violations.length > 0) {
		console.error(
			`File-size ratchet failed (${violations.length} violation(s); max ${baseline.maxLines} lines for new files):`,
		);
		for (const violation of violations) {
			const label = violation.kind === "new" ? "new file over limit" : "exceeded baseline";
			console.error(`  - ${violation.path}: ${violation.lines} lines (limit ${violation.limit}, ${label})`);
		}
		console.error("Split new logic into smaller focused modules rather than growing oversized files.");
		process.exitCode = 1;
		return;
	}

	console.log(
		`File-size ratchet passed: checked ${counts.size} source files (max ${baseline.maxLines}, ${Object.keys(baseline.files).length} grandfathered).`,
	);
}

const entryArg = process.argv[1];
if (entryArg && resolve(entryArg) === fileURLToPath(import.meta.url)) {
	main();
}
