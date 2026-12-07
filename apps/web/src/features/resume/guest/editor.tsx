import type { GuestAction, GuestExportOptions, GuestOperation } from "@reactive-resume/resume/guest-draft";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { RouterHistory } from "@tanstack/react-router";
import type { Resume } from "../builder/draft";
import type { GuestRecord } from "./storage";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { ORPCError } from "@orpc/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { isEqual } from "es-toolkit";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import {
	canonicalJson,
	fingerprintGuestSnapshot,
	GUEST_REMINDER_AGE,
	isGuestOperationActive,
	isGuestPanel,
	restoreGuestSnapshot,
} from "@reactive-resume/resume/guest-draft";
import { Button } from "@reactive-resume/ui/components/button";
import { useDialogStore } from "@/dialogs/store";
import { localDraftImportMessage, ResumeImportError } from "@/features/resume/import/errors";
import { useConfirm } from "@/hooks/use-confirm";
import { authClient } from "@/libs/auth/client";
import { client, orpc } from "@/libs/orpc/client";
import { DesktopBuilderShell } from "@/routes/builder/$resumeId/-components/desktop-builder-shell";
import { MobileBuilderShell } from "@/routes/builder/$resumeId/-components/mobile-builder-shell";
import { DEFAULT_BUILDER_LAYOUT } from "@/routes/builder/$resumeId/-store/sidebar";
import { bindLocalResumeSink, useResumeStore } from "../builder/draft";
import { useResumeExport } from "../export/use-resume-export";
import { GuestContext } from "./context";
import { guestActionLabel, guestStatuses } from "./copy";
import { getMemoryGuestCandidate } from "./entry-state";
import { GuestRecoveryScreen, rawDownload } from "./recovery-screen";
import { captureGuestSnapshot, downloadLocalBackup } from "./snapshot";
import {
	consumeGuestContinuation,
	guestRecordSchema,
	openGuestRecord,
	putGuestOperation,
	readGuestClaimKey,
	readGuestOperation,
	readGuestRaw,
	releaseGuestWriter,
	removeInactiveGuestWriters,
	retireGuestRecord,
	writeGuestRecord,
} from "./storage";
import { acquireGuestWriter, withInactiveGuestWriters } from "./writer";

const failMessage = () => t`当前操作未完成，内容仍保留。请重试或取回本机备份。`;
function draftActionError(error: unknown) {
	if (error instanceof Error) {
		if (error.message === "UNFINISHED_INPUT") return t`请先完成输入、编辑弹窗或照片处理。`;
		if (error.message === "PHOTO_BYTES_UNAVAILABLE")
			return t`This photo could not be read. Choose it again or remove it before saving. A text-only backup is available.`;
		if (error.message === "LOCAL_STORAGE_UNAVAILABLE" || error.name === "QuotaExceededError")
			return t`The draft could not be saved in this browser. Free some space or export a local backup.`;
	}
	return failMessage();
}
type GuestEditorProps = { resumeId: string; operationId?: string };
type CloudVersionTarget = { operationId: string; accountId: string; resumeId: string };
type GuestRequestOwner = { operationId: string | undefined; accountId: string | undefined; draftId: string };
export function GuestEditor({ resumeId, operationId }: GuestEditorProps) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const confirm = useConfirm();
	const router = useRouter();
	const mobile = useMediaQuery("(max-width: 767px)");
	const { data: config } = useQuery(orpc.resume.guestConfig.queryOptions());
	const {
		data: session,
		isPending: sessionPending,
		error: sessionError,
		refetch: retrySession,
	} = authClient.useSession();
	const [ready, setReady] = useState(false);
	const [status, setStatus] = useState<keyof typeof guestStatuses>("恢复中");
	const [recovery, setRecovery] = useState<
		{ kind: "missing" | "unknown" | "unavailable" } | { kind: "other"; draftId: string }
	>();
	const [message, setMessage] = useState("");
	const freeAiLimit = config?.freeAiDailyLimit;
	const freeAiInvitation = freeAiLimit
		? t`Sign up or sign in for ${freeAiLimit} free AI uses per day. No API key needed.`
		: null;
	const [operation, setOperation] = useState<GuestOperation | null>(null);
	const [conflict, setConflict] = useState<"local" | "cloud" | null>(null);
	const [savedResume, setSavedResume] = useState<Resume>();
	// A changed cloud version is only a viewing target, never an export/retirement success.
	const [cloudVersionTarget, setCloudVersionTarget] = useState<CloudVersionTarget>();
	const [busy, setBusy] = useState(false);
	const manualReceipt = useRef<string | null>(null);
	const autoContinue = useRef<string | null>(null);
	const requestOwner = useRef<GuestRequestOwner | null>(null);
	const mounted = useRef(true);
	const unboundAuth = operation?.state === "auth" && !operation.accountId && !operation.claimId;
	const currentContext = useRef({ resumeId, operationId: operation?.id, accountId: session?.user.id, unboundAuth });
	const previousContext = useRef(currentContext.current);
	currentContext.current = { resumeId, operationId: operation?.id, accountId: session?.user.id, unboundAuth };
	const identity = useRef<{ accountId?: string; changes: number } | undefined>(undefined);
	const sessionFailed = Boolean(sessionError);
	useEffect(() => {
		if (sessionPending || sessionFailed) return;
		const previous = identity.current;
		const accountId = session?.user.id;
		if (!previous || previous.accountId !== accountId)
			identity.current = { accountId, changes: previous ? previous.changes + 1 : 0 };
	}, [sessionPending, sessionFailed, session?.user.id]);
	const state = useRef({
		tab: crypto.randomUUID() as string,
		base: null as GuestRecord | null,
		pending: null as Resume | null,
		queue: Promise.resolve(),
		frozen: false,
		composing: false,
		photoBusy: false,
		photoBusyHolds: 0,
		raw: undefined as unknown,
	});
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			requestOwner.current = null;
		};
	}, []);
	useEffect(() => {
		if (
			previousContext.current.resumeId === resumeId &&
			previousContext.current.operationId === operation?.id &&
			previousContext.current.accountId === session?.user.id
		)
			return;
		previousContext.current = currentContext.current;
		setConflict(null);
		setMessage("");
		autoContinue.current = null;
		setSavedResume(undefined);
		setCloudVersionTarget(undefined);
		const owner = requestOwner.current;
		if (
			owner &&
			(owner.draftId !== resumeId || owner.operationId !== operation?.id || owner.accountId !== session?.user.id)
		) {
			requestOwner.current = null;
			state.current.frozen = false;
			setBusy(false);
			setStatus("账号或操作已变化；本机草稿保留");
			setMessage(t`已停止旧操作接续。请核对当前账号和草稿后重新选择操作。`);
		}
	}, [resumeId, operation?.id, session?.user.id]);
	const { onDownloadPDF, onDownloadDOCX, onDownloadMarkdown, onDownloadJSON, onPrint } = useResumeExport(savedResume, {
		propagateErrors: true,
	});
	const live = useResumeStore((value) => value.resume);
	const flush = useCallback(async () => {
		const run = async () => {
			const local = state.current;
			while (local.pending) {
				const pending = local.pending;
				const snapshot = await captureGuestSnapshot(pending.name, pending.data);
				if (!local.base) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
				if (pending.data.picture.url && !snapshot.photo) {
					setMessage(
						t`This photo could not be read. Choose it again or remove it before saving. A text-only backup is available.`,
					);
					throw new Error("PHOTO_BYTES_UNAVAILABLE");
				}
				const next =
					canonicalJson(snapshot) === canonicalJson(local.base.snapshot)
						? local.base
						: await writeGuestRecord(local.base, snapshot, local.tab);
				local.base = next;
				if (local.pending === pending) local.pending = null;
			}
			setStatus("已暂存到此浏览器");
		};
		state.current.queue = state.current.queue.catch(() => undefined).then(run);
		await state.current.queue;
	}, []);
	useEffect(() => {
		let active = true;
		let navigating = false;
		let repeatedTraversal = false;
		const history: RouterHistory = router.history;
		const unblock = history.block({
			enableBeforeUnload: false, // The native handler below reads the live pending/IME/photo state.
			blockerFn: async ({ currentLocation, nextLocation, action }) => {
				if (currentLocation.pathname === nextLocation.pathname) return false;
				const traversal = action === "BACK" || action === "FORWARD" || action === "GO";
				if (navigating) {
					if (traversal) repeatedTraversal = true;
					return true;
				}
				const local = state.current;
				if (local.composing || local.photoBusy || useDialogStore.getState().open || local.frozen) {
					setMessage(t`请先完成输入、编辑弹窗、照片处理或当前保存操作。内容仍保留在本页。`);
					return true;
				}
				navigating = true;
				repeatedTraversal = false;
				try {
					// Commit blur-driven fields before capturing the final pending snapshot.
					if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
					await Promise.resolve();
					if (local.pending) {
						local.frozen = true;
						setBusy(true);
						await flush();
					}
					if (!active) return true;
					// Repeated native traversals may roll the first traversal back while IDB commits.
					if (traversal && repeatedTraversal) {
						const index: unknown = window.history.state?.__TSR_index;
						if (typeof index === "number") {
							const delta = nextLocation.state.__TSR_index - index;
							if (delta !== 0) history.go(delta, { ignoreBlocker: true });
						}
					}
					return false;
				} catch {
					setStatus("暂存失败：内容仍在本页，请取回备份");
					setMessage(t`尚未完成本机暂存，已留在本页。请重试或取回本机备份后再离开。`);
					return true;
				} finally {
					navigating = false;
					local.frozen = false;
					if (active) setBusy(false);
				}
			},
		});
		return () => {
			active = false;
			unblock();
		};
	}, [router, flush]);
	useEffect(() => {
		let mounted = true;
		let timer: ReturnType<typeof setTimeout>;
		const local = state.current;
		let releaseLock: (() => void) | undefined;
		void (async () => {
			try {
				const writer = await acquireGuestWriter(resumeId);
				if (!mounted) {
					writer.release();
					return;
				}
				local.tab = writer.id;
				releaseLock = writer.release;
				let raw: unknown;
				try {
					raw = await readGuestRaw();
				} catch {
					raw = getMemoryGuestCandidate();
					if (raw == null) {
						if (mounted) setRecovery({ kind: "unavailable" });
						return;
					}
				}
				if (!mounted) return;
				if (raw == null && getMemoryGuestCandidate()?.draftId === resumeId) raw = getMemoryGuestCandidate();
				local.raw = raw;
				if (raw == null) return setRecovery({ kind: "missing" });
				const parsed = guestRecordSchema.safeParse(raw);
				if (!parsed.success) return setRecovery({ kind: "unknown" });
				const original = parsed.data;
				if (original.draftId !== resumeId) return setRecovery({ kind: "other", draftId: original.draftId });
				let record = original;
				try {
					await withInactiveGuestWriters(original.writers, local.tab, (inactive) =>
						removeInactiveGuestWriters(original, inactive),
					);
					if (!mounted) return;
					const opened = await openGuestRecord(null, local.tab, original);
					if (!opened) {
						// A memory-only draft can still be edited or backed up if storage was never available.
						if (getMemoryGuestCandidate()?.draftId === resumeId) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
						const current = await readGuestRaw();
						if (!mounted) return;
						local.raw = current;
						const parsed = guestRecordSchema.safeParse(current);
						if (current == null) return setRecovery({ kind: "missing" });
						return setRecovery(parsed.success ? { kind: "other", draftId: parsed.data.draftId } : { kind: "unknown" });
					}
					record = opened;
					local.base = record;
				} catch {
					setStatus("暂存失败：可以取回本机备份");
				}
				if (!mounted) return;
				const restored = restoreGuestSnapshot(record.snapshot);
				useResumeStore.getState().initialize({
					...restored,
					id: resumeId,
					slug: "local-draft",
					tags: [],
					isLocked: false,
					updatedAt: new Date(record.savedAt),
					persistence: "local",
				});
				bindLocalResumeSink((resume) => {
					local.pending = structuredClone(resume);
					setStatus("正在本机暂存");
					if (local.frozen) return;
					clearTimeout(timer);
					timer = setTimeout(() => {
						void flush().catch(() => setStatus("暂存失败：内容仍在本页，请取回备份"));
					}, 500);
				});
				if (local.base) setStatus("已暂存到此浏览器");
				if (Date.now() - record.savedAt > GUEST_REMINDER_AGE)
					setMessage(t`草稿已超过七天未使用，仍为你保留。可继续编辑、取回备份或主动清除。`);
				setReady(true);
			} catch {
				if (mounted) setRecovery({ kind: "unavailable" });
			}
		})();
		const startComposition = () => {
			local.composing = true;
		};
		const endComposition = () => {
			local.composing = false;
		};
		const unload = (event: BeforeUnloadEvent) => {
			if (local.pending || local.photoBusy || local.composing || useDialogStore.getState().open) {
				event.preventDefault();
			}
		};
		document.addEventListener("compositionstart", startComposition, true);
		document.addEventListener("compositionend", endComposition, true);
		window.addEventListener("beforeunload", unload);
		return () => {
			mounted = false;
			clearTimeout(timer);
			bindLocalResumeSink(undefined);
			document.removeEventListener("compositionstart", startComposition, true);
			document.removeEventListener("compositionend", endComposition, true);
			window.removeEventListener("beforeunload", unload);
			if (local.base && !local.pending && !local.photoBusy && !local.composing)
				void releaseGuestWriter(local.base, local.tab)
					.catch(() => undefined)
					.finally(() => releaseLock?.());
			else releaseLock?.();
			useResumeStore.getState().reset();
		};
	}, [resumeId, flush]);
	useEffect(() => {
		if (!ready || sessionPending) return;
		if (!operationId) {
			if (!manualReceipt.current) setOperation(null);
			return;
		}
		const recoveredAccount = !sessionFailed && session?.user.id;
		if (currentContext.current.operationId === operationId && !(currentContext.current.unboundAuth && recoveredAccount))
			return;
		let active = true;
		setConflict(null);
		setCloudVersionTarget(undefined);
		setMessage("");
		setOperation(null);
		void readGuestOperation(operationId)
			.then(async (op) => {
				if (!active) return;
				if (
					op &&
					op.draftId === resumeId &&
					op.state === "auth" &&
					!op.claimId &&
					!op.accountId &&
					recoveredAccount &&
					isGuestOperationActive(op)
				) {
					const claimId = await readGuestClaimKey(resumeId, op.epoch, recoveredAccount);
					if (!active) return;
					const next: GuestOperation = {
						...op,
						...(claimId ? { id: crypto.randomUUID(), claimId } : {}),
						accountId: recoveredAccount,
						state: "confirm",
					};
					await putGuestOperation(next);
					if (!active) return;
					setMessage("");
					setOperation(next);
					if (claimId) {
						await navigate({
							to: "/local-draft/edit/$resumeId",
							params: { resumeId },
							search: { operation: next.id },
							replace: true,
						});
					}
					return;
				}
				if (op && op.draftId === resumeId && op.state !== "cancelled") {
					setMessage("");
					setOperation(op);
				} else setMessage(t`找不到此次接续操作。草稿仍保留，请重新选择保存或导出。`);
			})
			.catch(() => {
				if (active) setMessage(t`此次接续操作暂未读取成功。草稿仍保留，请重试或取回备份。`);
			});
		return () => {
			active = false;
		};
	}, [ready, resumeId, operationId, sessionPending, sessionFailed, session?.user.id, navigate]);
	const guard = useCallback(() => {
		if (
			state.current.composing ||
			state.current.photoBusy ||
			useDialogStore.getState().open ||
			document.querySelector(
				'[role="dialog"][data-open], [role="dialog"][data-state="open"], [role="alertdialog"][data-open], [role="alertdialog"][data-state="open"]',
			)
		)
			throw new Error("UNFINISHED_INPUT");
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
	}, []);
	const reviewLocalVersion = async (visible: Resume) => {
		const local = state.current;
		const base = local.base;
		const latest = guestRecordSchema.safeParse(await readGuestRaw());
		if (!base || !latest.success || latest.data.epoch !== base.epoch || latest.data.draftId !== resumeId)
			throw new Error("LOCAL_VERSION_CHANGED");
		if (latest.data.revision === base.revision) return visible;
		// A clean editor can adopt the newer stored revision. Never discard unsaved changes from this tab.
		const previous = restoreGuestSnapshot(base.snapshot);
		if (
			visible.name !== previous.name ||
			!isEqual(visible.data, previous.data) ||
			useResumeStore.getState().resume !== visible
		)
			throw new Error("LOCAL_VERSION_CHANGED");
		const fresh = {
			...visible,
			...restoreGuestSnapshot(latest.data.snapshot),
			updatedAt: new Date(latest.data.savedAt),
		};
		if (!mounted.current) throw new Error("OPERATION_CHANGED");
		useResumeStore.getState().replaceResumeDraft(fresh, true);
		local.base = latest.data;
		local.pending = null;
		return fresh;
	};
	const requestAction = async (
		action: GuestAction,
		options?: GuestExportOptions,
		saveCopy = false,
		loginAfter = false,
	) => {
		if (state.current.frozen || sessionPending) return;
		const originAccount = currentContext.current.accountId;
		try {
			guard();
			if (config?.origin !== window.location.origin) {
				setMessage(t`Could not verify the draft site. Retry or take a local backup.`);
				return;
			}
			state.current.frozen = true;
			setBusy(true);
			await Promise.resolve();
			const current = useResumeStore.getState().resume;
			if (current?.persistence !== "local" || current.id !== resumeId) return;
			const displayed = conflict === "local" ? await reviewLocalVersion(current) : current;
			state.current.pending = structuredClone(displayed);
			await flush();
			const base = state.current.base;
			if (!base) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
			const claimId = saveCopy
				? crypto.randomUUID()
				: originAccount
					? await readGuestClaimKey(resumeId, base.epoch, originAccount)
					: undefined;
			const op: GuestOperation = {
				id: crypto.randomUUID(),
				draftId: resumeId,
				epoch: base.epoch,
				revision: base.revision,
				snapshot: base.snapshot,
				fingerprint: await fingerprintGuestSnapshot(base.snapshot),
				...(claimId ? { claimId } : {}),
				action,
				exportOptions: options,
				createdAt: Date.now(),
				state: originAccount ? "confirm" : "auth",
				accountId: originAccount,
			};
			if (!mounted.current || currentContext.current.accountId !== originAccount) return;
			await putGuestOperation(op);
			if (!mounted.current || currentContext.current.accountId !== originAccount) return;
			setSavedResume(undefined);
			setCloudVersionTarget(undefined);
			manualReceipt.current = null;
			setConflict(null);
			setMessage("");
			setOperation(op);
			if (loginAfter && !originAccount) {
				await navigate({
					to: "/auth/login",
					search: { callbackURL: `/local-draft/edit/${resumeId}?operation=${op.id}` },
					ignoreBlocker: true,
				});
				return;
			}
			await navigate({
				to: "/local-draft/edit/$resumeId",
				params: { resumeId },
				search: { operation: op.id },
				replace: true,
			});
		} catch (error) {
			if (error instanceof Error && error.message === "LOCAL_VERSION_CHANGED") {
				setConflict("local");
				setMessage(t`Another tab changed this draft. Back up edits from this page before reopening it.`);
			} else setMessage(draftActionError(error));
		} finally {
			state.current.frozen = false;
			if (mounted.current) setBusy(false);
		}
	};

	const signIn = async () => {
		if (!operation || !isGuestOperationActive(operation) || state.current.frozen) return;
		try {
			guard();
			state.current.frozen = true;
			setBusy(true);
			await flush();
			const base = state.current.base;
			if (!base) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
			const latest = guestRecordSchema.safeParse(await readGuestRaw());
			if (
				!latest.success ||
				latest.data.draftId !== resumeId ||
				latest.data.epoch !== operation.epoch ||
				latest.data.revision !== operation.revision ||
				base.revision !== operation.revision
			)
				throw new Error("LOCAL_VERSION_CHANGED");
			if (
				!mounted.current ||
				currentContext.current.accountId ||
				currentContext.current.operationId !== operation.id ||
				!isGuestOperationActive(operation)
			)
				return;
			await navigate({
				to: "/auth/login",
				search: { callbackURL: `/local-draft/edit/${resumeId}?operation=${operation.id}` },
				ignoreBlocker: true,
			});
		} catch (error) {
			if (error instanceof Error && error.message === "LOCAL_VERSION_CHANGED") {
				setConflict("local");
				setMessage(t`The local draft changed. Review the latest version before continuing.`);
			} else setMessage(draftActionError(error));
		} finally {
			state.current.frozen = false;
			if (mounted.current) setBusy(false);
		}
	};
	const performExport = useCallback(
		async (op: GuestOperation, automatic = false) => {
			if (requestOwner.current || state.current.frozen) return;
			if (!isGuestOperationActive(op) || !savedResume || !op.accountId || session?.user.id !== op.accountId) {
				setMessage(t`操作已过期或账号变化。请重新核对；草稿仍保留。`);
				return;
			}
			const token = { operationId: op.id, accountId: op.accountId, draftId: op.draftId };
			const current = () =>
				mounted.current &&
				requestOwner.current === token &&
				currentContext.current.operationId === op.id &&
				currentContext.current.accountId === op.accountId &&
				currentContext.current.resumeId === op.draftId &&
				isGuestOperationActive(op);
			requestOwner.current = token;
			try {
				if (!automatic) guard();
				state.current.frozen = true;
				setBusy(true);
				if ((await authClient.getSession()).data?.user.id !== op.accountId) throw new Error("ACCOUNT_CHANGED");
				const persisted = await readGuestOperation(op.id);
				if (!persisted || !isGuestOperationActive(persisted) || persisted.accountId !== op.accountId)
					throw new Error("OPERATION_CHANGED");
				if (!current()) return;
				if (automatic) {
					const local = state.current;
					const latest = guestRecordSchema.safeParse(await readGuestRaw());
					if (!current()) return;
					if (
						local.pending ||
						local.composing ||
						local.photoBusy ||
						!latest.success ||
						latest.data.draftId !== op.draftId ||
						latest.data.epoch !== op.epoch ||
						latest.data.revision !== op.revision ||
						latest.data.writers.some((id) => id !== local.tab)
					) {
						setMessage(t`The displayed version was saved. Another tab may have newer edits. Review before continuing.`);
						return;
					}
				}
				if (isGuestPanel(op.action) || op.action === "save") {
					await flush();
					if (!current()) return;
					await navigate({
						to: "/builder/$resumeId",
						params: { resumeId: savedResume.id },
						search: isGuestPanel(op.action) ? { operation: op.id } : {},
						ignoreBlocker: true,
						replace: true,
					});
					return;
				}
				if (automatic && !(await consumeGuestContinuation(op.id, op.accountId))) return;
				if (!automatic) await putGuestOperation({ ...op, state: "attempted" });
				if (!current()) return;
				setOperation({ ...op, state: "attempted" });
				manualReceipt.current = op.id;
				await navigate({
					to: "/local-draft/edit/$resumeId",
					params: { resumeId: op.draftId },
					search: {},
					replace: true,
				});
				if (!current()) return;
				if (op.action === "pdf") await onDownloadPDF(op.exportOptions?.target, op.exportOptions);
				if (op.action === "docx") await onDownloadDOCX(op.exportOptions?.target);
				if (op.action === "markdown") await onDownloadMarkdown(op.exportOptions?.target);
				if (op.action === "json") onDownloadJSON();
				if (op.action === "print") await onPrint();
				if (current()) setStatus("已尝试准备文件；若下载或打印未开始，请点击继续");
			} catch (error) {
				if (current())
					setMessage(
						error instanceof Error && error.message === "UNFINISHED_INPUT"
							? draftActionError(error)
							: t`Saved to your account. The next action could not finish. Please retry.`,
					);
			} finally {
				if (requestOwner.current === token) {
					requestOwner.current = null;
					state.current.frozen = false;
					if (mounted.current) setBusy(false);
				}
			}
		},
		[
			savedResume,
			guard,
			session?.user.id,
			flush,
			navigate,
			onDownloadPDF,
			onDownloadDOCX,
			onDownloadMarkdown,
			onDownloadJSON,
			onPrint,
		],
	);
	useEffect(() => {
		if (!savedResume || !operation || autoContinue.current !== operation.id) return;
		autoContinue.current = null;
		void performExport(operation, true);
	}, [savedResume, operation, performExport]);
	const claim = async () => {
		if (
			!operation ||
			!session?.user.email?.trim() ||
			!isGuestOperationActive(operation) ||
			requestOwner.current ||
			state.current.frozen
		)
			return;
		const op = { ...operation, accountId: session.user.id, state: "claiming" as const };
		const token = { operationId: op.id, accountId: op.accountId, draftId: op.draftId };
		requestOwner.current = token;
		let submitted = false;
		const isCurrent = () =>
			mounted.current &&
			requestOwner.current === token &&
			currentContext.current.resumeId === op.draftId &&
			currentContext.current.operationId === op.id &&
			currentContext.current.accountId === op.accountId;
		const checkCurrent = async () => {
			if (!isCurrent() || !isGuestOperationActive(op)) throw new Error("OPERATION_CHANGED");
			const finalSession = await authClient.getSession();
			if (!isCurrent() || !isGuestOperationActive(op) || finalSession.data?.user.id !== op.accountId)
				throw new Error("ACCOUNT_OR_OPERATION_CHANGED");
			const persisted = await readGuestOperation(op.id);
			if (
				!isCurrent() ||
				!persisted ||
				!isGuestOperationActive(persisted) ||
				persisted.accountId !== op.accountId ||
				persisted.draftId !== op.draftId ||
				persisted.claimId !== op.claimId ||
				persisted.epoch !== op.epoch ||
				persisted.revision !== op.revision ||
				persisted.fingerprint !== op.fingerprint
			)
				throw new Error("OPERATION_CHANGED");
		};
		try {
			guard();
			setBusy(true);
			state.current.frozen = true;
			if (operation.accountId && operation.accountId !== session.user.id) throw new Error("ACCOUNT_CHANGED");
			const finalSession = await authClient.getSession();
			if (!isCurrent() || finalSession.data?.user.id !== session.user.id) throw new Error("ACCOUNT_CHANGED");
			await flush();
			const base = state.current.base;
			if (
				!base ||
				base.revision !== operation.revision ||
				base.epoch !== operation.epoch ||
				(await fingerprintGuestSnapshot(base.snapshot)) !== operation.fingerprint
			)
				throw new Error("LOCAL_VERSION_CHANGED");
			if (!isCurrent()) throw new Error("OPERATION_CHANGED");
			if (operation.state !== "attempted") {
				await putGuestOperation(op);
				if (isCurrent()) setOperation(op);
			}
			await checkCurrent();
			// Check an existing claim using metadata only. A matching receipt still needs the
			// server snapshot check before its content can be exported or handed to AI.
			const existing = await client.resume.getGuestClaim({ draftId: op.claimId ?? op.draftId });
			await checkCurrent();
			if (existing && (existing.accountId !== op.accountId || existing.draftId !== (op.claimId ?? op.draftId)))
				throw new Error("ACCOUNT_OR_SNAPSHOT_CHANGED");
			if (
				existing &&
				(!existing.resumeId || existing.revision !== op.revision || existing.fingerprint !== op.fingerprint)
			) {
				setConflict("cloud");
				if (existing.resumeId)
					setCloudVersionTarget({ operationId: op.id, accountId: op.accountId, resumeId: existing.resumeId });
				setMessage(
					existing.resumeId
						? t`This local draft has changed since it was saved. View the account version or save the current draft as a new resume.`
						: t`The account copy was deleted. You can save a new private copy.`,
				);
				return;
			}
			setStatus("正在保存到账号");
			submitted = true;
			const result = await client.resume.claimGuestDraft({
				draftId: op.claimId ?? op.draftId,
				revision: op.revision,
				fingerprint: op.fingerprint,
				expectedAccountId: op.accountId,
				snapshot: op.snapshot,
			});
			await checkCurrent();
			if (
				result.accountId !== op.accountId ||
				result.draftId !== (op.claimId ?? op.draftId) ||
				result.fingerprint !== op.fingerprint ||
				result.revision !== op.revision
			)
				throw new Error("ACCOUNT_OR_SNAPSHOT_CHANGED");
			queryClient.setQueryData(orpc.resume.getById.queryKey({ input: { id: result.resume.id } }), result.resume);
			void queryClient.invalidateQueries({ queryKey: orpc.resume.list.queryKey() });
			if (!result.matchesClaimedSnapshot) {
				setConflict("cloud");
				setSavedResume(undefined);
				autoContinue.current = null;
				setCloudVersionTarget({ operationId: op.id, accountId: op.accountId, resumeId: result.resume.id });
				setStatus("账号版本已有后续修改；本机草稿保留");
				setMessage(
					t`这份草稿已保存，但账号中的简历后来有修改。请前往账号查看并核对，本地内容继续保留，不自动导出或覆盖。`,
				);
				return;
			}
			const next = {
				...op,
				state: operation.state === "attempted" ? ("attempted" as const) : ("claimed" as const),
				resumeId: result.resume.id,
			};
			await putGuestOperation(next);
			await checkCurrent();
			await withInactiveGuestWriters(base.writers, state.current.tab, (inactive) =>
				removeInactiveGuestWriters(base, inactive),
			);
			const latest = guestRecordSchema.safeParse(await readGuestRaw());
			if (!isCurrent() || !isGuestOperationActive(op)) throw new Error("OPERATION_CHANGED");
			setSavedResume({ ...result.resume, updatedAt: new Date(result.resume.updatedAt) });
			setCloudVersionTarget(undefined);
			setOperation(next);
			setStatus("已保存到账号");
			// The local record remains available after opening the cloud copy.
			if (
				!latest.success ||
				latest.data.draftId !== base.draftId ||
				latest.data.epoch !== base.epoch ||
				latest.data.revision !== base.revision ||
				latest.data.writers.some((id) => id !== state.current.tab)
			)
				setMessage(t`The displayed version was saved. Another tab may have newer edits. Review before continuing.`);
			else {
				setMessage(t`Saved as a private resume. Your local draft is still available.`);
				if (operation.state !== "attempted" && operation.state !== "claimed") autoContinue.current = next.id;
			}
		} catch (error) {
			if (!isCurrent()) return;
			const rejected =
				error instanceof ORPCError &&
				[
					"BAD_REQUEST",
					"UNAUTHORIZED",
					"FORBIDDEN",
					"CONFLICT",
					"GONE",
					"PAYLOAD_TOO_LARGE",
					"TOO_MANY_REQUESTS",
				].includes(error.code);
			setSavedResume(undefined);
			setCloudVersionTarget(undefined);
			autoContinue.current = null;
			if (error instanceof Error && error.message === "LOCAL_VERSION_CHANGED") {
				setConflict("local");
				setStatus("本次保存请求未完成");
				setMessage(t`The local draft changed. Review the latest version before continuing.`);
			} else if (
				error instanceof Error &&
				["GUEST_SNAPSHOT_CONFLICT", "CLAIMED_RESUME_DELETED"].includes(error.message)
			) {
				setConflict("cloud");
				setStatus("本次保存请求未完成");
				setMessage(
					error.message === "CLAIMED_RESUME_DELETED"
						? t`The account copy was deleted. You can save a new private copy.`
						: t`The account copy differs from this draft. You can save a new private copy.`,
				);
			} else if (error instanceof Error && ["UNFINISHED_INPUT", "PHOTO_BYTES_UNAVAILABLE"].includes(error.message)) {
				setMessage(draftActionError(error));
			} else if (submitted && !rejected) {
				setStatus("保存结果暂未确认");
				setMessage(
					t`保存结果尚未确认或内容／账号已变化。本地草稿保留；请沿用原请求核对或重试，不能据此判断云端尚未保存。`,
				);
			} else {
				setStatus("本次保存请求未完成");
				setMessage(
					rejected
						? t`本次保存请求被拒绝。本地草稿和照片保留，可取回备份；若此前保存结果未确认，请沿用原请求核对。`
						: t`保存请求未完成，内容仍保留在本页。请核对账号、操作及本机暂存，或取回备份。`,
				);
			}
		} finally {
			if (requestOwner.current === token) {
				requestOwner.current = null;
				state.current.frozen = false;
				setBusy(false);
			}
		}
	};
	const viewCloudVersion = async () => {
		const target = cloudVersionTarget;
		if (!target || !operation || requestOwner.current) return;
		const token = { operationId: target.operationId, accountId: target.accountId, draftId: resumeId };
		requestOwner.current = token;
		const isCurrent = () =>
			mounted.current &&
			requestOwner.current === token &&
			currentContext.current.resumeId === token.draftId &&
			currentContext.current.operationId === target.operationId &&
			currentContext.current.accountId === target.accountId;
		try {
			guard();
			setBusy(true);
			state.current.frozen = true;
			await flush();
			const finalSession = await authClient.getSession();
			const persisted = await readGuestOperation(target.operationId);
			if (
				!isCurrent() ||
				!persisted ||
				!isGuestOperationActive(persisted) ||
				persisted.accountId !== target.accountId ||
				finalSession.data?.user.id !== target.accountId
			)
				throw new Error("ACCOUNT_OR_OPERATION_CHANGED");
			// Viewing leaves the local record and photos intact, including newer local edits.
			await navigate({ to: "/builder/$resumeId", params: { resumeId: target.resumeId }, ignoreBlocker: true });
		} catch {
			if (isCurrent()) setMessage(t`暂未打开账号版本。请核对当前账号和本机暂存，或先取回备份；本地草稿继续保留。`);
		} finally {
			if (requestOwner.current === token) {
				requestOwner.current = null;
				state.current.frozen = false;
				setBusy(false);
			}
		}
	};
	const backup = async () => {
		try {
			guard();
			const current = useResumeStore.getState().resume;
			if (
				current &&
				(await confirm(t`Export a local backup?`, {
					description: t`This backup includes personal information and private notes. If a photo cannot be read, you can export the text separately.`,
				}))
			) {
				await downloadLocalBackup(current.name, current.data, () =>
					confirm(t`The photo could not be read. Download a text-only backup?`),
				);
				setMessage(t`本机备份文件已准备，已尝试下载。请确认下载结果。`);
			}
		} catch {
			setMessage(t`备份未完成，尚未完成保护。当前内容仍保留在本页，请勿关闭。`);
		}
	};
	const prepareReplacement = () => {
		const original = useResumeStore.getState().resume;
		const identityChanges = identity.current?.changes ?? 0;
		return async (data: ResumeData, name?: string) => {
			const local = state.current;
			const dialog = useDialogStore.getState().activeDialog;
			const currentDraft = () => {
				const visible = useResumeStore.getState().resume;
				return mounted.current &&
					visible?.persistence === "local" &&
					visible.id === resumeId &&
					original?.id === resumeId &&
					visible.name === original.name &&
					isEqual(visible.data, original.data)
					? visible
					: undefined;
			};
			const canReplace = () =>
				(!dialog || (useDialogStore.getState().open && useDialogStore.getState().activeDialog === dialog)) &&
				(identity.current?.changes ?? 0) === identityChanges &&
				!local.composing &&
				!local.photoBusy &&
				!!currentDraft();
			const checkContext = () => {
				if (!canReplace())
					throw new ResumeImportError(
						t`The draft or account changed during import. Review the current draft and reopen the import.`,
					);
			};
			const checkStoredVersion = async () => {
				if (!local.base) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
				const latest = guestRecordSchema.safeParse(await readGuestRaw());
				if (
					!latest.success ||
					latest.data.draftId !== resumeId ||
					latest.data.epoch !== local.base.epoch ||
					latest.data.revision !== local.base.revision
				)
					throw new Error("LOCAL_VERSION_CHANGED");
			};
			const checkIdle = () => {
				checkContext();
				if (local.frozen)
					throw new ResumeImportError(t`Finish the current draft operation, then try the import again.`);
			};
			let ownsWrite = false;
			try {
				checkIdle();
				if (!original || !local.base) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
				await flush();
				await checkStoredVersion();
				checkIdle();
				const snapshot = await captureGuestSnapshot(name ?? original.name, data);
				if (data.picture.url && !snapshot.photo) throw new Error("PHOTO_BYTES_UNAVAILABLE");
				const restored = restoreGuestSnapshot(snapshot);
				checkIdle();
				if (
					!(await confirm(t`Replace the current local draft with the imported content?`, {
						description: t`Importing also replaces this draft’s photo and private notes. To keep them, cancel and export a local backup first.`,
					}))
				)
					throw new Error("CANCELLED");

				checkIdle();
				ownsWrite = true;
				local.frozen = true;
				setBusy(true);
				await flush();
				checkContext();
				if (!local.base) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
				// Commit the checked version before publishing its name, photo and content together.
				const next = await writeGuestRecord(local.base, snapshot, local.tab, canReplace);
				local.base = next;
				const visible = currentDraft();
				if (!visible)
					throw new ResumeImportError(t`The imported version was saved locally. Reopen the draft to review it.`);
				useResumeStore
					.getState()
					.replaceResumeDraft({ ...visible, ...restored, updatedAt: new Date(next.savedAt) }, true);
				setStatus("已暂存到此浏览器");
			} catch (error) {
				if (error instanceof Error && error.message === "CANCELLED") throw error;
				if (error instanceof ResumeImportError) throw error;
				checkContext();
				throw new ResumeImportError(
					localDraftImportMessage(error) ??
						t`Could not save the replacement in this browser. Check the available storage and reopen the draft to check for newer edits.`,
				);
			} finally {
				if (ownsWrite) {
					local.frozen = false;
					if (mounted.current) setBusy(false);
				}
			}
		};
	};
	const clear = async () => {
		if (state.current.frozen || requestOwner.current) return;
		const local = state.current;
		try {
			guard();
			local.frozen = true;
			setBusy(true);
			if (
				!(await confirm(t`Clear this local draft, its photos and pending actions?`, {
					description: t`This cannot be undone.`,
				}))
			)
				return;
			if (!mounted.current) return;
			// Explicit discard may proceed after a storage or photo failure. Retirement still compares the displayed revision.
			await flush().catch(() => undefined);
			const base = local.base;
			if (!base) throw new Error("LOCAL_STORAGE_UNAVAILABLE");
			const latest = guestRecordSchema.safeParse(await readGuestRaw());
			if (
				!latest.success ||
				latest.data.draftId !== base.draftId ||
				latest.data.epoch !== base.epoch ||
				latest.data.revision !== base.revision
			)
				throw new Error("LOCAL_VERSION_CHANGED");
			const retired = await withInactiveGuestWriters(latest.data.writers, local.tab, async (inactive) => {
				await removeInactiveGuestWriters(base, inactive);
				return mounted.current && retireGuestRecord(base, local.tab);
			});
			if (!retired) throw new Error("OTHER_EDITOR");
			local.pending = null;
			local.base = null;
			setReady(false);
			setRecovery({ kind: "missing" });
			await navigate({ to: "/", ignoreBlocker: true });
		} catch {
			setMessage(t`未清除：内容变化或另一页仍可能编辑。请先核对，本地内容继续保留。`);
		} finally {
			state.current.frozen = false;
			if (mounted.current) setBusy(false);
		}
	};
	const close = async () => {
		if (state.current.frozen || requestOwner.current) return;
		const token = { operationId: operation?.id, accountId: session?.user.id, draftId: resumeId };
		requestOwner.current = token;
		state.current.frozen = true;
		setBusy(true);
		try {
			guard();
			manualReceipt.current = null;
			if (operation && isGuestOperationActive(operation)) await putGuestOperation({ ...operation, state: "cancelled" });
			if (requestOwner.current !== token) return;
			if (operationId)
				await navigate({ to: "/local-draft/edit/$resumeId", params: { resumeId }, search: {}, replace: true });
			if (requestOwner.current !== token) return;
			setConflict(null);
			setOperation(null);
			setMessage("");
		} catch (error) {
			if (requestOwner.current === token) setMessage(draftActionError(error));
		} finally {
			if (requestOwner.current === token) {
				requestOwner.current = null;
				state.current.frozen = false;
				if (mounted.current) setBusy(false);
			}
		}
	};
	const openSaved = async () => {
		if (
			!savedResume ||
			!operation?.accountId ||
			!isGuestOperationActive(operation) ||
			operation.accountId !== session?.user.id ||
			state.current.frozen ||
			requestOwner.current
		)
			return;
		const token = { draftId: resumeId, operationId: operation.id, accountId: operation.accountId };
		requestOwner.current = token;
		try {
			guard();
			state.current.frozen = true;
			setBusy(true);
			await flush();
			const final = await authClient.getSession();
			if (
				!mounted.current ||
				requestOwner.current !== token ||
				!isGuestOperationActive(operation) ||
				final.data?.user.id !== operation.accountId ||
				currentContext.current.accountId !== operation.accountId ||
				currentContext.current.operationId !== operation.id
			)
				return;
			await navigate({
				to: "/builder/$resumeId",
				params: { resumeId: savedResume.id },
				ignoreBlocker: true,
				replace: true,
			});
		} catch {
			if (requestOwner.current === token)
				setMessage(t`还有本地更新或暂存失败，请先核对并取回备份，不能直接切换到旧的账号版本。`);
		} finally {
			if (requestOwner.current === token) {
				requestOwner.current = null;
				state.current.frozen = false;
				if (mounted.current) setBusy(false);
			}
		}
	};
	if (!ready || !live) {
		const description =
			recovery?.kind === "missing"
				? t`This local draft is no longer in this browser.`
				: recovery?.kind === "other"
					? t`This browser has another active local draft.`
					: recovery?.kind === "unknown"
						? t`草稿无法恢复，未写入任何默认数据。请取回原始记录。`
						: recovery?.kind === "unavailable"
							? t`This browser could not read the local draft. Retry from the draft entry.`
							: i18n._(guestStatuses[status]);
		return (
			<GuestRecoveryScreen loading={!recovery} description={description}>
				{recovery?.kind === "unknown" && (
					<Button onClick={() => rawDownload(state.current.raw)}>{t`取回原始记录`}</Button>
				)}
				{recovery?.kind === "other" && (
					<Link
						to="/local-draft/edit/$resumeId"
						params={{ resumeId: recovery.draftId }}
					>{t`Open the current local draft`}</Link>
				)}
				{recovery?.kind === "missing" && !sessionPending && !session?.user && (
					<>
						<Link to="/auth/login">{t`Sign in`}</Link>
						<Link to="/local-draft">{t`Create a local draft`}</Link>
					</>
				)}
				{(recovery?.kind === "other" || recovery?.kind === "missing") && session?.user && (
					<Link to="/dashboard">{t`Go to dashboard`}</Link>
				)}
				{(recovery?.kind === "unknown" || recovery?.kind === "unavailable") && (
					<Link to="/local-draft">{t`返回草稿入口`}</Link>
				)}
			</GuestRecoveryScreen>
		);
	}
	return (
		<GuestContext.Provider
			value={{
				status,
				requestAction,
				backup,
				prepareReplacement,
				clear,
				photoBusy: (value) => {
					const local = state.current;
					local.photoBusyHolds = Math.max(0, local.photoBusyHolds + (value ? 1 : -1));
					local.photoBusy = local.photoBusyHolds > 0;
				},
			}}
		>
			<div aria-busy={busy} inert={busy || undefined}>
				{mobile ? <MobileBuilderShell /> : <DesktopBuilderShell initialLayout={DEFAULT_BUILDER_LAYOUT} />}
			</div>
			{(message || operation) && (
				<aside
					className="fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-[45] max-h-[min(70dvh,calc(100dvh-9.5rem-env(safe-area-inset-bottom)))] w-[min(28rem,calc(100vw-2rem))] space-y-3 overflow-auto rounded-lg border bg-background p-4 shadow-xl"
					aria-label={t`草稿保存与接续`}
				>
					{message && <p role="status">{message}</p>}
					{operation &&
						(!isGuestOperationActive(operation) ? (
							<p>{t`This action expired or was cancelled. Your local draft is available.`}</p>
						) : (
							<>
								<p className="font-medium">{guestActionLabel(operation.action)}</p>
								<p>{t`Draft ${operation.snapshot.name}, revision ${operation.revision}`}</p>
								<div className="flex flex-col items-start gap-2">
									{sessionError ? (
										<>
											<p>{t`Your account could not be verified. Your draft is saved in this browser.`}</p>
											<Button
												disabled={busy || sessionPending}
												onClick={() => void retrySession()}
											>{t`Check account again`}</Button>
										</>
									) : sessionPending || (unboundAuth && session?.user.id) ? (
										<p>{t`Checking your account…`}</p>
									) : operation.accountId && operation.accountId !== session?.user.id ? (
										<>
											<p>
												{session?.user
													? t`This action belongs to a different account. Review the draft for your current account.`
													: t`You signed out of the account for this action. Sign in again and confirm the recipient.`}
											</p>
											<Button
												disabled={busy}
												onClick={() =>
													void requestAction(operation.action, operation.exportOptions, false, !session?.user)
												}
											>
												{session?.user ? t`Continue with the current account` : t`Sign in again to continue`}
											</Button>
										</>
									) : conflict === "local" ? (
										<Button
											disabled={busy}
											onClick={() => void requestAction(operation.action, operation.exportOptions, false)}
										>{t`Review the latest draft and continue`}</Button>
									) : savedResume && operation.accountId === session?.user.id ? (
										<>
											{operation.action !== "save" && !isGuestPanel(operation.action) && (
												<Button disabled={busy} onClick={() => void performExport(operation)}>
													{operation.state === "attempted"
														? t`Retry download or print`
														: t`Continue to download or print`}
												</Button>
											)}
											<Button
												variant="outline"
												disabled={busy}
												onClick={() => void (isGuestPanel(operation.action) ? performExport(operation) : openSaved())}
											>{t`打开账号编辑器`}</Button>
										</>
									) : conflict === "cloud" ? (
										<>
											{cloudVersionTarget && cloudVersionTarget.accountId === session?.user.id && (
												<Button disabled={busy} onClick={() => void viewCloudVersion()}>{t`查看账号中的版本`}</Button>
											)}
											<Button
												variant="outline"
												disabled={busy || sessionPending}
												onClick={() => void requestAction(operation.action, operation.exportOptions, true)}
											>{t`Review and save a new copy`}</Button>
										</>
									) : session?.user?.id ? (
										<>
											<p>{t`将保存到：${session.user.email}`}</p>
											<p>{t`Save the displayed draft and photo as a private resume.`}</p>
											<Button
												disabled={busy || !session.user.email?.trim()}
												onClick={() => void claim()}
											>{t`保存到此账号并继续`}</Button>
										</>
									) : (
										<>
											<p>
												{(operation.action === "ai" && freeAiInvitation) ||
													t`Sign in, then confirm which account should receive your draft.`}
											</p>
											<Button disabled={busy} onClick={() => void signIn()}>{t`Sign in to continue`}</Button>
										</>
									)}
								</div>
							</>
						))}
					<Button variant="ghost" disabled={busy} onClick={() => void close()}>
						{t`关闭并继续编辑`}
					</Button>
				</aside>
			)}
		</GuestContext.Provider>
	);
}
