// @vitest-environment happy-dom

import type { GuestOperation, GuestSnapshot } from "@reactive-resume/resume/guest-draft";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { GuestEditorContext } from "./context";
import type { GuestRecord } from "./storage";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { ORPCError } from "@orpc/client";
import {
	fingerprintGuestSnapshot,
	GUEST_OPERATION_TTL,
	restoreGuestSnapshot,
} from "@reactive-resume/resume/guest-draft";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { useResumeStore } from "../builder/draft";
import { useGuestEditor } from "./context";
import { GuestEditor } from "./editor";

const fixture = vi.hoisted(() => ({
	accountId: "fictional-account-a",
	freeAiDailyLimit: null as number | null,
	sessionFailed: false,
	sessionPending: false,
	openRecord: vi.fn(),
	cache: { setQueryData: vi.fn(), invalidateQueries: vi.fn() },
	readClaimKey: vi.fn(),
	removeInactive: vi.fn(),
	inactive: [] as string[],
	retrySession: vi.fn(),
	operations: new Map<string, GuestOperation>(),
	record: null as GuestRecord | null,
	lookup: vi.fn(),
	confirm: vi.fn(),
	claim: vi.fn(),
	getSession: vi.fn(),
	navigate: vi.fn(),
	retire: vi.fn(),
	backup: vi.fn(),
	consume: vi.fn(),
	write: vi.fn(),
	block: vi.fn(),
	go: vi.fn(),
	exports: {
		onDownloadPDF: vi.fn(),
		onDownloadDOCX: vi.fn(),
		onDownloadMarkdown: vi.fn(),
		onDownloadJSON: vi.fn(),
		onPrint: vi.fn(),
	},
}));

vi.mock("@lingui/react", () => ({ useLingui: () => ({ i18n: { locale: "zh-CN" } }) }));
vi.mock("usehooks-ts", () => ({ useMediaQuery: () => false }));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({
		data: { enabled: true, origin: window.location.origin, freeAiDailyLimit: fixture.freeAiDailyLimit },
	}),
	useQueryClient: () => fixture.cache,
}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => fixture.navigate,
	useRouter: () => router,
	useParams: () => ({}),
	useBlocker: vi.fn(),
	Link: ({ children, to, params }: { children: ReactNode; to: string; params?: { resumeId: string } }) => (
		<a href={params ? to.replace("$resumeId", params.resumeId) : to}>{children}</a>
	),
}));
const router = { history: { block: fixture.block, go: fixture.go } };
vi.mock("@reactive-resume/ui/components/button", () => ({
	Button: ({ variant: _variant, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => (
		<button type="button" {...props} />
	),
}));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() } }));
vi.mock("@/hooks/use-confirm", () => ({ useConfirm: () => fixture.confirm }));
vi.mock("@/dialogs/store", () => ({ useDialogStore: { getState: () => ({ open: false }) } }));
vi.mock("@/libs/auth/client", () => ({
	authClient: {
		useSession: () => ({
			data: fixture.accountId ? { user: { id: fixture.accountId, email: `${fixture.accountId}@example.test` } } : null,
			isPending: fixture.sessionPending,
			error: fixture.sessionFailed ? new Error("SESSION_UNAVAILABLE") : null,
			refetch: fixture.retrySession,
		}),
		getSession: fixture.getSession,
	},
}));
vi.mock("@/libs/orpc/client", () => ({
	client: { resume: { getGuestClaim: fixture.lookup, claimGuestDraft: fixture.claim } },
	orpc: {
		resume: {
			guestConfig: { queryOptions: () => ({}) },
			list: { queryKey: () => ["list"] },
			getById: { queryKey: ({ input }: { input: { id: string } }) => ["get", input.id] },
		},
	},
	streamClient: { resume: { updates: { subscribe: vi.fn() } } },
}));
vi.mock("../export/use-resume-export", () => ({ useResumeExport: () => fixture.exports }));
vi.mock("./writer", () => ({
	acquireGuestWriter: async () => ({ id: "editor-tab", release: vi.fn() }),
	withInactiveGuestWriters: (_writers: string[], _currentId: string, run: (inactive: string[]) => Promise<unknown>) =>
		run(fixture.inactive),
}));
vi.mock("./snapshot", async (importOriginal) => ({
	...(await importOriginal<typeof import("./snapshot")>()),
	downloadLocalBackup: fixture.backup,
}));
vi.mock("./storage", async (importOriginal) => ({
	...(await importOriginal<typeof import("./storage")>()),
	readGuestClaimKey: fixture.readClaimKey,
	readGuestRaw: async () => structuredClone(fixture.record),
	removeInactiveGuestWriters: fixture.removeInactive,
	openGuestRecord: fixture.openRecord,
	releaseGuestWriter: async () => true,
	writeGuestRecord: fixture.write,
	retireGuestRecord: fixture.retire,
	readGuestOperation: async (id: string) => structuredClone(fixture.operations.get(id) ?? null),
	putGuestOperation: async (operation: GuestOperation) => {
		await Promise.resolve();
		const old = fixture.operations.get(operation.id);
		if (old?.state === "cancelled" && operation.state !== "cancelled") throw new Error("OPERATION_CHANGED");
		fixture.operations.set(operation.id, structuredClone(operation));
	},
	consumeGuestContinuation: fixture.consume,
}));

let replacement: ReturnType<GuestEditorContext["prepareReplacement"]>;

function Shell() {
	const guest = useGuestEditor();
	const resume = useResumeStore((value) => value.resume);
	return (
		<section aria-label="测试编辑器">
			<button
				type="button"
				onClick={() => {
					if (guest) replacement = guest.prepareReplacement();
				}}
			>
				选择文件
			</button>
			<button type="button" onClick={() => void guest?.requestAction("ai")}>
				AI
			</button>
			<section aria-label="保存状态">{guest?.status}</section>
			<p>{resume?.data.basics.name}</p>
			<input
				aria-label="合成姓名"
				value={resume?.data.basics.name ?? ""}
				onChange={(event) =>
					useResumeStore.getState().updateResumeData((data) => {
						data.basics.name = event.target.value;
					})
				}
			/>
			<button type="button" onClick={() => guest?.photoBusy(true)}>
				处理照片
			</button>
			<button type="button" onClick={() => guest?.photoBusy(false)}>
				完成照片
			</button>
			<button type="button" onClick={() => void guest?.requestAction("pdf")}>
				请求PDF
			</button>
			<button type="button" onClick={() => void guest?.clear()}>
				清除
			</button>
			<button type="button" onClick={() => void guest?.backup()}>
				本机备份
			</button>
		</section>
	);
}
vi.mock("@/routes/builder/$resumeId/-components/desktop-builder-shell", () => ({ DesktopBuilderShell: Shell }));
vi.mock("@/routes/builder/$resumeId/-components/mobile-builder-shell", () => ({ MobileBuilderShell: Shell }));

const draftId = "d263408e-682d-43f2-804f-6ca610439897";
const operationId = "6cb78386-f5f4-4a89-afcf-f1643af63725";
let original: GuestRecord;
let operation: GuestOperation;

function claimResult(matchesClaimedSnapshot = true) {
	const restored = restoreGuestSnapshot(operation.snapshot);
	return {
		accountId: "fictional-account-a",
		draftId,
		revision: operation.revision,
		fingerprint: operation.fingerprint,
		matchesClaimedSnapshot,
		resume: {
			...restored,
			id: "fictional-cloud-resume",
			slug: "fictional-cloud-resume",
			tags: [],
			isLocked: false,
			isPublic: false,
			updatedAt: new Date("2026-10-13T06:00:00Z"),
		},
	};
}

async function mountEditor() {
	const view = render(<GuestEditor resumeId={draftId} operationId={operationId} />);
	await screen.findByRole("button", { name: "保存到此账号并继续" });
	return view;
}

async function clickClaim() {
	fireEvent.click(screen.getByRole("button", { name: "保存到此账号并继续" }));
	await waitFor(() => expect(fixture.claim).toHaveBeenCalled());
}

function expectLocalPreserved() {
	expect(fixture.record).toEqual(original);
	expect(useResumeStore.getState().resume?.data).toEqual(restoreGuestSnapshot(original.snapshot).data);
	expect(fixture.retire).not.toHaveBeenCalled();
}

function expectNoExport() {
	for (const action of Object.values(fixture.exports)) expect(action).not.toHaveBeenCalled();
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((accept, decline) => {
		resolve = accept;
		reject = decline;
	});
	return { promise, resolve, reject };
}

beforeEach(async () => {
	vi.resetAllMocks();
	fixture.freeAiDailyLimit = null;
	fixture.sessionFailed = false;
	fixture.sessionPending = false;
	fixture.inactive = [];
	fixture.openRecord.mockImplementation(async () => structuredClone(fixture.record));
	fixture.readClaimKey.mockResolvedValue(undefined);
	fixture.confirm.mockResolvedValue(true);
	fixture.lookup.mockResolvedValue(null);
	fixture.block.mockReturnValue(() => undefined);
	fixture.accountId = "fictional-account-a";
	fixture.operations.clear();
	fixture.getSession.mockImplementation(async () => ({ data: { user: { id: fixture.accountId } } }));
	fixture.retire.mockResolvedValue(true);
	fixture.backup.mockResolvedValue(undefined);
	fixture.consume.mockResolvedValue(true);
	fixture.write.mockImplementation(
		(base: GuestRecord, snapshot: GuestSnapshot, _writer: string, canWrite?: () => boolean) => {
			if (fixture.record?.revision !== base.revision || (canWrite && !canWrite()))
				return Promise.reject(new Error("LOCAL_VERSION_CHANGED"));
			fixture.record = { ...base, snapshot, revision: base.revision + 1, savedAt: Date.now() };
			return Promise.resolve(structuredClone(fixture.record));
		},
	);
	for (const action of Object.values(fixture.exports)) action.mockResolvedValue(undefined);
	Object.defineProperty(window, "confirm", { configurable: true, writable: true, value: vi.fn(() => true) });
	const data = structuredClone(defaultResumeData);
	data.basics.name = "虚构测试林沐";
	data.metadata.notes = "原创虚构私人备注";
	const snapshot: GuestSnapshot = {
		format: "weekly-resume-local-backup",
		version: 1,
		name: "原创虚构草稿",
		data,
		photo: { mime: "image/png", base64: "dGVzdC1waG90by1ieXRlcw==" },
	};
	original = {
		version: 1,
		draftId,
		epoch: "6e0fad74-1dfc-4161-ad78-4c8ef4c0b7e6",
		revision: 12,
		savedAt: Date.now(),
		snapshot,
		writers: ["editor-tab"],
	};
	fixture.record = structuredClone(original);
	operation = {
		id: operationId,
		draftId,
		epoch: original.epoch,
		revision: original.revision,
		snapshot,
		fingerprint: await fingerprintGuestSnapshot(snapshot),
		action: "pdf",
		createdAt: Date.now(),
		state: "confirm",
	};
	fixture.operations.set(operation.id, structuredClone(operation));
	fixture.claim.mockResolvedValue(claimResult());
});

afterEach(() => {
	cleanup();
	useResumeStore.getState().reset();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

type NavigationAttempt = {
	currentLocation: { pathname: string };
	nextLocation: { pathname: string; state: { __TSR_index: number } };
	action: string;
};
function leave(action = "BACK", targetIndex = 0) {
	const blocker = fixture.block.mock.calls.at(-1)?.[0].blockerFn as (attempt: NavigationAttempt) => Promise<boolean>;
	return blocker({
		currentLocation: { pathname: `/local-draft/edit/${draftId}` },
		nextLocation: { pathname: "/", state: { __TSR_index: targetIndex } },
		action,
	});
}

describe("guest recovery and handoff", () => {
	it.each([true, false])("offers the right way out for a cleared draft (signed in=%s)", async (signedIn) => {
		fixture.record = null;
		if (!signedIn) fixture.accountId = "";
		render(<GuestEditor resumeId={draftId} />);
		await screen.findByText("This local draft is no longer in this browser.");
		expect(screen.queryByRole("button", { name: "取回原始记录" })).toBeNull();
		if (signedIn) expect(screen.getByRole("link", { name: "Go to dashboard" })).toHaveAttribute("href", "/dashboard");
		else {
			expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth/login");
			expect(screen.getByRole("link", { name: "Create a local draft" })).toHaveAttribute("href", "/local-draft");
		}
		expect(fixture.openRecord).not.toHaveBeenCalled();
	});
	it("opens a different active draft by its actual id, without modifying it", async () => {
		render(<GuestEditor resumeId={crypto.randomUUID()} />);
		expect(await screen.findByRole("link", { name: "Open the current local draft" })).toHaveAttribute(
			"href",
			`/local-draft/edit/${draftId}`,
		);
		expect(screen.getByRole("link", { name: "Go to dashboard" })).toBeVisible();
		expect(fixture.openRecord).not.toHaveBeenCalled();
	});
	it("offers the original bytes only for an unknown stored format", async () => {
		fixture.record = { version: 99 } as unknown as GuestRecord;
		render(<GuestEditor resumeId={draftId} />);
		expect(await screen.findByRole("button", { name: "取回原始记录" })).toBeVisible();
		expect(fixture.openRecord).not.toHaveBeenCalled();
	});
	it("reviews newer local edits with the original deduplication key", async () => {
		await mountEditor();
		fireEvent.change(screen.getByLabelText("合成姓名"), { target: { value: "Updated local name" } });
		fireEvent.click(screen.getByRole("button", { name: "保存到此账号并继续" }));
		fireEvent.click(await screen.findByRole("button", { name: "Review the latest draft and continue" }));
		await waitFor(() => expect(fixture.operations.size).toBe(2));
		const updated = [...fixture.operations.values()].at(-1);
		expect(updated).toMatchObject({ draftId, revision: 13, action: "pdf", state: "confirm" });
		expect(updated?.claimId).toBeUndefined();
		expect(fixture.claim).not.toHaveBeenCalled();
	});
	it("reviews the stored revision from another tab before signing in again", async () => {
		fixture.accountId = "";
		render(<GuestEditor resumeId={draftId} operationId={operationId} />);
		const signIn = await screen.findByRole("button", { name: "Sign in to continue" });
		const updated = structuredClone(original);
		updated.revision++;
		updated.snapshot.data.basics.name = "Newer saved name";
		fixture.record = updated;
		fireEvent.click(signIn);
		fireEvent.click(await screen.findByRole("button", { name: "Review the latest draft and continue" }));
		await waitFor(() => expect(fixture.operations.size).toBe(2));
		const next = [...fixture.operations.values()].at(-1);
		expect(next).toMatchObject({ revision: updated.revision, snapshot: updated.snapshot });
		expect(next?.claimId).toBeUndefined();
		fireEvent.click(await screen.findByRole("button", { name: "Sign in to continue" }));
		await waitFor(() =>
			expect(fixture.navigate).toHaveBeenCalledWith(
				expect.objectContaining({
					to: "/auth/login",
					search: { callbackURL: `/local-draft/edit/${draftId}?operation=${next?.id}` },
				}),
			),
		);
		expect(fixture.write).not.toHaveBeenCalled();
	});
	it.each([true, false])(
		"requires a fresh recipient confirmation after an account mismatch (signed in=%s)",
		async (signedIn) => {
			fixture.operations.set(operationId, { ...operation, accountId: "former" });
			if (!signedIn) fixture.accountId = "";
			render(<GuestEditor resumeId={draftId} operationId={operationId} />);
			fireEvent.click(
				await screen.findByRole("button", {
					name: signedIn ? "Continue with the current account" : "Sign in again to continue",
				}),
			);
			await waitFor(() => expect(fixture.navigate).toHaveBeenCalled());
			const next = [...fixture.operations.values()].at(-1);
			expect(next?.id).not.toBe(operationId);
			expect(next?.claimId).toBeUndefined();
			expect(next?.accountId).toBe(signedIn ? fixture.accountId : undefined);
			if (signedIn) expect(await screen.findByText(/fictional-account-a@example.test/)).toBeVisible();
			else
				expect(fixture.navigate).toHaveBeenCalledWith({
					to: "/auth/login",
					search: { callbackURL: `/local-draft/edit/${draftId}?operation=${next?.id}` },
					ignoreBlocker: true,
				});
			expectLocalPreserved();
			expect(fixture.claim).not.toHaveBeenCalled();
		},
	);
	it("keeps the same sign-in action behind an open alert dialog and releases busy after navigation", async () => {
		fixture.accountId = "";
		render(<GuestEditor resumeId={draftId} operationId={operationId} />);
		const login = await screen.findByRole("button", { name: "Sign in to continue" });
		const dialog = document.createElement("div");
		dialog.setAttribute("role", "alertdialog");
		dialog.setAttribute("data-state", "open");
		document.body.append(dialog);
		try {
			fireEvent.click(login);
			expect(await screen.findByText("请先完成输入、编辑弹窗或照片处理。")).toBeVisible();
			expect(fixture.navigate).not.toHaveBeenCalled();
		} finally {
			dialog.remove();
		}
		fireEvent.click(login);
		await waitFor(() =>
			expect(fixture.navigate).toHaveBeenCalledWith({
				to: "/auth/login",
				search: { callbackURL: `/local-draft/edit/${draftId}?operation=${operationId}` },
				ignoreBlocker: true,
			}),
		);
		expect(login).toBeEnabled();
		expect(fixture.claim).not.toHaveBeenCalled();
	});
	it("keeps a sign-in attempt recoverable when a photo cannot be saved", async () => {
		fixture.accountId = "";
		render(<GuestEditor resumeId={draftId} operationId={operationId} />);
		const login = await screen.findByRole("button", { name: "Sign in to continue" });
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unreadable photo")));
		act(() =>
			useResumeStore.getState().updateResumeData((draft) => {
				draft.picture.url = "https://fixture.invalid/unreadable.png";
			}),
		);
		fireEvent.click(login);
		await screen.findByText(/This photo could not be read/);
		expect(login).toBeEnabled();
		expect(screen.queryByText("Review and save a new copy")).toBeNull();
		expect(fixture.navigate).not.toHaveBeenCalled();
		expect(fixture.record).toEqual(original);
	});
	it("blocks duplicate manual exports and close while a download is outstanding", async () => {
		original.writers.push("other-tab");
		fixture.record = structuredClone(original);
		await mountEditor();
		await clickClaim();
		const start = await screen.findByRole("button", { name: "Continue to download or print" });
		const download = deferred<void>();
		fixture.exports.onDownloadPDF.mockReturnValue(download.promise);
		fireEvent.compositionStart(screen.getByLabelText("合成姓名"));
		fireEvent.click(start);
		expect(await screen.findByText("请先完成输入、编辑弹窗或照片处理。")).toBeVisible();
		expectNoExport();
		fireEvent.compositionEnd(screen.getByLabelText("合成姓名"));
		fireEvent.click(start);
		fireEvent.click(start);
		await waitFor(() => expect(fixture.exports.onDownloadPDF).toHaveBeenCalledOnce());
		expect(screen.getByRole("button", { name: "关闭并继续编辑" })).toBeDisabled();
		await act(async () => download.resolve());
		expect(screen.getByRole("button", { name: "Retry download or print" })).toBeEnabled();
		expect(fixture.cache.setQueryData).toHaveBeenCalledWith(["get", "fictional-cloud-resume"], claimResult().resume);
		expect(fixture.cache.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["list"] });
		expectLocalPreserved();
	});
	it("discards only after confirmation and checks inactive writers even when a quota error blocks flush", async () => {
		fixture.inactive = ["closed-tab"];
		original.writers.push("closed-tab");
		fixture.record = structuredClone(original);
		await mountEditor();
		fixture.write.mockRejectedValue(new DOMException("Full", "QuotaExceededError"));
		fireEvent.change(screen.getByLabelText("合成姓名"), { target: { value: "Unsaved text" } });
		fixture.confirm.mockResolvedValueOnce(false);
		fireEvent.click(screen.getByRole("button", { name: "清除" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "关闭并继续编辑" })).toBeEnabled());
		expect(fixture.retire).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "清除" }));
		await waitFor(() => expect(fixture.retire).toHaveBeenCalledExactlyOnceWith(original, "editor-tab"));
		expect(fixture.removeInactive).toHaveBeenLastCalledWith(original, ["closed-tab"]);
	});
	it("preserves a newer revision even after an explicit discard", async () => {
		await mountEditor();
		fixture.record = { ...original, revision: original.revision + 1 };
		fireEvent.click(screen.getByRole("button", { name: "清除" }));
		await screen.findByText(/未清除/);
		expect(fixture.retire).not.toHaveBeenCalled();
	});
});

describe("guest navigation transaction barrier (component tests, not browser evidence)", () => {
	it("offers a guest the configured daily allowance before account sign-in", async () => {
		i18n.loadAndActivate({ locale: "en-US", messages: {} });
		fixture.freeAiDailyLimit = 17;
		fixture.accountId = "";
		render(<GuestEditor resumeId={draftId} />);
		fireEvent.click(await screen.findByRole("button", { name: "AI" }));
		expect(await screen.findByText("Sign up or sign in for 17 free AI uses per day. No API key needed.")).toBeVisible();
		expect(screen.getByRole("button", { name: "Sign in to continue" })).toBeVisible();
		expect(fixture.claim).not.toHaveBeenCalled();
	});
	it.each(["zh-CN", "fr-FR"])(
		"claims the confirmed %s snapshot without rewriting language or content",
		async (locale) => {
			// The snapshot is the latest confirmed choice, including a language changed after import.
			original.snapshot.data.metadata.page.locale = locale;
			original.snapshot.data.metadata.notes = "After import: explicit user choice";
			fixture.record = structuredClone(original);
			operation.snapshot = structuredClone(original.snapshot);
			operation.fingerprint = await fingerprintGuestSnapshot(operation.snapshot);
			fixture.operations.set(operationId, structuredClone(operation));
			fixture.claim.mockResolvedValue(claimResult());
			await mountEditor();
			await clickClaim();
			expect(fixture.claim.mock.calls[0]?.[0]).toMatchObject({
				snapshot: original.snapshot,
				fingerprint: operation.fingerprint,
			});
			expect(fixture.claim.mock.calls[0]?.[0].snapshot.data).toEqual(original.snapshot.data);
		},
	);

	it("offers a fresh session check when account verification fails", async () => {
		fixture.sessionFailed = true;
		render(<GuestEditor resumeId={draftId} operationId={operationId} />);
		fireEvent.click(await screen.findByRole("button", { name: "Check account again" }));
		expect(fixture.retrySession).toHaveBeenCalledOnce();
		expect(screen.queryByRole("button", { name: "保存到此账号并继续" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Sign in to continue" })).toBeNull();
		expect(fixture.claim).not.toHaveBeenCalled();
		expectLocalPreserved();
	});
	it("requires explicit confirmation for the current signed-in account before claiming or exporting", async () => {
		render(<GuestEditor resumeId={draftId} operationId={operationId} />);
		await screen.findByRole("button", { name: "保存到此账号并继续" });
		expect(screen.getByText(/fictional-account-a@example.test/)).toBeTruthy();
		expect(fixture.claim).not.toHaveBeenCalled();
		expectLocalPreserved();
		expectNoExport();
	});

	it("flushes a change before 500ms and waits for transaction success before allowing navigation", async () => {
		await mountEditor();
		const commit = deferred<GuestRecord>();
		fixture.write.mockReturnValueOnce(commit.promise);
		fireEvent.change(screen.getByLabelText("合成姓名"), { target: { value: "GUEST-IMMEDIATE-中文" } });
		let finished = false;
		let result!: Promise<boolean>;
		await act(async () => {
			result = leave().then((blocked) => {
				finished = true;
				return blocked;
			});
			await Promise.resolve();
		});
		await waitFor(() => expect(fixture.write).toHaveBeenCalledTimes(1));
		expect(fixture.write).toHaveBeenCalledTimes(1);
		expect(fixture.write.mock.calls[0][1].data.basics.name).toBe("GUEST-IMMEDIATE-中文");
		expect(finished).toBe(false);
		await act(async () => commit.resolve({ ...original, revision: 13, snapshot: fixture.write.mock.calls[0][1] }));
		expect(await result).toBe(false);
	});
	it("blocks navigation on failed storage and keeps the current fields available for backup", async () => {
		await mountEditor();
		fixture.write.mockRejectedValue(new Error("QUOTA"));
		fireEvent.change(screen.getByLabelText("合成姓名"), { target: { value: "GUEST-FAILED-保留" } });
		let blocked: boolean | undefined;
		await act(async () => {
			blocked = await leave();
		});
		expect(blocked).toBe(true);
		expect(screen.getByLabelText("合成姓名")).toHaveValue("GUEST-FAILED-保留");
		expect(screen.getByLabelText("保存状态")).toHaveTextContent("暂存失败");
		expect(fixture.record).toEqual(original);
		fireEvent.click(screen.getByRole("button", { name: "本机备份" }));
		await waitFor(() => expect(fixture.backup).toHaveBeenCalled());
		expect(fixture.backup.mock.calls[0][1].basics.name).toBe("GUEST-FAILED-保留");
	});
	it("keeps composition and photo processing in place without clearing or falsely saving", async () => {
		await mountEditor();
		fireEvent.compositionStart(screen.getByLabelText("合成姓名"));
		await act(async () => expect(await leave()).toBe(true));
		fireEvent.compositionEnd(screen.getByLabelText("合成姓名"));
		fireEvent.click(screen.getByText("处理照片"));
		await act(async () => expect(await leave()).toBe(true));
		fireEvent.click(screen.getByText("完成照片"));
		await act(async () => expect(await leave()).toBe(false));
		expect(fixture.write).not.toHaveBeenCalled();
	});
	it("blocks a second traversal while the first snapshot is committing and resumes only its target", async () => {
		await mountEditor();
		const commit = deferred<GuestRecord>();
		fixture.write.mockReturnValueOnce(commit.promise);
		fireEvent.change(screen.getByLabelText("合成姓名"), { target: { value: "GUEST-DOUBLE-BACK" } });
		let first!: Promise<boolean>;
		await act(async () => {
			first = leave("BACK", 1);
			await Promise.resolve();
		});
		await waitFor(() => expect(fixture.write).toHaveBeenCalledTimes(1));
		await act(async () => expect(await leave("BACK", 0)).toBe(true));
		const spy = vi.spyOn(window.history, "state", "get").mockReturnValue({ __TSR_index: 2 });
		await act(async () => commit.resolve({ ...original, revision: 13, snapshot: fixture.write.mock.calls[0][1] }));
		expect(await first).toBe(false);
		expect(fixture.go).toHaveBeenCalledExactlyOnceWith(-1, { ignoreBlocker: true });
		spy.mockRestore();
	});
	it("embeds the in-memory data-URL photo when flushing a guest edit", async () => {
		await mountEditor();
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		fireEvent.change(screen.getByLabelText("合成姓名"), { target: { value: "GUEST-PHOTO-DATA" } });
		await act(async () => expect(await leave()).toBe(false));
		expect(fetchMock).not.toHaveBeenCalled();
		expect(fixture.write.mock.calls[0][1].photo).toEqual({
			mime: "image/png",
			base64: "dGVzdC1waG90by1ieXRlcw==",
		});
		expect(fixture.write.mock.calls[0][1].data.basics.name).toBe("GUEST-PHOTO-DATA");
		vi.unstubAllGlobals();
	});
	it("preserves the previous photo and keeps pending text available when a replacement photo is unreadable", async () => {
		await mountEditor();
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		act(() => {
			useResumeStore.getState().updateResumeData((data) => {
				data.picture.url = "https://fixture.invalid/editor-blocked.png";
				data.basics.name = "GUEST-PHOTO-CORS";
			});
		});
		await act(async () => {
			expect(await leave()).toBe(true);
		});
		expect(fixture.write).not.toHaveBeenCalled();
		expect(fixture.record?.snapshot.photo).toEqual(original.snapshot.photo);
		expect(screen.getByLabelText("合成姓名")).toHaveValue("GUEST-PHOTO-CORS");
	});
	it("does not treat a skipped photo as a saved draft when storage write fails", async () => {
		await mountEditor();
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
		fixture.write.mockRejectedValue(new Error("QUOTA"));
		act(() => {
			useResumeStore.getState().updateResumeData((data) => {
				data.picture.url = "https://fixture.invalid/editor-write-fail.png";
				data.basics.name = "GUEST-PHOTO-WRITE-FAIL";
			});
		});
		let blocked: boolean | undefined;
		await act(async () => {
			blocked = await leave();
		});
		expect(blocked).toBe(true);
		expect(screen.getByLabelText("合成姓名")).toHaveValue("GUEST-PHOTO-WRITE-FAIL");
		expect(screen.getByLabelText("保存状态")).toHaveTextContent("暂存失败");
		expect(fixture.record).toEqual(original);
		fireEvent.click(screen.getByRole("button", { name: "本机备份" }));
		await waitFor(() => expect(fixture.backup).toHaveBeenCalled());
		expect(fixture.backup.mock.calls[0][1].basics.name).toBe("GUEST-PHOTO-WRITE-FAIL");
		vi.unstubAllGlobals();
	});
	it("keeps photoBusy held until every holder releases it", async () => {
		await mountEditor();
		fireEvent.click(screen.getByText("处理照片"));
		fireEvent.click(screen.getByText("处理照片"));
		await act(async () => expect(await leave()).toBe(true));
		fireEvent.click(screen.getByText("完成照片"));
		await act(async () => expect(await leave()).toBe(true));
		fireEvent.click(screen.getByText("完成照片"));
		await act(async () => expect(await leave()).toBe(false));
	});
	it("releases the local sink on unmount so another local store change cannot write the retired editor", async () => {
		const view = await mountEditor();
		view.unmount();
		useResumeStore.getState().initialize({
			...restoreGuestSnapshot(original.snapshot),
			id: draftId,
			slug: "local",
			tags: [],
			isLocked: false,
			updatedAt: new Date(),
			persistence: "local",
		});
		useResumeStore.getState().updateResumeData((data) => {
			data.basics.name = "DIFFERENT-EDITOR";
		});
		expect(fixture.write).not.toHaveBeenCalled();
	});
});

describe("local import replacement", () => {
	async function selectFile() {
		const view = render(<GuestEditor resumeId={draftId} />);
		fireEvent.click(await screen.findByRole("button", { name: "选择文件" }));
		return view;
	}
	function imported() {
		const data = structuredClone(defaultResumeData);
		data.basics.name = "Imported example";
		data.metadata.notes = "Imported private notes";
		data.picture.url = "data:image/png;base64,AQID";
		return data;
	}

	it("accepts the first resolved identity and only publishes the replacement after storage commits", async () => {
		fixture.accountId = "";
		fixture.sessionPending = true;
		const view = await selectFile();
		fixture.accountId = "fictional-account-a";
		fixture.sessionPending = false;
		view.rerender(<GuestEditor resumeId={draftId} />);
		const commit = deferred<void>();
		fixture.write.mockImplementationOnce(
			async (base: GuestRecord, snapshot: GuestSnapshot, _tab: string, canWrite: () => boolean) => {
				await commit.promise;
				expect(canWrite()).toBe(true);
				fixture.record = { ...base, snapshot, revision: base.revision + 1 };
				return fixture.record;
			},
		);
		const data = imported();
		let pending!: Promise<void>;
		act(() => {
			pending = replacement(data, "Imported title");
		});
		await waitFor(() => expect(fixture.write).toHaveBeenCalledOnce());
		expectLocalPreserved();
		expect(useResumeStore.getState().resume?.name).toBe(original.snapshot.name);
		expect(fixture.confirm).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ description: expect.stringContaining("photo and private notes") }),
		);
		await act(async () => {
			commit.resolve();
			await pending;
		});
		expect(useResumeStore.getState().resume).toMatchObject({ name: "Imported title", data });
		expect(fixture.record?.snapshot).toMatchObject({
			name: "Imported title",
			photo: { base64: "AQID" },
			data: { metadata: { notes: "Imported private notes" } },
		});
		expect(useResumeStore.getState().canUndo).toBe(true);
		act(() => useResumeStore.getState().undo());
		expect(useResumeStore.getState().resume?.data).toEqual(restoreGuestSnapshot(original.snapshot).data);
		expect(fixture.claim).not.toHaveBeenCalled();
	});

	it.each(["account", "edited content", "draft name"])(
		"reports a changed %s, preserving edits and the stored draft",
		async (change) => {
			const view = await selectFile();
			if (change === "account") {
				fixture.accountId = "fictional-account-b";
				view.rerender(<GuestEditor resumeId={draftId} />);
			} else if (change === "edited content") {
				fireEvent.change(screen.getByLabelText("合成姓名"), { target: { value: "Newer local edit" } });
			} else {
				act(() =>
					useResumeStore.getState().patchResume((resume) => {
						resume.name = "Newer local name";
					}),
				);
			}
			await act(async () => {
				await expect(replacement(imported())).rejects.toThrow("The draft or account changed during import");
			});
			expect(fixture.write).not.toHaveBeenCalled();
			expect(fixture.confirm).not.toHaveBeenCalled();
			expect(fixture.record).toEqual(original);
			if (change === "edited content") expect(screen.getByLabelText("合成姓名")).toHaveValue("Newer local edit");
			if (change === "draft name") expect(useResumeStore.getState().resume?.name).toBe("Newer local name");
		},
	);

	it("preserves the newer stored revision when another tab saves during confirmation", async () => {
		const confirm = deferred<boolean>();
		fixture.confirm.mockReturnValueOnce(confirm.promise);
		await selectFile();
		let pending!: Promise<void>;
		act(() => {
			pending = replacement(imported(), "Imported title");
		});
		await waitFor(() => expect(fixture.confirm).toHaveBeenCalled());
		const newer = structuredClone(original);
		newer.revision++;
		newer.snapshot.data.metadata.notes = "Newer notes in another tab";
		fixture.record = newer;
		await act(async () => {
			confirm.resolve(true);
			await expect(pending).rejects.toThrow("Another tab updated this draft");
		});
		expect(fixture.record).toEqual(newer);
		expect(useResumeStore.getState().resume).toMatchObject(restoreGuestSnapshot(original.snapshot));
	});
	it.each(["storage full", "memory only", "unreadable photo", "user cancelled"])(
		"preserves the original name, notes and photo on %s",
		async (reason) => {
			if (reason === "memory only") fixture.openRecord.mockRejectedValueOnce(new Error("LOCAL_STORAGE_UNAVAILABLE"));
			if (reason === "storage full")
				fixture.write.mockRejectedValueOnce(new DOMException("Insufficient quota", "QuotaExceededError"));
			if (reason === "user cancelled") fixture.confirm.mockResolvedValueOnce(false);
			const data = imported();
			if (reason === "unreadable photo") data.picture.url = "data:image/png;base64,invalid";
			await selectFile();
			const messages = {
				"storage full": "too little storage",
				"memory only": "Could not save the replacement in this browser",
				"unreadable photo": "The photo could not be imported",
				"user cancelled": "CANCELLED",
			};
			await act(async () => {
				await expect(replacement(data, "New title")).rejects.toThrow(messages[reason as keyof typeof messages]);
			});
			expectLocalPreserved();
			expect(useResumeStore.getState().resume?.name).toBe(original.snapshot.name);
			expect(useResumeStore.getState().canUndo).toBe(false);
			if (reason !== "storage full") expect(fixture.write).not.toHaveBeenCalled();
		},
	);
});

describe("guest claim save state", () => {
	it("keeps the guest form inert while preserving the local record and navigating to the account editor", async () => {
		const navigation = deferred<void>();
		fixture.navigate.mockReturnValue(navigation.promise);
		await mountEditor();
		await clickClaim();
		await screen.findByRole("button", { name: "打开账号编辑器" });
		fireEvent.click(screen.getByRole("button", { name: "打开账号编辑器" }));
		await waitFor(() => expect(fixture.navigate).toHaveBeenCalled());
		expect(fixture.retire).not.toHaveBeenCalled();
		const shell = screen.getByLabelText("测试编辑器").parentElement;
		expect(shell).toHaveAttribute("inert");
		expect(shell).toHaveAttribute("aria-busy", "true");
		await waitFor(() => expect(fixture.navigate).toHaveBeenCalled());
		expect(shell).toHaveAttribute("inert");
		await act(() => navigation.reject(new Error("NAVIGATION_FAILED")));
		await waitFor(() => expect(shell).not.toHaveAttribute("inert"));
		expect(screen.getByLabelText("合成姓名")).toHaveValue(original.snapshot.data.basics.name);
		fireEvent.click(screen.getByRole("button", { name: "本机备份" }));
		await waitFor(() => expect(fixture.backup).toHaveBeenCalledTimes(1));
	});

	it("retains AI intent once signed in and opens the claimed resume after explicit confirmation", async () => {
		render(<GuestEditor resumeId={draftId} />);
		fireEvent.click(await screen.findByRole("button", { name: "AI" }));
		await screen.findByRole("button", { name: "保存到此账号并继续" });
		const operationId = fixture.navigate.mock.calls.find(
			([options]) => options.to === "/local-draft/edit/$resumeId",
		)?.[0].search.operation;
		const op = fixture.operations.get(operationId);
		expect(op?.action).toBe("ai");
		expect(fixture.claim).not.toHaveBeenCalled();
		expect(screen.queryByText(/free AI uses/)).toBeNull();
		await clickClaim();
		await waitFor(() =>
			expect(fixture.navigate).toHaveBeenCalledWith({
				to: "/builder/$resumeId",
				params: { resumeId: "fictional-cloud-resume" },
				ignoreBlocker: true,
				search: { operation: operationId },
				replace: true,
			}),
		);
		expect(screen.queryByRole("button", { name: "已保存到账号，继续下载／打印" })).toBeNull();
		expectNoExport();
		expectLocalPreserved();
	});

	it.each([undefined, "0a179914-a0d9-4ea0-8c53-e1b84910374d"])(
		"binds a recovered account to the stored claim key (%s) before allowing a claim",
		async (claimId) => {
			fixture.accountId = "";
			fixture.sessionFailed = true;
			const view = render(<GuestEditor resumeId={draftId} />);
			fireEvent.click(await screen.findByRole("button", { name: "AI" }));
			await waitFor(() => expect(fixture.navigate).toHaveBeenCalledOnce());
			const authId: string = fixture.navigate.mock.calls[0][0].search.operation;
			view.rerender(<GuestEditor resumeId={draftId} operationId={authId} />);
			fireEvent.click(await screen.findByRole("button", { name: "Check account again" }));
			expect(fixture.retrySession).toHaveBeenCalledOnce();
			const keyRead = deferred<string | undefined>();
			fixture.readClaimKey.mockReturnValueOnce(keyRead.promise);
			fixture.accountId = "fictional-account-a";
			fixture.sessionFailed = false;
			view.rerender(<GuestEditor resumeId={draftId} operationId={authId} />);
			await waitFor(() =>
				expect(fixture.readClaimKey).toHaveBeenCalledExactlyOnceWith(draftId, original.epoch, fixture.accountId),
			);
			expect(screen.queryByRole("button", { name: "保存到此账号并继续" })).toBeNull();
			await act(async () => keyRead.resolve(claimId));
			const confirm = await screen.findByRole("button", { name: "保存到此账号并继续" });
			const boundId: string = fixture.navigate.mock.calls.at(-1)?.[0].search.operation;
			if (claimId) expect(boundId).not.toBe(authId);
			else expect(boundId).toBe(authId);
			expect(fixture.operations.get(boundId)).toMatchObject({
				state: "confirm",
				action: "ai",
				accountId: fixture.accountId,
			});
			expect(fixture.operations.get(boundId)?.claimId).toBe(claimId);
			expect(fixture.claim).not.toHaveBeenCalled();
			view.rerender(<GuestEditor resumeId={draftId} operationId={boundId} />);
			fixture.claim.mockResolvedValue({ ...claimResult(), draftId: claimId ?? draftId });
			fireEvent.click(confirm);
			await waitFor(() =>
				expect(fixture.claim).toHaveBeenCalledWith(
					expect.objectContaining({ draftId: claimId ?? draftId, expectedAccountId: fixture.accountId }),
				),
			);
			expectLocalPreserved();
		},
	);
	it("checks existing claim metadata and offers the cloud version or a new copy when the local snapshot diverged", async () => {
		fixture.lookup.mockResolvedValue({
			draftId,
			accountId: fixture.accountId,
			fingerprint: "old",
			revision: 1,
			resumeId: "previous-copy",
		});
		await mountEditor();
		fireEvent.click(screen.getByRole("button", { name: "保存到此账号并继续" }));
		await screen.findByRole("button", { name: "查看账号中的版本" });
		expect(fixture.claim).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Review and save a new copy" }));
		await waitFor(() => expect(fixture.operations.size).toBe(2));
		expect([...fixture.operations.values()].at(-1)?.claimId).toBeTruthy();
		expectLocalPreserved();
	});
	it("cleans a cancelled callback from the URL and never uploads", async () => {
		await mountEditor();
		fireEvent.click(screen.getByRole("button", { name: "关闭并继续编辑" }));
		await waitFor(() => expect(fixture.operations.get(operationId)?.state).toBe("cancelled"));
		expect(fixture.navigate).toHaveBeenCalledWith({
			to: "/local-draft/edit/$resumeId",
			params: { resumeId: draftId },
			search: {},
			replace: true,
		});
		expect(fixture.claim).not.toHaveBeenCalled();
	});
	it("completes matching claim and keeps the existing PDF continuation", async () => {
		await mountEditor();
		await clickClaim();
		await waitFor(() => expect(fixture.exports.onDownloadPDF).toHaveBeenCalledTimes(1));
		expect(screen.getByLabelText("保存状态")).not.toHaveTextContent("正在保存到账号");
		expect(screen.getByRole("button", { name: "打开账号编辑器" })).toBeEnabled();
		expectLocalPreserved();
	});

	it("restores the cover letter scope and header option after returning from login", async () => {
		const options = { target: "cover-letter", includeCoverLetterHeader: true } as const;
		fixture.operations.set(operationId, { ...operation, state: "auth", exportOptions: options });
		await mountEditor();
		expectNoExport();
		await clickClaim();
		await waitFor(() => expect(fixture.exports.onDownloadPDF).toHaveBeenCalledWith("cover-letter", options));
		expectLocalPreserved();
	});

	it.each(["sharing", "ats", "statistics", "save"] as const)(
		"continues %s in the account builder and keeps the local copy",
		async (action) => {
			fixture.operations.set(operationId, { ...operation, action });
			await mountEditor();
			await clickClaim();
			await waitFor(() =>
				expect(fixture.navigate).toHaveBeenCalledWith({
					to: "/builder/$resumeId",
					params: { resumeId: "fictional-cloud-resume" },
					ignoreBlocker: true,
					search: action === "save" ? {} : { operation: operationId },
					replace: true,
				}),
			);
			expect(screen.queryByRole("button", { name: "已保存到账号，继续下载／打印" })).toBeNull();
			expectNoExport();
			expectLocalPreserved();
		},
	);

	it("shows the changed account version separately on the first recovered claim without exporting or retiring local data", async () => {
		fixture.claim.mockResolvedValue(claimResult(false));
		await mountEditor();
		await clickClaim();
		await screen.findByRole("button", { name: "查看账号中的版本" });
		expect(screen.getByLabelText("保存状态")).not.toHaveTextContent(/正在保存|正在本机暂存/);
		expect(screen.getByLabelText("测试编辑器").parentElement).not.toHaveAttribute("aria-busy", "true");
		expect(screen.queryByRole("button", { name: "已保存到账号，继续下载／打印" })).not.toBeInTheDocument();
		expect(fixture.claim).toHaveBeenCalledTimes(1);
		expectLocalPreserved();
		expectNoExport();
		fireEvent.click(screen.getByRole("button", { name: "本机备份" }));
		await waitFor(() =>
			expect(fixture.backup).toHaveBeenCalledWith(
				original.snapshot.name,
				restoreGuestSnapshot(original.snapshot).data,
				expect.any(Function),
			),
		);
		fireEvent.click(screen.getByRole("button", { name: "查看账号中的版本" }));
		await waitFor(() =>
			expect(fixture.navigate).toHaveBeenCalledWith({
				to: "/builder/$resumeId",
				ignoreBlocker: true,
				params: { resumeId: "fictional-cloud-resume" },
			}),
		);
		expectLocalPreserved();
		expectNoExport();
	});

	it("ends saving after an explicit rejection while retaining the original request and backup", async () => {
		fixture.claim.mockRejectedValue(new ORPCError("BAD_REQUEST"));
		await mountEditor();
		await clickClaim();
		await waitFor(() => expect(screen.getByRole("button", { name: "保存到此账号并继续" })).toBeEnabled());
		expect(screen.getByLabelText("保存状态")).not.toHaveTextContent(/正在保存|正在本机暂存/);
		expect(screen.getByRole("status")).toHaveTextContent(/失败|拒绝|未完成/);
		expectLocalPreserved();
		expectNoExport();
		fireEvent.click(screen.getByRole("button", { name: "本机备份" }));
		await waitFor(() => expect(fixture.backup).toHaveBeenCalledTimes(1));
	});

	it("labels a lost response as unconfirmed and retries the same identity while keeping a newer local version", async () => {
		const committed = claimResult();
		fixture.claim.mockRejectedValueOnce(new TypeError("fictional response lost")).mockResolvedValueOnce(committed);
		await mountEditor();
		await clickClaim();
		await waitFor(() => expect(screen.getByRole("button", { name: "保存到此账号并继续" })).toBeEnabled());
		expect(screen.getByLabelText("保存状态")).toHaveTextContent("保存结果暂未确认");
		expect(screen.getByRole("status")).not.toHaveTextContent(/未保存到账号|服务器没有保存/);
		expectLocalPreserved();
		const newer = structuredClone(original);
		newer.revision = 13;
		newer.snapshot.data.basics.name = "另一页新增的虚构姓名";
		newer.writers.push("other-editor-tab");
		fixture.record = newer;
		fireEvent.click(screen.getByRole("button", { name: "保存到此账号并继续" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "打开账号编辑器" })).toBeEnabled());
		expect(fixture.claim).toHaveBeenCalledTimes(2);
		expect(fixture.claim.mock.calls[1]?.[0]).toEqual(fixture.claim.mock.calls[0]?.[0]);
		expect(fixture.record).toEqual(newer);
		expect(screen.getByRole("status")).toHaveTextContent(/Another tab may have newer edits/);
		expect(screen.getByLabelText("保存状态")).not.toHaveTextContent("正在保存到账号");
		expect(fixture.retire).not.toHaveBeenCalled();
		expectNoExport();
	});

	it("checks the latest local version after asynchronous account verification before automatic continuation", async () => {
		const newer = structuredClone(original);
		newer.revision = 13;
		newer.snapshot.data.basics.name = "核对账号期间另一页的虚构修改";
		newer.writers.push("other-editor-tab");
		fixture.getSession.mockImplementation(() => {
			if (fixture.operations.get(operationId)?.state === "claimed") fixture.record = structuredClone(newer);
			return Promise.resolve({ data: { user: { id: fixture.accountId } } });
		});
		await mountEditor();
		await clickClaim();
		await screen.findByRole("button", { name: "打开账号编辑器" });
		expect(fixture.record).toEqual(newer);
		expect(screen.getByRole("status")).toHaveTextContent(/Another tab may have newer edits/);
		expect(fixture.retire).not.toHaveBeenCalled();
		expectNoExport();
	});

	it("ignores a cancelled operation's late result", async () => {
		const pending = deferred<ReturnType<typeof claimResult>>();
		fixture.claim.mockReturnValue(pending.promise);
		await mountEditor();
		await clickClaim();
		fixture.operations.set(operationId, { ...operation, state: "cancelled" });
		await act(async () => pending.resolve(claimResult(false)));
		await waitFor(() => expect(screen.getByRole("button", { name: "关闭并继续编辑" })).toBeEnabled());
		expect(screen.getByLabelText("保存状态")).not.toHaveTextContent("正在保存到账号");
		expect(screen.queryByRole("button", { name: "查看账号中的版本" })).not.toBeInTheDocument();
		expect(fixture.operations.get(operationId)?.state).toBe("cancelled");
		expectLocalPreserved();
		expectNoExport();
	});

	it("does not accept a result after its continuation expires during the request", async () => {
		const pending = deferred<ReturnType<typeof claimResult>>();
		fixture.claim.mockReturnValue(pending.promise);
		await mountEditor();
		await clickClaim();
		vi.spyOn(Date, "now").mockReturnValue(operation.createdAt + GUEST_OPERATION_TTL + 1);
		await act(async () => pending.resolve(claimResult()));
		await waitFor(() => expect(screen.getByRole("button", { name: "关闭并继续编辑" })).toBeEnabled());
		expect(screen.getByLabelText("保存状态")).not.toHaveTextContent("正在保存到账号");
		expect(screen.queryByRole("button", { name: "打开账号编辑器" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "查看账号中的版本" })).not.toBeInTheDocument();
		expectLocalPreserved();
		expectNoExport();
	});

	it("hides a verified account target when the active account changes", async () => {
		fixture.claim.mockResolvedValue(claimResult(false));
		const view = await mountEditor();
		await clickClaim();
		await screen.findByRole("button", { name: "查看账号中的版本" });
		fixture.accountId = "fictional-account-b";
		view.rerender(<GuestEditor resumeId={draftId} operationId={operationId} />);
		await waitFor(() => expect(screen.queryByRole("button", { name: "查看账号中的版本" })).not.toBeInTheDocument());
		expect(fixture.navigate).not.toHaveBeenCalled();
		expectLocalPreserved();
		expectNoExport();
	});

	it("does not let an old account response clear a newer request's busy state or show the old target", async () => {
		const first = deferred<ReturnType<typeof claimResult>>();
		const second = deferred<ReturnType<typeof claimResult>>();
		fixture.claim.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		const view = await mountEditor();
		await clickClaim();
		fixture.accountId = "fictional-account-b";
		view.rerender(<GuestEditor resumeId={draftId} operationId={operationId} />);
		await waitFor(() => expect(screen.getByRole("button", { name: "请求PDF" }).closest("[inert]")).toBeNull());
		fireEvent.click(screen.getByRole("button", { name: "请求PDF" }));
		await waitFor(() => expect(fixture.operations.size).toBe(2));
		fireEvent.click(screen.getByRole("button", { name: "保存到此账号并继续" }));
		await waitFor(() => expect(fixture.claim).toHaveBeenCalledTimes(2));
		await act(async () => first.resolve(claimResult(false)));
		expect(screen.getByRole("button", { name: "保存到此账号并继续" })).toBeDisabled();
		expect(screen.getByLabelText("保存状态")).toHaveTextContent("正在保存到账号");
		expect(screen.queryByRole("button", { name: "查看账号中的版本" })).not.toBeInTheDocument();
		const input = fixture.claim.mock.calls[1]?.[0] as {
			draftId: string;
			revision: number;
			fingerprint: string;
			expectedAccountId: string;
		};
		await act(async () =>
			second.resolve({
				...claimResult(false),
				accountId: input.expectedAccountId,
				draftId: input.draftId,
				revision: input.revision,
				fingerprint: input.fingerprint,
				resume: { ...claimResult(false).resume, id: "fictional-second-account-resume" },
			}),
		);
		await screen.findByRole("button", { name: "查看账号中的版本" });
		expect(screen.getByLabelText("保存状态")).not.toHaveTextContent("正在保存到账号");
		expectLocalPreserved();
		expectNoExport();
	});
});
