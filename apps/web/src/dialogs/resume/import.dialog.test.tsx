// @vitest-environment happy-dom

import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { Dialog } from "@reactive-resume/ui/components/dialog";
import { toast } from "@reactive-resume/ui/components/toast";
import { useDialogStore } from "@/dialogs/store";
import { ResumeImportError } from "@/features/resume/import/errors";
import { ConfirmDialogProvider } from "@/hooks/use-confirm";
import { loadLocale } from "@/libs/locale";

const navigate = vi.hoisted(() => vi.fn());
const importResume = vi.hoisted(() => vi.fn());
const updateResume = vi.hoisted(() => vi.fn());
const parsedPdf = vi.hoisted(() => ({ value: null as typeof sampleResumeData | null }));
const provider = vi.hoisted(() => ({ hasUsableProvider: false, isLoading: false }));
const providerEnabled = vi.hoisted(() => vi.fn());
const parseTextAi = vi.hoisted(() => vi.fn());
const parseDocxAi = vi.hoisted(() => vi.fn());
const extractPdf = vi.hoisted(() => vi.fn(async () => ["Empty MIME PDF Probe"]));
const extractWord = vi.hoisted(() => vi.fn(async () => "Word local fixture"));
// Stands in for the navigation TanStack Router performs from inside <Link>. Keeping it separate
// from `navigate` lets a test tell "the router took us away" apart from "the dialog took us away".
const routerNavigate = vi.hoisted(() => vi.fn());

type MockLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
	to: string;
	children: ReactNode;
};

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	// Mirrors the part of <Link> this fix depends on: the router handles the click and navigates
	// unless something already prevented the default. Without that, a missing preventDefault() in
	// the dialog would go unnoticed here.
	Link: ({ to, children, onClick, ...props }: MockLinkProps) => (
		<a
			href={to}
			onClick={(event) => {
				onClick?.(event);

				if (event.defaultPrevented) return;
				if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

				routerNavigate({ to });
			}}
			{...props}
		>
			{children}
		</a>
	),
}));

vi.mock("@/features/settings/integrations/hooks/use-has-usable-ai-provider", () => ({
	useHasUsableAiProvider: (enabled = true) => {
		providerEnabled(enabled);
		return enabled ? provider : { hasUsableProvider: false, isLoading: false };
	},
}));

vi.mock("@/features/resume/import/pdf-text", () => ({
	extractPdfLines: extractPdf,
}));

vi.mock("@/features/resume/import/docx-text", () => ({ extractDocxText: extractWord }));

vi.mock("@reactive-resume/import/plain-text", () => ({
	parseResumeText: () => structuredClone(parsedPdf.value ?? sampleResumeData),
}));

vi.mock("@/libs/orpc/client", () => ({
	client: { ai: { parseDocx: parseDocxAi, parseText: parseTextAi } },
	orpc: {
		resume: {
			import: { mutationOptions: () => ({ mutationFn: importResume }) },
			update: { call: updateResume },
		},
	},
}));

const { ImportResumeDialog } = await import("./import");

beforeAll(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
});

afterEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	parsedPdf.value = null;
	provider.hasUsableProvider = false;
	provider.isLoading = false;
	extractWord.mockReset().mockResolvedValue("Word local fixture");
	extractPdf.mockReset().mockResolvedValue(["Empty MIME PDF Probe"]);
	parseDocxAi.mockReset();
	parseTextAi.mockReset();
	navigate.mockReset();
	importResume.mockReset();
	updateResume.mockReset();
	routerNavigate.mockReset();
	providerEnabled.mockClear();
});

// Drive `open` from the store the way DialogManager does, so closing the dialog actually unmounts it.
function DialogHarness({ onPrepared }: { onPrepared?: (data: ResumeData, name?: string) => Promise<void> }) {
	const open = useDialogStore((state) => state.open);

	return (
		<Dialog open={open}>
			<ImportResumeDialog data={onPrepared ? { onPrepared } : undefined} />
		</Dialog>
	);
}

const renderDialog = (onPrepared?: (data: ResumeData, name?: string) => Promise<void>) => {
	useDialogStore.setState({ open: true, activeDialog: null, onBeforeClose: null });

	return render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={new QueryClient()}>
				<ConfirmDialogProvider>
					<DialogHarness onPrepared={onPrepared} />
				</ConfirmDialogProvider>
			</QueryClientProvider>
		</I18nProvider>,
	);
};

describe("pasted text recognition", () => {
	it.each([false, true])("only calls the AI endpoint when explicitly selected (%s)", async (optIn) => {
		provider.hasUsableProvider = true;
		parseTextAi.mockResolvedValue(structuredClone(sampleResumeData));
		importResume.mockResolvedValue("text-resume");
		renderDialog();
		fireEvent.click(screen.getByRole("button", { name: "Paste Resume Text" }));
		fireEvent.change(screen.getByRole("textbox", { name: "Resume text" }), {
			target: { value: "  Synthetic English resume  " },
		});
		const toggle = screen.getByRole("switch", { name: "AI-enhanced recognition" });
		expect(toggle).not.toBeChecked();
		if (optIn) {
			await userEvent.click(toggle);
			expect(toggle).toBeChecked();
			expect(screen.getByText("The pasted text will be sent to your AI provider when you import.")).toBeVisible();
		}
		fireEvent.click(screen.getByRole("button", { name: /^Import$/ }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		if (optIn) expect(parseTextAi).toHaveBeenCalledWith({ text: "Synthetic English resume" });
		else expect(parseTextAi).not.toHaveBeenCalled();
	});
});

// Word defaults to local recognition; explicitly opting into AI surfaces the provider notice.
const createWordFile = () =>
	new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "resume.docx", {
		type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	});

// The dialog renders through a portal, so query the document rather than the render container.
async function selectWordFile() {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!input) throw new Error("File input not found");

	fireEvent.change(input, { target: { files: [createWordFile()] } });
	await screen.findByText("Basic import is available without AI.");
	await userEvent.click(screen.getByRole("switch", { name: "AI-enhanced recognition" }));
	return await screen.findByText("Set up a provider");
}

describe("ImportResumeDialog — Word basic and opt-in AI", () => {
	it("hands recognized fields to the local draft without querying account providers or creating an account resume", async () => {
		provider.hasUsableProvider = true;
		const onPrepared = vi.fn(async () => undefined);
		renderDialog(onPrepared);
		await selectLocalWord();
		expect(screen.queryByRole("switch", { name: "AI-enhanced recognition" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(onPrepared).toHaveBeenCalledExactlyOnceWith(sampleResumeData));
		expect(providerEnabled.mock.calls.every(([enabled]) => enabled === false)).toBe(true);
		expect(importResume).not.toHaveBeenCalled();
		expect(parseDocxAi).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
	});
	it("keeps the import dialog and selected file when local replacement is cancelled", async () => {
		const onPrepared = vi.fn(() => Promise.reject(new Error("CANCELLED")));
		const toastAdd = vi.spyOn(toast, "add");
		renderDialog(onPrepared);
		await selectLocalWord();
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(onPrepared).toHaveBeenCalledOnce());
		await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
		expect(useDialogStore.getState().open).toBe(true);
		expect(screen.getByText("resume.docx")).toBeInTheDocument();
		expect(importResume).not.toHaveBeenCalled();
		expect(toastAdd.mock.calls.some((call) => call[0]?.type === "error")).toBe(false);
		toastAdd.mockRestore();
	});
	async function selectLocalWord() {
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("File input not found");
		fireEvent.change(input, { target: { files: [createWordFile()] } });
		await screen.findByText("Basic import is available without AI.");
	}
	it.each([false, true])("imports locally by default, connected provider=%s", async (connected) => {
		provider.hasUsableProvider = connected;
		importResume.mockResolvedValue("word-basic");
		renderDialog();
		await selectLocalWord();
		expect(screen.getByRole("switch", { name: "AI-enhanced recognition" })).not.toBeChecked();
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		expect(extractWord).toHaveBeenCalledOnce();
		expect(parseDocxAi).not.toHaveBeenCalled();
	});
	it("basic mode is usable while provider discovery is loading", async () => {
		provider.isLoading = true;
		importResume.mockResolvedValue("word-loading-basic");
		renderDialog();
		await selectLocalWord();
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
	});
	it("requires a provider only after opting into AI and can switch back", async () => {
		renderDialog();
		await selectLocalWord();
		await userEvent.click(screen.getByRole("switch", { name: "AI-enhanced recognition" }));
		expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
		await userEvent.click(screen.getByRole("switch", { name: "AI-enhanced recognition" }));
		expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled();
	});
	it("calls AI only when explicitly selected", async () => {
		provider.hasUsableProvider = true;
		parseDocxAi.mockResolvedValue(structuredClone(sampleResumeData));
		importResume.mockResolvedValue("word-ai");
		renderDialog();
		await selectLocalWord();
		await userEvent.click(screen.getByRole("switch", { name: "AI-enhanced recognition" }));
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		expect(parseDocxAi).toHaveBeenCalledOnce();
		expect(extractWord).not.toHaveBeenCalled();
	});
	it.each([false, true])("reviews suspicious local Word fields before creation, accept=%s", async (accepted) => {
		const data = structuredClone(sampleResumeData);
		data.summary.title = "• suspicious title";
		parsedPdf.value = data;
		importResume.mockResolvedValue("word-review");
		renderDialog();
		await selectLocalWord();
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await screen.findByText("Check the recognized fields");
		expect(importResume).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: accepted ? "Import and review" : "Cancel import" }));
		if (accepted) await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		else {
			await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
			expect(importResume).not.toHaveBeenCalled();
		}
	});
	it.each([false, true])(
		"reviews a contaminated name through the real review function, accept=%s",
		async (accepted) => {
			const data = structuredClone(sampleResumeData);
			data.basics.name = "林知行 意向岗位：物联网技术支持/实施运维";
			parsedPdf.value = data;
			importResume.mockResolvedValue("name-review");
			renderDialog();
			await selectLocalWord();
			fireEvent.click(screen.getByRole("button", { name: "Import" }));
			expect(await screen.findByText("Check the recognized fields")).toBeVisible();
			expect(screen.getByText(/Name may include an objective or contact field/)).toBeVisible();
			expect(importResume).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: accepted ? "Import and review" : "Cancel import" }));
			if (accepted) {
				await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
				expect(importResume.mock.calls[0]?.[0]).toEqual({ data });
			} else {
				await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
				expect(importResume).not.toHaveBeenCalled();
				expect(navigate).not.toHaveBeenCalled();
			}
		},
	);
	it.each(["old.doc", "encrypted.docx"])("blocks OLE file %s even with a provider", async (name) => {
		provider.hasUsableProvider = true;
		renderDialog();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("File input missing");
		fireEvent.change(input, {
			target: {
				files: [new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], name, { type: "" })],
			},
		});
		await screen.findByText(/Old .doc and password-protected Word files are not supported/);
		expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
		expect(screen.queryByRole("switch", { name: "AI-enhanced recognition" })).not.toBeInTheDocument();
	});
	it("resets AI consent when selecting another file", async () => {
		provider.hasUsableProvider = true;
		renderDialog();
		await selectLocalWord();
		await userEvent.click(screen.getByRole("switch", { name: "AI-enhanced recognition" }));
		expect(screen.getByRole("switch")).toBeChecked();
		await selectLocalWord();
		expect(screen.getByRole("switch")).not.toBeChecked();
	});
	it("ignores an older file's format detection finishing after a new selection", async () => {
		renderDialog();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("File input missing");
		let resolveHeader!: (bytes: ArrayBuffer) => void;
		const old = createWordFile();
		vi.spyOn(old, "slice").mockReturnValue({
			arrayBuffer: () =>
				new Promise<ArrayBuffer>((resolve) => {
					resolveHeader = resolve;
				}),
		} as Blob);
		fireEvent.change(input, { target: { files: [old] } });
		fireEvent.change(input, { target: { files: [new File(["%PDF"], "new.pdf", { type: "application/pdf" })] } });
		await screen.findByText(/read the text out of the PDF here in your browser/);
		resolveHeader(new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer);
		await waitFor(() => expect(screen.getByRole("combobox")).toHaveTextContent("PDF"));
		expect(screen.queryByRole("switch")).not.toBeInTheDocument();
	});
	it.each([
		["a ResumeImportError", new ResumeImportError("Readable error"), "Readable error"],
		["a genuine Error", new Error("Raw ZIP detail"), "Raw ZIP detail"],
		["an empty Error", new Error(""), "An unknown error occurred while importing your resume."],
		["an unknown failure", { code: "mystery" }, "An unknown error occurred while importing your resume."],
	])("surfaces %s without swallowing a real import message", async (_label, failure, description) => {
		const toastAdd = vi.spyOn(toast, "add");
		extractWord.mockRejectedValue(failure);
		renderDialog();
		await selectLocalWord();
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(extractWord).toHaveBeenCalledOnce());
		await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
		expect(importResume).not.toHaveBeenCalled();
		expect(toastAdd).toHaveBeenLastCalledWith(
			expect.objectContaining({
				type: "error",
				description,
			}),
		);
		toastAdd.mockRestore();
	});
});

const createPdfFile = () =>
	new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "resume.pdf", { type: "application/pdf" });

function importFileInput() {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!input) throw new Error("Missing import file input");
	return input;
}

describe("guest file recognition and replacement", () => {
	it.each([
		["application/octet-stream", "%PDF", "pdf"],
		["application/zip", "PK\x03\x04", "docx"],
	])("submits a recognized %s file using its signature", async (mime, signature, format) => {
		const prepared = vi.fn(async () => undefined);
		renderDialog(prepared);
		const file = new File([signature], "attachment", { type: mime });
		fireEvent.change(importFileInput(), { target: { files: [file] } });
		await screen.findByText("Recognition complete. Review the result before replacing this draft.");
		if (format === "pdf") {
			expect(
				screen.getByText("PDF import reads text in this browser. Photos and page formatting are not imported."),
			).toBeVisible();
			expect(extractPdf).toHaveBeenCalledOnce();
		} else {
			expect(extractWord).toHaveBeenCalledExactlyOnceWith(file, expect.any(AbortSignal));
		}
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(prepared).toHaveBeenCalledExactlyOnceWith(sampleResumeData));
		expect(importResume).not.toHaveBeenCalled();
		expect(parseDocxAi).not.toHaveBeenCalled();
	});

	it.each(["PDF", "Microsoft Word"])(
		"imports a file after the user selects %s for an unrecognized attachment",
		async (format) => {
			const prepared = vi.fn(async () => undefined);
			renderDialog(prepared);
			fireEvent.change(importFileInput(), {
				target: { files: [new File(["uncertain"], "resume.bin", { type: "application/octet-stream" })] },
			});
			await screen.findByText("We couldn't detect the format automatically. Choose it above.");
			await userEvent.click(screen.getByRole("combobox"));
			await userEvent.click(await screen.findByRole("option", { name: format }));
			await screen.findByText("Recognition complete. Review the result before replacing this draft.");
			fireEvent.click(screen.getByRole("button", { name: "Import" }));
			await waitFor(() => expect(prepared).toHaveBeenCalledOnce());
			expect(parseDocxAi).not.toHaveBeenCalled();
		},
	);
	it("keeps an unsupported attachment from being submitted", async () => {
		const prepared = vi.fn(async () => undefined);
		renderDialog(prepared);
		fireEvent.change(importFileInput(), {
			target: { files: [new File(["example"], "note.txt", { type: "text/plain" })] },
		});
		await screen.findByText("note.txt");
		expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
		expect(prepared).not.toHaveBeenCalled();
	});

	it.each([
		["PdfPasswordRequiredError", "此 PDF 受密码保护。请保存一份不受保护的副本后重试。"],
		["PdfTooLargeError", "此 PDF 过大。请选择小于 25 MB 的文件。"],
		["PdfUnreadableError", "无法将此文件作为 PDF 读取。请重新导出一份后再试。"],
		["InvalidPDFException", "无法将此文件作为 PDF 读取。请重新导出一份后再试。"],
		["Error", "无法将此文件作为 PDF 读取。请重新导出一份后再试。"],
	])("localizes %s for a Chinese resume import", async (name, message) => {
		await loadLocale("zh-CN");
		extractPdf.mockRejectedValueOnce(Object.assign(new Error("PDF reader detail"), { name }));
		renderDialog(vi.fn());
		fireEvent.change(importFileInput(), { target: { files: [createPdfFile()] } });
		expect(await screen.findByText(message)).toBeVisible();
		expect(screen.queryByText("PDF reader detail")).toBeNull();
	});

	it.each([
		["LOCAL_STORAGE_UNAVAILABLE", "未能在此浏览器中保存导入内容。请检查可用存储空间，重新打开草稿并核对是否有新修改。"],
		["PHOTO_BYTES_UNAVAILABLE", "无法导入照片。请选择可正常读取且不超过 10 MiB 的照片后重试。"],
	])("shows a translated error when replacement fails with %s", async (code, message) => {
		await loadLocale("zh-CN");
		const add = vi.spyOn(toast, "add");
		try {
			renderDialog(vi.fn().mockRejectedValue(new Error(code)));
			fireEvent.change(importFileInput(), { target: { files: [createPdfFile()] } });
			const submit = screen.getByRole("button", { name: "导入" });
			await waitFor(() => expect(submit).toBeEnabled());
			fireEvent.click(submit);
			await waitFor(() =>
				expect(add).toHaveBeenCalledWith(expect.objectContaining({ type: "error", description: message })),
			);
			expect(useDialogStore.getState().open).toBe(true);
		} finally {
			add.mockRestore();
		}
	});

	it.each(["structured JSON", "local backup"])(
		"explains %s as a local import and retains the document locale",
		async (format) => {
			const data = structuredClone(defaultResumeData);
			data.metadata.page.locale = "de-DE";
			const backup = format === "local backup";
			const content = backup
				? { format: "weekly-resume-local-backup", version: 1, name: "Backup", data, photo: null }
				: data;
			const prepared = vi.fn(async (_data: ResumeData, _name?: string) => undefined);
			const add = vi.spyOn(toast, "add");
			try {
				renderDialog(prepared);
				fireEvent.change(importFileInput(), {
					target: { files: [new File([JSON.stringify(content)], "resume.json", { type: "text/plain" })] },
				});
				await screen.findByText(backup ? "Weekly Resume local backup (JSON)" : "Weekly Resume (JSON)");
				fireEvent.click(screen.getByRole("button", { name: "Import" }));
				await waitFor(() => expect(prepared).toHaveBeenCalledOnce());
				expect(prepared.mock.calls[0][0].metadata.page.locale).toBe("de-DE");
				expect(add).toHaveBeenCalledWith(
					expect.objectContaining({
						type: "loading",
						description: "This may take a moment. Please do not close the window or refresh the page.",
					}),
				);
				expect(importResume).not.toHaveBeenCalled();
			} finally {
				add.mockRestore();
			}
		},
	);
});

describe("F03 import language sources", () => {
	it.each([
		["de-DE", "de-DE"],
		["unsupported", "zh-CN"],
	] as const)("uses UI locale %s or the existing UI fallback", async (uiLocale, expectedLocale) => {
		i18n.loadAndActivate({ locale: uiLocale, messages: {} });
		const prepared = vi.fn(async () => undefined);
		renderDialog(prepared);
		fireEvent.change(importFileInput(), { target: { files: [createWordFile()] } });
		await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		const expected = structuredClone(sampleResumeData);
		expected.metadata.page.locale = expectedLocale;
		await waitFor(() => expect(prepared).toHaveBeenCalledExactlyOnceWith(expected));
	});

	it.each(["docx", "pdf"])("initializes guest and account %s from the supported UI locale", async (format) => {
		i18n.loadAndActivate({ locale: "zh-CN", messages: {} });
		const prepared = vi.fn(async () => undefined);
		const view = renderDialog(prepared);
		fireEvent.change(importFileInput(), {
			target: { files: [format === "docx" ? createWordFile() : createPdfFile()] },
		});
		await screen.findByRole("combobox");
		await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		const expected = structuredClone(sampleResumeData);
		expected.metadata.page.locale = "zh-CN";
		await waitFor(() => expect(prepared).toHaveBeenCalledExactlyOnceWith(expected));
		view.unmount();
		importResume.mockResolvedValue("f03-account");
		renderDialog();
		fireEvent.change(importFileInput(), {
			target: { files: [format === "docx" ? createWordFile() : createPdfFile()] },
		});
		await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		expect(importResume.mock.calls[0]?.[0]).toEqual({ data: expected });
	});
	it.each(["guest", "account"])("preserves foreign JSON and schema fallback values for %s", async (identity) => {
		i18n.loadAndActivate({ locale: "zh-CN", messages: {} });
		for (const [sourceLocale, expectedLocale] of [
			["fr-FR", "fr-FR"],
			[undefined, "en-US"],
			[123, "en-US"],
			["unsupported", "unsupported"],
		] as const) {
			const data = structuredClone(sampleResumeData);
			const input = JSON.parse(JSON.stringify(data));
			input.metadata.page.locale = sourceLocale;
			const prepared = vi.fn(async () => undefined);
			importResume.mockReset().mockResolvedValue("f03-json");
			const view = renderDialog(identity === "guest" ? prepared : undefined);
			fireEvent.change(importFileInput(), {
				target: { files: [new File([JSON.stringify(input)], "locale.json", { type: "application/json" })] },
			});
			await screen.findByText("Weekly Resume (JSON)");
			fireEvent.click(screen.getByRole("button", { name: "Import" }));
			data.metadata.page.locale = expectedLocale;
			if (identity === "guest") await waitFor(() => expect(prepared).toHaveBeenCalledExactlyOnceWith(data));
			else {
				await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
				expect(importResume.mock.calls[0]?.[0]).toEqual({ data });
			}
			view.unmount();
		}
	});
});

describe("ImportResumeDialog — PDF without a provider", () => {
	it.each([false, true])("requires review for suspicious fields, confirmation=%s", async (accepted) => {
		const data = structuredClone(sampleResumeData);
		data.summary.title = "• 实现 WAL 预写日志与故障恢复。";
		parsedPdf.value = data;
		importResume.mockResolvedValue("reviewed-import");
		renderDialog();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("Missing file input");
		fireEvent.change(input, { target: { files: [createPdfFile()] } });
		await screen.findByText(/read the text out of the PDF here in your browser/);
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		expect(await screen.findByText("Check the recognized fields")).toBeVisible();
		expect(importResume).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: accepted ? "Import and review" : "Cancel import" }));
		if (accepted) {
			await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
			expect(importResume.mock.calls[0]?.[0]).toEqual({ data });
		} else {
			await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
			expect(importResume).not.toHaveBeenCalled();
			expect(navigate).not.toHaveBeenCalled();
		}
	});

	it("offers a local parse instead of demanding an AI provider", async () => {
		renderDialog();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("File input not found");

		fireEvent.change(input, { target: { files: [createPdfFile()] } });

		expect(await screen.findByText(/read the text out of the PDF here in your browser/)).toBeInTheDocument();
		expect(screen.queryByText("Set up a provider")).not.toBeInTheDocument();
	});

	it("keeps the import button usable", async () => {
		renderDialog();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("File input not found");

		fireEvent.change(input, { target: { files: [createPdfFile()] } });
		await screen.findByText(/read the text out of the PDF here in your browser/);

		expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled();
	});
});

describe("ImportResumeDialog — detected files without MIME metadata", () => {
	it("imports a valid current JSON file detected from its extension and shape", async () => {
		importResume.mockResolvedValue("imported-resume-id");
		renderDialog();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("File input not found");

		const data = structuredClone(sampleResumeData);
		data.basics.name = "Empty MIME JSON Probe";
		fireEvent.change(input, {
			target: { files: [new File([JSON.stringify(data)], "resume.json", { type: "" })] },
		});

		await screen.findByText("Weekly Resume (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));

		await waitFor(() => {
			expect(importResume).toHaveBeenCalledOnce();
		});
		expect(navigate).toHaveBeenCalledWith({
			to: "/builder/$resumeId",
			params: { resumeId: "imported-resume-id" },
		});
	});

	it("does not open Word/PDF review for JSON whose name still contains an objective label", async () => {
		importResume.mockResolvedValue("json-contaminated");
		renderDialog();
		const data = structuredClone(sampleResumeData);
		data.basics.name = "林知行 意向岗位：物联网技术支持/实施运维";
		data.basics.headline = "Authored Headline C++";
		data.metadata.page.locale = "zh-CN";
		data.metadata.template = "ditgar";
		data.metadata.design.colors.primary = "rgba(56, 91, 132, 1)";
		const firstPage = data.metadata.layout.pages[0];
		if (!firstPage) throw new Error("missing layout page");
		firstPage.fullWidth = false;
		fireEvent.change(importFileInput(), {
			target: { files: [new File([JSON.stringify(data)], "resume.json", { type: "application/json" })] },
		});
		await screen.findByText("Weekly Resume (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		expect(screen.queryByText("Check the recognized fields")).not.toBeInTheDocument();
		const imported = importResume.mock.calls[0]?.[0] as { data: typeof sampleResumeData };
		expect(imported.data.basics.name).toBe("林知行 意向岗位：物联网技术支持/实施运维");
		expect(imported.data.basics.headline).toBe("Authored Headline C++");
		expect(imported.data.metadata.page.locale).toBe("zh-CN");
		expect(imported.data.metadata.template).toBe("ditgar");
		expect(imported.data.metadata.design.colors.primary).toBe("rgba(56, 91, 132, 1)");
		expect(imported.data.metadata.layout.pages[0]?.fullWidth).toBe(false);
	});

	it("imports a valid PDF detected from its magic bytes", async () => {
		importResume.mockResolvedValue("imported-resume-id");
		renderDialog();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		if (!input) throw new Error("File input not found");

		fireEvent.change(input, {
			target: {
				files: [new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "resume.bin", { type: "" })],
			},
		});

		await screen.findByText(/read the text out of the PDF here in your browser/);
		fireEvent.click(screen.getByRole("button", { name: "Import" }));

		await waitFor(() => {
			expect(importResume).toHaveBeenCalledOnce();
		});
	});
});

it("prepares guest Word content on selection and drops the cancelled result", async () => {
	const prepared = vi.fn();
	let finish!: (text: string) => void;
	extractWord.mockReturnValueOnce(
		new Promise<string>((resolve) => {
			finish = resolve;
		}),
	);
	renderDialog(prepared);
	fireEvent.change(importFileInput(), { target: { files: [createWordFile()] } });
	await waitFor(() => expect(extractWord).toHaveBeenCalledOnce());
	expect(prepared).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Cancel import" }));
	await act(async () => finish("Cancelled synthetic resume"));
	expect(screen.queryByText("Recognition complete. Review the result before replacing this draft.")).toBeNull();
	expect(parseDocxAi).not.toHaveBeenCalled();
	expect(prepared).not.toHaveBeenCalled();
});

describe("ImportResumeDialog — Set up a provider", () => {
	// Regression: preserve the section order from a valid legacy import.
	it("confirms before leaving instead of navigating behind the dialog", async () => {
		renderDialog();
		const link = await selectWordFile();

		fireEvent.click(link);

		expect(await screen.findByText("Leave to set up an AI provider?")).toBeInTheDocument();
		expect(routerNavigate).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
		expect(screen.getByText("Import an existing resume")).toBeInTheDocument();
	});

	it("stays put and keeps the selected file when the user cancels", async () => {
		renderDialog();
		const link = await selectWordFile();

		fireEvent.click(link);
		fireEvent.click(await screen.findByText("Stay"));

		await waitFor(() => {
			expect(screen.queryByText("Leave to set up an AI provider?")).not.toBeInTheDocument();
		});

		expect(routerNavigate).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
		expect(useDialogStore.getState().open).toBe(true);
		expect(screen.getByText("resume.docx")).toBeInTheDocument();
	});

	it("closes the dialog and navigates once the user confirms", async () => {
		renderDialog();
		const link = await selectWordFile();

		fireEvent.click(link);
		fireEvent.click(await screen.findByText("Leave"));

		await waitFor(() => {
			expect(navigate).toHaveBeenCalledWith({ to: "/dashboard/settings/integrations" });
		});

		expect(useDialogStore.getState().open).toBe(false);
		await waitFor(() => {
			expect(screen.queryByText("Set up a provider")).not.toBeInTheDocument();
		});
	});

	it("leaves modifier clicks to the browser so the link can open in a new tab", async () => {
		renderDialog();
		const link = await selectWordFile();

		const event = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
		fireEvent(link, event);

		expect(event.defaultPrevented).toBe(false);
		expect(screen.queryByText("Leave to set up an AI provider?")).not.toBeInTheDocument();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("leaves middle clicks to the browser too", async () => {
		renderDialog();
		const link = await selectWordFile();

		const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 1 });
		fireEvent(link, event);

		expect(event.defaultPrevented).toBe(false);
		expect(screen.queryByText("Leave to set up an AI provider?")).not.toBeInTheDocument();
		expect(navigate).not.toHaveBeenCalled();
	});
});

function localBackupFile() {
	const data = structuredClone(defaultResumeData);
	data.picture.url = "";
	data.basics.name = "林知禾";
	return new File(
		[
			JSON.stringify({
				format: "weekly-resume-local-backup",
				version: 1,
				name: "虚构草稿",
				data,
				photo: { mime: "image/png", base64: "AQIDBA==" },
			}),
		],
		"weekly-resume-local-backup.json",
		{ type: "application/json" },
	);
}

describe("ImportResumeDialog — local backup JSON", () => {
	it("unwraps a guest backup into data, name and embedded photo", async () => {
		const onPrepared = vi.fn(async (_data: ResumeData, _name?: string) => undefined);
		renderDialog(onPrepared);
		fireEvent.change(importFileInput(), { target: { files: [localBackupFile()] } });
		await screen.findByText("Weekly Resume local backup (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(onPrepared).toHaveBeenCalledOnce());
		expect(onPrepared.mock.calls[0]?.[0].basics.name).toBe("林知禾");
		expect(onPrepared.mock.calls[0]?.[0].picture.url).toBe("data:image/png;base64,AQIDBA==");
		expect(onPrepared.mock.calls[0]?.[1]).toBe("虚构草稿");
		expect(importResume).not.toHaveBeenCalled();
		expect(updateResume).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("imports a local backup into an account resume with the restored photo and title", async () => {
		importResume.mockResolvedValue("backup-import");
		renderDialog();
		fireEvent.change(importFileInput(), { target: { files: [localBackupFile()] } });
		await screen.findByText("Weekly Resume local backup (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		const imported = importResume.mock.calls[0]?.[0] as { data: typeof defaultResumeData };
		expect(imported.data.basics.name).toBe("林知禾");
		expect(imported.data.picture.url).toBe("data:image/png;base64,AQIDBA==");
		expect(updateResume).toHaveBeenCalledExactlyOnceWith({ id: "backup-import", name: "虚构草稿" });
		expect(navigate).toHaveBeenCalledWith({
			to: "/builder/$resumeId",
			params: { resumeId: "backup-import" },
		});
	});

	it("shows a backup-specific error instead of a generic unknown failure", async () => {
		const toastAdd = vi.spyOn(toast, "add");
		renderDialog();
		fireEvent.change(importFileInput(), {
			target: {
				files: [
					new File(
						[JSON.stringify({ format: "weekly-resume-local-backup", version: 1 })],
						"weekly-resume-local-backup.json",
						{ type: "application/json" },
					),
				],
			},
		});
		await screen.findByText("Weekly Resume local backup (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
		expect(toastAdd).toHaveBeenLastCalledWith(
			expect.objectContaining({
				type: "error",
				description: "This file is not a valid Weekly Resume local backup.",
			}),
		);
		expect(importResume).not.toHaveBeenCalled();
		expect(updateResume).not.toHaveBeenCalled();
		toastAdd.mockRestore();
	});
});

describe("ImportResumeDialog — server errors", () => {
	it("preserves a genuine server error message instead of a generic unknown failure", async () => {
		const toastAdd = vi.spyOn(toast, "add");
		importResume.mockRejectedValue(new ORPCError("OTHER", { message: "Resume quota exceeded for this account." }));
		renderDialog();
		const data = structuredClone(sampleResumeData);
		fireEvent.change(importFileInput(), {
			target: { files: [new File([JSON.stringify(data)], "resume.json", { type: "application/json" })] },
		});
		await screen.findByText("Weekly Resume (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		expect(toastAdd).toHaveBeenLastCalledWith(
			expect.objectContaining({
				type: "error",
				description: "Resume quota exceeded for this account.",
			}),
		);
		toastAdd.mockRestore();
	});

	it("preserves a genuine Error message from import instead of a generic unknown failure", async () => {
		const toastAdd = vi.spyOn(toast, "add");
		importResume.mockRejectedValue(new Error("Disk is full while importing."));
		renderDialog();
		const data = structuredClone(sampleResumeData);
		fireEvent.change(importFileInput(), {
			target: { files: [new File([JSON.stringify(data)], "resume.json", { type: "application/json" })] },
		});
		await screen.findByText("Weekly Resume (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(importResume).toHaveBeenCalledOnce());
		expect(toastAdd).toHaveBeenLastCalledWith(
			expect.objectContaining({
				type: "error",
				description: "Disk is full while importing.",
			}),
		);
		expect(updateResume).not.toHaveBeenCalled();
		toastAdd.mockRestore();
	});

	it("preserves a genuine error from the follow-up title update", async () => {
		const toastAdd = vi.spyOn(toast, "add");
		importResume.mockResolvedValue("backup-import");
		updateResume.mockRejectedValue(new Error("Could not rename imported resume."));
		renderDialog();
		fireEvent.change(importFileInput(), { target: { files: [localBackupFile()] } });
		await screen.findByText("Weekly Resume local backup (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(updateResume).toHaveBeenCalledOnce());
		expect(toastAdd).toHaveBeenLastCalledWith(
			expect.objectContaining({
				type: "error",
				description: "Could not rename imported resume.",
			}),
		);
		expect(navigate).not.toHaveBeenCalled();
		toastAdd.mockRestore();
	});

	it("retries only the title update when the same backup file is imported again", async () => {
		importResume.mockResolvedValue("backup-import");
		updateResume
			.mockRejectedValueOnce(new Error("Could not rename imported resume."))
			.mockResolvedValueOnce({ id: "backup-import" });
		renderDialog();
		fireEvent.change(importFileInput(), { target: { files: [localBackupFile()] } });
		await screen.findByText("Weekly Resume local backup (JSON)");
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(updateResume).toHaveBeenCalledOnce());
		await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).not.toBeDisabled());
		expect(importResume).toHaveBeenCalledOnce();
		expect(navigate).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		await waitFor(() => expect(updateResume).toHaveBeenCalledTimes(2));
		expect(importResume).toHaveBeenCalledOnce();
		expect(navigate).toHaveBeenCalledWith({
			to: "/builder/$resumeId",
			params: { resumeId: "backup-import" },
		});
	});
});
