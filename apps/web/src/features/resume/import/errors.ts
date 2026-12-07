import { t } from "@lingui/core/macro";
import { ZodError } from "zod";

/** Only controlled, localized import guidance may be displayed directly. */
export class ResumeImportError extends Error {}

export function localDraftImportMessage(error: unknown) {
	if (error instanceof ZodError && error.issues.length > 0 && error.issues.every((issue) => issue.path[0] === "photo"))
		return t`The photo could not be imported. Choose a readable photo of at most 10 MiB and try again.`;
	if (!(error instanceof Error)) return;
	if (error instanceof ResumeImportError) return error.message;
	switch (error.message) {
		case "LOCAL_VERSION_CHANGED":
			return t`Another tab updated this draft. Cancel the import, back up any edits on this page, then refresh and reselect the file.`;
		case "LOCAL_STORAGE_UNAVAILABLE":
		case "LOCAL_STORAGE_BLOCKED":
		case "LOCAL_WRITE_FAILED_OR_CHANGED":
			return t`Could not save the replacement in this browser. Check the available storage and reopen the draft to check for newer edits.`;
		case "PHOTO_BYTES_UNAVAILABLE":
			return t`The photo could not be imported. Choose a readable photo of at most 10 MiB and try again.`;
	}
	if (error.name === "QuotaExceededError")
		return t`This browser has too little storage for the import. Free some space and try again.`;
}
