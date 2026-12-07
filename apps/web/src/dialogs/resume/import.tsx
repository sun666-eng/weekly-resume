import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { DialogProps } from "../store";
import type { ImportType } from "./import.utils";
import type { ResumeJsonFormat } from "./parse-json";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { DownloadSimpleIcon, FileIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import z from "zod";
import { restoreGuestSnapshot } from "@reactive-resume/resume/guest-draft";
import { Button } from "@reactive-resume/ui/components/button";
import {
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@reactive-resume/ui/components/dialog";
import { FormControl, FormItem, FormLabel, FormMessage } from "@reactive-resume/ui/components/form";
import { Input } from "@reactive-resume/ui/components/input";
import { Spinner } from "@reactive-resume/ui/components/spinner";
import { Switch } from "@reactive-resume/ui/components/switch";
import { Textarea } from "@reactive-resume/ui/components/textarea";
import { toast } from "@reactive-resume/ui/components/toast";
import { Combobox } from "@/components/ui/combobox";
import { localDraftImportMessage, ResumeImportError } from "@/features/resume/import/errors";
import { getImportReviewIssues } from "@/features/resume/import/review";
import { useHasUsableAiProvider } from "@/features/settings/integrations/hooks/use-has-usable-ai-provider";
import { useConfirm } from "@/hooks/use-confirm";
import { useFormBlocker } from "@/hooks/use-form-blocker";
import { getLocalizedErrorMessage } from "@/libs/error-message";
import { resolveLocale } from "@/libs/locale";
import { client, orpc } from "@/libs/orpc/client";
import { useAppForm } from "@/libs/tanstack-form";
import { useDialogStore } from "../store";
import { detectJsonImportType } from "./import.utils";
import { parseResumeJson } from "./parse-json";

const initialImportValues: { type: ImportType; file?: File | undefined } = { type: "", file: undefined };

function createFormSchema(detectedType: (file: File) => ImportType) {
	const matchesDocument = (file: File, type: "pdf" | "docx") => {
		const detected = detectedType(file);
		if (detected) return detected === type;
		const extension = file.name.toLowerCase().split(".").pop();
		return (
			extension === type ||
			((!file.name.includes(".") || extension === "bin") &&
				["", "application/octet-stream", "text/plain"].includes(file.type))
		);
	};
	const jsonFile = z.instanceof(File).refine(
		(file) => {
			const detected = detectedType(file);
			return (
				detected.endsWith("-json") ||
				detected === "weekly-resume-local-backup" ||
				(!detected && (file.type === "application/json" || file.name.toLowerCase().endsWith(".json")))
			);
		},
		{ error: () => t`File must be a JSON file` },
	);
	return z.discriminatedUnion("type", [
		z.object({ type: z.literal("paste"), file: z.instanceof(File).optional() }),
		z.object({ type: z.literal(""), file: z.undefined() }),
		z.object({
			type: z.literal("pdf"),
			file: z.instanceof(File).refine((file) => matchesDocument(file, "pdf"), { error: () => t`File must be a PDF` }),
		}),
		z.object({
			type: z.literal("docx"),
			file: z
				.instanceof(File)
				.refine((file) => matchesDocument(file, "docx"), { error: () => t`File must be a Microsoft Word document` }),
		}),
		z.object({ type: z.literal("doc"), file: z.instanceof(File) }),
		z.object({
			type: z.enum([
				"reactive-resume-json",
				"reactive-resume-v4-json",
				"json-resume-json",
				"weekly-resume-local-backup",
			]),
			file: jsonFile,
		}),
	]);
}

function isImportCancellation(error: unknown) {
	return error instanceof Error && error.message === "CANCELLED";
}

function unwrapLocalBackupJson(text: string) {
	try {
		return restoreGuestSnapshot(JSON.parse(text));
	} catch (error) {
		throw new ResumeImportError(
			localDraftImportMessage(error) ??
				t({
					comment: "Error shown when a local backup JSON file cannot be restored",
					message: "This file is not a valid Weekly Resume local backup.",
				}),
		);
	}
}

function describeImportFailure(error: unknown, source?: "pdf") {
	const fallback = t({
		comment: "Fallback toast when importing a resume fails for an unknown reason",
		message: "An unknown error occurred while importing your resume.",
	});
	const byCode = {
		AI_REQUEST_INVALID: t({
			comment: "Error shown when AI parsing returns invalid resume structure during import",
			message: "The imported file could not be parsed into a valid resume.",
		}),
		AI_PROVIDER_UNREACHABLE: t({
			comment: "Error shown when AI provider is unreachable during PDF/DOCX resume import",
			message: "Could not reach the AI provider. Please try again.",
		}),
	};
	const localMessage = localDraftImportMessage(error);
	if (localMessage) return localMessage;
	if (error && typeof error === "object" && "name" in error) {
		switch (error.name) {
			case "PasswordException":
			case "PdfPasswordRequiredError":
				return t`This PDF is password protected. Save an unprotected copy and try again.`;
			case "PdfTooLargeError":
				return t`This PDF is too large. Choose a file smaller than 25 MB.`;
			case "InvalidPDFException":
			case "MissingPDFException":
			case "UnexpectedResponseException":
			case "ResponseException":
			case "UnknownErrorException":
			case "FormatError":
			case "PdfUnreadableError":
				return t`This file could not be read as a PDF. Export a new copy and try again.`;
		}
	}
	if (source === "pdf") return t`This file could not be read as a PDF. Export a new copy and try again.`;
	const localized = getLocalizedErrorMessage(error, fallback, byCode);
	if (localized !== fallback) return localized;
	if (error instanceof Error && error.message && !/^[A-Z][A-Z_0-9]+$/.test(error.message)) return error.message;
	return fallback;
}

function fileToBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = reader.result as string;
			// remove data URL prefix (e.g., "data:application/pdf;base64," or "data:application/vnd...;base64,")
			resolve(result.split(",")[1]);
		};
		reader.onerror = reject;
		reader.readAsDataURL(file);
	});
}

// #7: sniff the source format from magic bytes + JSON shape rather than trusting the extension/MIME
// (multiple resume interchange formats share the .json extension). Returns "" when unrecognized.
async function detectImportType(file: File): Promise<ImportType> {
	const name = file.name.toLowerCase();
	const mime = file.type;

	const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
	const isPdf = header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46; // "%PDF"
	const isZip = header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04; // "PK\x03\x04"

	if (isPdf) return "pdf";
	if (isZip) return "docx";
	// Encrypted OOXML also uses OLE, so explain how to save an unencrypted copy rather than calling AI.
	const isOle = header[0] === 0xd0 && header[1] === 0xcf && header[2] === 0x11 && header[3] === 0xe0;
	if (isOle || mime === "application/msword" || name.endsWith(".doc")) return "doc";
	const genericMime = [
		"",
		"application/octet-stream",
		"application/zip",
		"application/x-zip-compressed",
		"text/plain",
	].includes(mime);
	if (mime === "application/pdf" || mime === "application/x-pdf" || (genericMime && name.endsWith(".pdf")))
		return "pdf";
	if (
		mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
		(genericMime && name.endsWith(".docx"))
	)
		return "docx";

	if (
		mime === "application/json" ||
		(genericMime &&
			(name.endsWith(".json") ||
				String.fromCharCode(...header)
					.trimStart()
					.startsWith("{")))
	) {
		try {
			return detectJsonImportType(JSON.parse(await file.text()));
		} catch {
			return "";
		}
	}

	return "";
}

async function readLocalDocument(
	file: File,
	type: "pdf" | "docx",
	options?: import("@/features/ats-checker/extract-client").ExtractOptions,
) {
	options?.signal?.throwIfAborted();
	const text =
		type === "docx"
			? import("@/features/resume/import/docx-text").then(({ extractDocxText }) =>
					extractDocxText(file, options?.signal),
				)
			: import("@/features/resume/import/pdf-text").then(async ({ extractPdfLines }) => {
					let lines: string[];
					try {
						lines = await extractPdfLines(file, options);
					} catch (error) {
						options?.signal?.throwIfAborted();
						throw new ResumeImportError(describeImportFailure(error, "pdf"));
					}
					if (!lines.length)
						throw new ResumeImportError(
							t`This PDF has no readable text. It is likely a scan, so there is nothing to import.`,
						);
					return lines.join("\n");
				});
	const [{ parseResumeText }, content] = await Promise.all([import("@reactive-resume/import/plain-text"), text]);
	options?.signal?.throwIfAborted();
	return parseResumeText(content);
}

export function ImportResumeDialog({ data: dialogData }: { data?: DialogProps<"resume.import">["data"] }) {
	const { i18n } = useLingui();
	const confirm = useConfirm();
	const navigate = useNavigate();
	const closeDialog = useDialogStore((state) => state.closeDialog);

	const inputRef = useRef<HTMLInputElement>(null);
	const [isImporting, setIsImporting] = useState<boolean>(false);
	const [useAiForWord, setUseAiForWord] = useState(false);
	const wordAiSwitchId = useId();
	const textInputId = useId();
	const textAiSwitchId = useId();
	const [pastedText, setPastedText] = useState("");
	const [useAiForText, setUseAiForText] = useState(false);
	const lastFileType = useRef<ImportType>("");
	const detectedFile = useRef<{ file: File; type: ImportType } | null>(null);
	const [formSchema] = useState(() =>
		createFormSchema((file) => (detectedFile.current?.file === file ? detectedFile.current.type : "")),
	);
	const selectionSequence = useRef(0);
	const parsing = useRef<AbortController | null>(null);
	const [recognized, setRecognized] = useState<{ file: File; type: "pdf" | "docx"; data: ResumeData }>();
	const [progress, setProgress] = useState("");
	const [recognitionError, setRecognitionError] = useState("");
	const isGuest = !!dialogData?.onPrepared;
	const isOpen = useDialogStore((state) => state.open);
	useEffect(
		() => () => {
			++selectionSequence.current;
			parsing.current?.abort();
		},
		[],
	);

	const pendingNamedImport = useRef<{ file: File; id: string } | null>(null);

	const { mutateAsync: importResume } = useMutation(orpc.resume.import.mutationOptions());
	const { hasUsableProvider, isLoading: isLoadingAiProviders } = useHasUsableAiProvider(!dialogData?.onPrepared);

	const form = useAppForm({
		defaultValues: initialImportValues,
		validators: { onSubmit: formSchema },
		onSubmit: async ({ value }) => {
			const paste = value.type === "paste";
			const textAi = paste && useAiForText && hasUsableProvider && !dialogData?.onPrepared;
			if (value.type === "" || (paste ? !pastedText.trim() : !value.file)) return;
			if (value.type === "doc") return;

			const submittedSequence = selectionSequence.current;
			setIsImporting(true);

			const usesAi =
				!isGuest && (textAi || (value.type === "pdf" && hasUsableProvider) || (value.type === "docx" && useAiForWord));
			const localText = !usesAi && (paste || value.type === "pdf" || value.type === "docx");

			const toastId = toast.add({
				type: "loading",
				title: t`Importing your resume...`,
				description: !usesAi
					? t`This may take a moment. Please do not close the window or refresh the page.`
					: t`This may take a few minutes, depending on the response of the AI provider. Please do not close the window or refresh the page.`,
			});

			try {
				let data: ResumeData | undefined;
				let importedName: string | undefined;

				if (paste) {
					const text = pastedText.trim();
					if (textAi && text.length > 40000)
						throw new ResumeImportError(
							t`AI recognition supports up to 40,000 characters. Shorten the text or use basic import.`,
						);
					data = textAi
						? await client.ai.parseText({ text })
						: (await import("@reactive-resume/import/plain-text")).parseResumeText(text);
				}

				if (value.file && value.type === "weekly-resume-local-backup") {
					const restored = unwrapLocalBackupJson(await value.file.text());
					data = restored.data;
					importedName = restored.name;
				}

				if (
					value.file &&
					(value.type === "json-resume-json" ||
						value.type === "reactive-resume-json" ||
						value.type === "reactive-resume-v4-json")
				) {
					data = parseResumeJson(await value.file.text(), value.type as ResumeJsonFormat);
				}

				if (value.file && (value.type === "pdf" || value.type === "docx")) {
					if (isGuest) {
						if (recognized?.file !== value.file || recognized.type !== value.type)
							throw new ResumeImportError(t`Wait for recognition to finish for the selected file.`);
						data = structuredClone(recognized.data);
					} else if (value.type === "pdf" ? hasUsableProvider || isLoadingAiProviders : useAiForWord) {
						if (isLoadingAiProviders)
							throw new ResumeImportError(t`Loading AI providers. Please try again in a moment.`);
						if (!hasUsableProvider)
							throw new ResumeImportError(
								t`This feature requires a connected AI provider. Please set one up in the settings.`,
							);
						const file = { name: value.file.name, data: await fileToBase64(value.file) };
						data =
							value.type === "pdf"
								? await client.ai.parsePdf({ file })
								: await client.ai.parseDocx({
										mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
										file,
									});
					} else {
						data = await readLocalDocument(value.file, value.type);
					}
				}

				if (!data) {
					throw new ResumeImportError(
						t({
							comment: "Error shown when AI import endpoint returns no parsed resume data",
							message: "No data was returned from the AI provider.",
						}),
					);
				}

				// Local text has no authored resume locale. Resolve it here, before either guest
				// replacement or account import. Structured JSON keeps the parser's existing rules.
				if (localText) data.metadata.page.locale = resolveLocale(i18n.locale);

				// PDF/Word recognition is inherently ambiguous. Warn before creating the new resume;
				// JSON round-trips retain deliberate user-authored titles without an extra prompt.
				const issues = paste || value.type === "pdf" || value.type === "docx" ? getImportReviewIssues(data) : [];
				if (issues.length > 0) {
					toast.close(toastId);
					const details = issues.slice(0, 5).map((issue) => {
						const label = issue.label.slice(0, 80);
						if (issue.kind === "prose-title") return t`Possible body text in a section title: ${label}`;
						if (issue.kind === "contaminated-name") return t`Name may include an objective or contact field: ${label}`;
						if (issue.kind === "missing-name") return t`No name was recognized; check the name and objective: ${label}`;
						if (issue.kind === "ambiguous-header") return t`Check the boundary between name and objective: ${label}`;
						return t`Position not recognized: ${label}`;
					});
					const accepted = await confirm(t`Check the recognized fields`, {
						description: `${dialogData?.onPrepared ? t({ id: "guest.importReview", message: "Some fields may need correcting. Review them in the editor after confirming replacement of the local draft. You can take a local backup first." }) : t`Some fields may need correcting. Import a new resume and review these fields in the editor; your existing resumes will stay unchanged.`} ${details.join(" · ")}`,
						confirmText: t`Import and review`,
						cancelText: t`Cancel import`,
					});
					if (!accepted) {
						toast.close(toastId);
						return;
					}
				}

				if (dialogData?.onPrepared) {
					if (submittedSequence !== selectionSequence.current) throw new Error("CANCELLED");
					const onPrepared: (next: ResumeData, name?: string) => Promise<void> = dialogData.onPrepared;
					if (importedName) await onPrepared(data, importedName);
					else await onPrepared(data);
					toast.close(toastId);
					closeDialog();
					return;
				}
				const pending = pendingNamedImport.current;
				const id = !paste && pending && pending.file === value.file ? pending.id : await importResume({ data });
				if (importedName && value.file) {
					if (pending?.file !== value.file) pendingNamedImport.current = { file: value.file, id };
					await orpc.resume.update.call({ id, name: importedName });
				}
				pendingNamedImport.current = null;
				toast.add({
					type: "success",
					title: null,
					description: t`Your resume has been imported.`,
					id: toastId,
				});
				closeDialog();
				void navigate({ to: "/builder/$resumeId", params: { resumeId: id } });
			} catch (error: unknown) {
				if (isImportCancellation(error)) {
					toast.close(toastId);
					return;
				}
				toast.add({
					type: "error",
					title: null,
					description: describeImportFailure(error),
					id: toastId,
				});
			} finally {
				setIsImporting(false);
			}
		},
	});

	const type = useStore(form.store, (s) => s.values.type);
	const file = useStore(form.store, (s) => s.values.file);
	const localDocument = isGuest && (type === "pdf" || type === "docx");
	useEffect(() => {
		setRecognized(undefined);
		setProgress("");
		setRecognitionError("");
		if (!isGuest || !file || (type !== "pdf" && type !== "docx") || !isOpen) return;
		const controller = new AbortController();
		parsing.current = controller;
		setProgress(t`Reading the file in this browser…`);
		void readLocalDocument(file, type, {
			signal: controller.signal,
			onProgress: ({ page, pageCount }) => {
				if (pageCount && !controller.signal.aborted) setProgress(t`Reading page ${page} of ${pageCount}…`);
			},
		})
			.then((data) => {
				if (controller.signal.aborted) return;
				setRecognized({ file, type, data });
				setProgress(t`Recognition complete. Review the result before replacing this draft.`);
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted) return;
				setProgress("");
				setRecognitionError(describeImportFailure(error));
			});
		return () => controller.abort();
	}, [file, isGuest, type, isOpen]);
	const paste = type === "paste";
	const aiRequired = (type === "docx" && useAiForWord) || (paste && useAiForText && hasUsableProvider);
	const chooseSource = (text: boolean) => {
		if (text === paste) return;
		parsing.current?.abort();
		++selectionSequence.current;
		if (text) lastFileType.current = type;
		form.setFieldValue("type", text ? "paste" : lastFileType.current);
	};
	const pdfWithoutAi = type === "pdf" && !isLoadingAiProviders && !hasUsableProvider;

	const onSelectFile = () => {
		if (!inputRef.current) return;
		inputRef.current.click();
	};

	const onUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const selected = e.target.files?.[0];
		e.target.value = "";
		if (!selected) return;
		parsing.current?.abort();
		pendingNamedImport.current = null;
		const sequence = ++selectionSequence.current;
		setUseAiForWord(false);
		form.setFieldValue("file", selected);
		form.setFieldValue("type", "");
		// #7: pre-select the source format from the file's content; the user can still override below.
		let detected: ImportType;
		try {
			detected = await detectImportType(selected);
		} catch {
			if (sequence === selectionSequence.current) setRecognitionError(t`The file could not be read. Choose it again.`);
			return;
		}
		if (sequence !== selectionSequence.current) return;
		detectedFile.current = { file: selected, type: detected };
		lastFileType.current = detected;
		if (form.getFieldValue("type") !== "paste") form.setFieldValue("type", detected);
	};

	// #6: only warn about unsaved changes once a file has actually been chosen — not on a bare type selection.
	useFormBlocker(form, { shouldBlock: () => Boolean(file || pastedText.trim()) });

	// The provider link navigates away while this dialog stays mounted over the new page, so the
	// unsaved-changes guard (which only runs on a close attempt) fires far too late. Confirm first,
	// then close and navigate ourselves.
	const onSetUpProvider = async (event: React.MouseEvent<HTMLAnchorElement>) => {
		// Modifier and middle clicks open a new tab: the user is not leaving this page, so let the
		// browser handle the link and keep the dialog exactly as it is.
		if (event.defaultPrevented || event.button !== 0) return;
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

		event.preventDefault();

		if (file) {
			const confirmed = await confirm(t`Leave to set up an AI provider?`, {
				description: t`You'll be taken to the Integrations page. The file you selected won't be imported.`,
				confirmText: t`Leave`,
				cancelText: t`Stay`,
			});

			if (!confirmed) return;
		}

		closeDialog();
		await navigate({ to: "/dashboard/settings/integrations" });
	};

	return (
		<DialogContent>
			<DialogHeader>
				<DialogTitle className="flex items-center gap-x-2">
					<DownloadSimpleIcon />
					<Trans>Import an existing resume</Trans>
				</DialogTitle>
				<DialogDescription>
					<Trans>Import a file or paste your resume text.</Trans>
				</DialogDescription>
			</DialogHeader>

			<form
				className="space-y-4"
				onSubmit={(event) => {
					event.preventDefault();
					event.stopPropagation();
					void form.handleSubmit();
				}}
			>
				<fieldset className="flex gap-2" aria-label={t`Import source`}>
					<Button
						type="button"
						variant={paste ? "outline" : "secondary"}
						aria-pressed={!paste}
						disabled={isImporting}
						onClick={() => chooseSource(false)}
					>{t`File`}</Button>
					<Button
						type="button"
						variant={paste ? "secondary" : "outline"}
						aria-pressed={paste}
						disabled={isImporting}
						onClick={() => chooseSource(true)}
					>{t`Paste Resume Text`}</Button>
				</fieldset>
				{paste ? (
					<div className="grid gap-3">
						<label htmlFor={textInputId} className="font-medium text-sm">{t`Resume text`}</label>
						<Textarea
							id={textInputId}
							rows={8}
							disabled={isImporting}
							value={pastedText}
							onChange={(event) => setPastedText(event.target.value)}
						/>
						{!dialogData?.onPrepared && hasUsableProvider && (
							<label htmlFor={textAiSwitchId} className="flex items-center gap-2 text-sm">
								<Switch
									id={textAiSwitchId}
									checked={useAiForText}
									disabled={isImporting}
									onCheckedChange={setUseAiForText}
								/>
								{t`AI-enhanced recognition`}
							</label>
						)}
						<p className="text-muted-foreground text-xs">
							{useAiForText && hasUsableProvider
								? t`The pasted text will be sent to your AI provider when you import.`
								: t`Basic recognition runs in your browser.`}
						</p>
					</div>
				) : (
					<form.Field name="file">
						{(field) => (
							<FormItem hasError={field.state.meta.isTouched && field.state.meta.errors.length > 0}>
								<FormLabel>
									<Trans>File</Trans>
								</FormLabel>
								<FormControl>
									<Input type="file" className="hidden" ref={inputRef} onChange={onUploadFile} />

									<Button
										type="button"
										disabled={isImporting}
										variant="outline"
										className="h-auto w-full flex-col border-dashed py-8 font-normal"
										onClick={onSelectFile}
									>
										{field.state.value ? (
											<>
												<FileIcon weight="thin" size={32} />
												<p>{field.state.value.name}</p>
											</>
										) : (
											<>
												<UploadSimpleIcon weight="thin" size={32} />
												<Trans>Click here to select a file to import</Trans>
											</>
										)}
									</Button>
								</FormControl>
								<FormMessage errors={field.state.meta.errors} />
							</FormItem>
						)}
					</form.Field>
				)}

				{!paste && file && (
					<form.Field name="type">
						{(field) => (
							<FormItem hasError={field.state.meta.isTouched && field.state.meta.errors.length > 0}>
								<FormLabel>
									<Trans>Type</Trans>
								</FormLabel>
								<FormControl
									render={
										<Combobox
											showClear={false}
											disabled={isImporting || type === "doc"}
											value={field.state.value}
											onValueChange={(value) => {
												++selectionSequence.current;
												field.handleChange(value as ImportType);
											}}
											options={[
												{
													value: "weekly-resume-local-backup",
													label: t({
														comment: "Import source option for Weekly Resume local backup JSON",
														message: "Weekly Resume local backup (JSON)",
													}),
												},
												{
													value: "reactive-resume-json",
													label: t({
														comment: "Import source option for current Weekly Resume JSON format",
														message: "Weekly Resume (JSON)",
													}),
												},
												{
													value: "reactive-resume-v4-json",
													label: t({
														comment:
															"Import source option for legacy Reactive Resume v4 JSON format; the zh-CN translation labels it as the legacy format",
														message: "Reactive Resume v4 (JSON)",
													}),
												},
												{
													value: "json-resume-json",
													label: t({
														comment: "Import source option for standard JSON Resume format",
														message: "JSON Resume",
													}),
												},
												{
													value: "pdf",
													textValue: "PDF",
													label: "PDF",
												},
												{
													value: "docx",
													textValue: t({
														comment: "File format label in import source selector",
														message: "Microsoft Word",
													}),
													label: t`Microsoft Word`,
												},
												{ value: "doc", label: "Word (.doc)" },
											]}
										/>
									}
								/>
								{!field.state.value && (
									<p className="text-muted-foreground text-xs">
										<Trans>We couldn't detect the format automatically. Choose it above.</Trans>
									</p>
								)}
								<FormMessage errors={field.state.meta.errors} />
							</FormItem>
						)}
					</form.Field>
				)}

				{type === "doc" && (
					<p role="alert" className="rounded-md border border-dashed p-3 text-sm">
						<Trans>
							Old .doc and password-protected Word files are not supported. Open the file in Word or WPS and save an
							unencrypted .docx copy, then import it again.
						</Trans>
					</p>
				)}
				{type === "docx" && (
					<div className="space-y-3 rounded-md border p-3 text-sm">
						<p className="font-medium">
							<Trans>Basic import is available without AI.</Trans>
						</p>
						<p className="text-muted-foreground">
							<Trans>
								We read the document text in your browser and recognize resume fields. Review the result; photos and
								Word formatting are not imported.
							</Trans>
						</p>
						{!dialogData?.onPrepared && (
							<label htmlFor={wordAiSwitchId} className="flex cursor-pointer items-center gap-3">
								<Switch
									id={wordAiSwitchId}
									checked={useAiForWord}
									disabled={isImporting}
									onCheckedChange={setUseAiForWord}
								/>
								<Trans>AI-enhanced recognition</Trans>
							</label>
						)}
						{useAiForWord && (
							<p className="text-muted-foreground">
								<Trans>The document will be sent to your connected AI provider for recognition when you import.</Trans>
							</p>
						)}
					</div>
				)}
				{aiRequired && !isLoadingAiProviders && !hasUsableProvider && (
					<div className="flex flex-col gap-3 rounded-md border border-dashed p-3 text-sm lg:flex-row lg:items-center lg:justify-between">
						<span className="text-muted-foreground">
							<Trans>AI-enhanced recognition requires a connected AI provider. Turn it off to use basic import.</Trans>
						</span>
						<Button
							size="sm"
							variant="secondary"
							nativeButton={false}
							render={
								<Link to="/dashboard/settings/integrations" onClick={onSetUpProvider}>
									{t`Set up a provider`}
								</Link>
							}
						/>
					</div>
				)}

				{isGuest && type === "pdf" && (
					<p className="rounded-md border border-dashed p-3 text-muted-foreground text-sm">
						{t`PDF import reads text in this browser. Photos and page formatting are not imported.`}
					</p>
				)}
				{pdfWithoutAi && !isGuest && (
					<div className="rounded-md border border-dashed p-3 text-muted-foreground text-sm">
						<Trans>
							No AI provider is connected, so we will read the text out of the PDF here in your browser and fill in what
							we can recognize. Expect to tidy up the result.
						</Trans>
					</div>
				)}

				{recognitionError && <p role="alert">{recognitionError}</p>}
				{localDocument && (
					<div className="flex flex-wrap items-center gap-2">
						<p role="status">{progress}</p>
						{recognized?.data.basics.name && <p>{recognized.data.basics.name}</p>}
						<Button
							type="button"
							variant="outline"
							disabled={isImporting}
							onClick={() => {
								++selectionSequence.current;
								parsing.current?.abort();
								form.setFieldValue("file", undefined);
								form.setFieldValue("type", "");
								lastFileType.current = "";
							}}
						>{t`Cancel import`}</Button>
					</div>
				)}
				<DialogFooter>
					<Button
						type="submit"
						disabled={
							!type ||
							(localDocument && (recognized?.file !== file || recognized?.type !== type)) ||
							(paste ? !pastedText.trim() : !file) ||
							type === "doc" ||
							isImporting ||
							(aiRequired && (!hasUsableProvider || isLoadingAiProviders))
						}
					>
						{isImporting ? <Spinner /> : null}
						{isImporting ? t`Importing…` : t`Import`}
					</Button>
				</DialogFooter>
			</form>
		</DialogContent>
	);
}
