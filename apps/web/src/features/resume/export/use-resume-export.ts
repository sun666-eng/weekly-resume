import type { ResumeExportTarget } from "@reactive-resume/resume/export-sections";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { PublicResumePdfOptions } from "@/features/resume/public/public-pdf";
import { t } from "@lingui/core/macro";
import { useCallback, useState } from "react";
import { getResumeSectionTitle } from "@reactive-resume/pdf/section-title";
import { getResumeExportData, resumeHasCoverLetter } from "@reactive-resume/resume/export-sections";
import { buildMarkdown } from "@reactive-resume/resume/markdown";
import { toast } from "@reactive-resume/ui/components/toast";
import { downloadWithAnchor, generateFilename } from "@reactive-resume/utils/file";
import { resolvePublicResumePdfBlob } from "@/features/resume/public/public-pdf";
import { isWeChatBrowser } from "@/libs/browser-env";
import { client } from "@/libs/orpc/client";
import { createSectionTitleResolverForLocale } from "@/libs/resume/section-title-locale";
import { useGuestEditor } from "../guest/context";
import { prepareDocxPhoto } from "./docx-photo";

const createResumePdfBlob = async (...args: Parameters<typeof import("./pdf-document").createResumePdfBlob>) =>
	(await import("./pdf-document")).createResumePdfBlob(...args);

/**
 * Section titles are stored empty by default and resolved (locale-aware) at render time. PDF does
 * this via an injected resolver; DOCX and Markdown reuse the same resolution here so their section
 * headings aren't blank. Returns a `(sectionId) => title` function.
 */
const createSectionTitleResolver = async (data: ResumeData) => {
	const resolveSectionTitle = await createSectionTitleResolverForLocale(data.metadata.page.locale);
	const dataWithResolver = { ...data, resolveSectionTitle };
	return (sectionId: string) => getResumeSectionTitle(dataWithResolver, sectionId);
};

// ponytail: loosened from Resume to Pick so public-resume (where name may be "" for non-owners) can reuse
type ExportableResume = {
	persistence?: "local";
	id?: string;
	name: string;
	slug: string;
	data: ResumeData;
};

type UseResumeExportOptions = {
	publicResumePdf?: PublicResumePdfOptions;
	propagateErrors?: boolean;
};

const getExportName = (resume: ExportableResume) => resume.name || resume.data.basics.name || resume.slug;
const getTargetExportName = (resume: ExportableResume, target: ResumeExportTarget) =>
	target === "cover-letter" ? `${getExportName(resume)} Cover Letter` : getExportName(resume);

type DownloadPdfOptions = {
	includeCoverLetterHeader?: boolean;
};

function downloadExport(blob: Blob, filename: string) {
	downloadWithAnchor(blob, filename);
	if (isWeChatBrowser()) {
		toast.add({
			type: "info",
			description: t`To save this file in WeChat, tap “···” in the top-right corner and choose “Open in Browser”.`,
		});
	}
}

/**
 * Single source of truth for resume export (PDF / DOCX / JSON / Print). Previously duplicated verbatim
 * between the builder dock and the right-panel Export section (#17).
 */
export function useResumeExport(resume: ExportableResume | undefined, exportOptions: UseResumeExportOptions = {}) {
	const guest = useGuestEditor();
	const [isExporting, setIsExporting] = useState(false);
	const hasCoverLetter = !!resume && resumeHasCoverLetter(resume.data);

	const onDownloadJSON = useCallback(() => {
		if (guest) {
			void guest.requestAction("json");
			return;
		}
		if (!resume || resume.persistence === "local") return;
		const blob = new Blob([JSON.stringify(resume.data, null, 2)], { type: "application/json" });
		downloadExport(blob, generateFilename(getExportName(resume), "json"));
	}, [resume, guest]);

	const onDownloadMarkdown = useCallback(
		async (target: ResumeExportTarget = "resume") => {
			if (guest) {
				await guest.requestAction("markdown", { target });
				return;
			}
			if (!resume || resume.persistence === "local") return;
			if (target === "cover-letter" && !resumeHasCoverLetter(resume.data)) return;
			const data = getResumeExportData(resume.data, target);
			const resolveTitle = await createSectionTitleResolver(data);
			const blob = new Blob([buildMarkdown(data, resolveTitle)], { type: "text/markdown" });
			downloadExport(blob, generateFilename(getTargetExportName(resume, target), "md"));
		},
		[resume, guest],
	);

	const onDownloadDOCX = useCallback(
		async (target: ResumeExportTarget = "resume") => {
			if (guest) {
				await guest.requestAction("docx", { target });
				return;
			}
			if (!resume || resume.persistence === "local") return;
			if (target === "cover-letter" && !resumeHasCoverLetter(resume.data)) return;
			try {
				const { buildDocx } = await import("@reactive-resume/docx");
				const data = getResumeExportData(resume.data, target);
				const resolveTitle = await createSectionTitleResolver(data);
				const blob = await buildDocx(data, resolveTitle, await prepareDocxPhoto(data));
				downloadExport(blob, generateFilename(getTargetExportName(resume, target), "docx"));
			} catch {
				toast.add({ type: "error", description: t`Could not generate the DOCX. Please try again.` });
				if (exportOptions.propagateErrors) throw new Error("EXPORT_FAILED");
			}
		},
		[resume, guest, exportOptions.propagateErrors],
	);

	const onDownloadPDF = useCallback(
		async (target: ResumeExportTarget = "resume", downloadOptions?: DownloadPdfOptions) => {
			if (guest) {
				await guest.requestAction("pdf", { target, ...downloadOptions });
				return;
			}
			if (!resume || resume.persistence === "local") return;
			if (target === "cover-letter" && !resumeHasCoverLetter(resume.data)) return;
			const toastId = toast.add({
				type: "loading",
				description: t`Generating your PDF...`,
			});
			setIsExporting(true);
			try {
				const data = exportOptions.publicResumePdf ? resume.data : getResumeExportData(resume.data, target);
				const blob = exportOptions.publicResumePdf
					? await resolvePublicResumePdfBlob({ data, ...exportOptions.publicResumePdf })
					: await createResumePdfBlob(
							data,
							undefined,
							target === "cover-letter"
								? { includeCoverLetterHeader: downloadOptions?.includeCoverLetterHeader }
								: undefined,
						);
				downloadExport(blob, generateFilename(getTargetExportName(resume, target), "pdf"));
				if (exportOptions.publicResumePdf) {
					// Statistics are best effort and must not delay or fail a completed browser download.
					void client.resume.statistics
						.recordDownload(exportOptions.publicResumePdf.publicResume)
						.catch(() => undefined);
				}
			} catch {
				toast.add({ type: "error", description: t`Could not generate the PDF. Please try again.` });
				if (exportOptions.propagateErrors) throw new Error("EXPORT_FAILED");
			} finally {
				setIsExporting(false);
				toast.close(toastId);
			}
		},
		[exportOptions.publicResumePdf, exportOptions.propagateErrors, resume, guest],
	);

	const onPrint = useCallback(async () => {
		if (guest) {
			await guest.requestAction("print");
			return;
		}
		if (!resume || resume.persistence === "local") return;
		const toastId = toast.add({ type: "loading", description: t`Preparing your resume for printing...` });
		setIsExporting(true);
		try {
			const blob = exportOptions.publicResumePdf
				? await resolvePublicResumePdfBlob({ data: resume.data, ...exportOptions.publicResumePdf })
				: await createResumePdfBlob(resume.data);
			const url = URL.createObjectURL(blob);
			// ponytail: print the generated PDF via a hidden iframe (reliable in Chromium). If the browser
			// blocks iframe printing, fall back to opening the PDF in a new tab so the user can print manually.
			const iframe = document.createElement("iframe");
			iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
			iframe.src = url;
			iframe.onload = () => {
				try {
					iframe.contentWindow?.focus();
					iframe.contentWindow?.print();
				} catch {
					window.open(url, "_blank", "noopener");
				}
				setTimeout(() => {
					iframe.remove();
					URL.revokeObjectURL(url);
				}, 60_000);
			};
			document.body.appendChild(iframe);
		} catch {
			toast.add({
				type: "error",
				description: t`Could not prepare your resume for printing. Please try again.`,
			});
			if (exportOptions.propagateErrors) throw new Error("PRINT_FAILED");
		} finally {
			setIsExporting(false);
			toast.close(toastId);
		}
	}, [exportOptions.publicResumePdf, exportOptions.propagateErrors, resume, guest]);

	return { onDownloadJSON, onDownloadMarkdown, onDownloadDOCX, onDownloadPDF, onPrint, isExporting, hasCoverLetter };
}
