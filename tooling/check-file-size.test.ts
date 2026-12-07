import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildBaseline,
	collectSourceLineCounts,
	countLines,
	DEFAULT_MAX_LINES,
	evaluateFileSizes,
	shouldCheckFile,
} from "./check-file-size.mts";

const tempDirs: string[] = [];

function createTempRepo() {
	const dir = mkdtempSync(join(tmpdir(), "wr-file-size-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("countLines", () => {
	it("counts LF and CRLF identically without inflating trailing newlines", () => {
		expect(countLines("")).toBe(0);
		expect(countLines("\n")).toBe(1);
		expect(countLines("\r\n")).toBe(1);
		expect(countLines("a\nb")).toBe(2);
		expect(countLines("a\nb\n")).toBe(2);
		expect(countLines("a\r\nb\r\n")).toBe(2);
	});
});

describe("shouldCheckFile", () => {
	it("includes non-test TS/TSX source files and skips tests, declarations, and generated files", () => {
		expect(shouldCheckFile("apps/web/src/foo.tsx")).toBe(true);
		expect(shouldCheckFile("packages/api/src/bar.ts")).toBe(true);
		expect(shouldCheckFile("tooling/check-file-size.mts")).toBe(true);
		expect(shouldCheckFile("apps/web/src/foo.test.tsx")).toBe(false);
		expect(shouldCheckFile("apps/web/src/foo.spec.ts")).toBe(false);
		expect(shouldCheckFile("packages/resume/src/types.d.ts")).toBe(false);
		expect(shouldCheckFile("apps/web/src/routeTree.gen.ts")).toBe(false);
		expect(shouldCheckFile("packages/resume/src/china-job-rules/snapshot.ts")).toBe(false);
		expect(shouldCheckFile("tests/e2e/specs/auth.spec.ts")).toBe(false);
	});
});

describe("evaluateFileSizes", () => {
	it("blocks new files over maxLines and baseline files that grow, while reporting shrinkage", () => {
		const counts = new Map<string, number>([
			["apps/web/src/ok.ts", 120],
			["apps/web/src/new-big.ts", DEFAULT_MAX_LINES + 1],
			["apps/web/src/same-big.ts", 600],
			["apps/web/src/grew-big.ts", 605],
			["apps/web/src/shrunk-big.ts", 550],
			["apps/web/src/cleared-big.ts", 390],
		]);
		const baseline = {
			maxLines: DEFAULT_MAX_LINES,
			files: {
				"apps/web/src/same-big.ts": 600,
				"apps/web/src/grew-big.ts": 600,
				"apps/web/src/shrunk-big.ts": 580,
				"apps/web/src/cleared-big.ts": 450,
				"apps/web/src/deleted-big.ts": 500,
			},
		};

		const { violations, improvements } = evaluateFileSizes(counts, baseline);
		expect(violations).toEqual([
			{ kind: "grown", path: "apps/web/src/grew-big.ts", lines: 605, limit: 600 },
			{ kind: "new", path: "apps/web/src/new-big.ts", lines: DEFAULT_MAX_LINES + 1, limit: DEFAULT_MAX_LINES },
		]);
		expect(improvements).toEqual([
			{ kind: "cleared", path: "apps/web/src/cleared-big.ts", lines: 390, previous: 450 },
			{ kind: "shrunk", path: "apps/web/src/shrunk-big.ts", lines: 550, previous: 580 },
			{ kind: "removed", path: "apps/web/src/deleted-big.ts", previous: 500 },
		]);
	});
});

describe("collectSourceLineCounts and buildBaseline", () => {
	it("walks workspace roots, ignores dist/node_modules, and sorts baseline keys", () => {
		const root = createTempRepo();
		mkdirSync(join(root, "apps/web/src"), { recursive: true });
		mkdirSync(join(root, "apps/web/dist"), { recursive: true });
		mkdirSync(join(root, "packages/a/src"), { recursive: true });
		writeFileSync(join(root, "apps/web/src/big.ts"), "x\n".repeat(12));
		writeFileSync(join(root, "apps/web/src/big.test.ts"), "x\n".repeat(30));
		writeFileSync(join(root, "apps/web/dist/bundle.ts"), "x\n".repeat(50));
		writeFileSync(join(root, "packages/a/src/small.ts"), "x\n".repeat(5));

		const counts = collectSourceLineCounts(root);
		expect(Array.from(counts.entries())).toEqual([
			["apps/web/src/big.ts", 12],
			["packages/a/src/small.ts", 5],
		]);
		expect(buildBaseline(counts, 10)).toEqual({
			maxLines: 10,
			files: { "apps/web/src/big.ts": 12 },
		});
	});
});
