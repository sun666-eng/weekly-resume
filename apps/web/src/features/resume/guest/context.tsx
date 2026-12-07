import type { GuestAction, GuestExportOptions } from "@reactive-resume/resume/guest-draft";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { createContext, useContext } from "react";

export type GuestEditorContext = {
	status: string;
	requestAction: (action: GuestAction, options?: GuestExportOptions) => Promise<void>;
	backup: () => Promise<void>;
	prepareReplacement: () => (data: ResumeData, name?: string) => Promise<void>;
	clear: () => Promise<void>;
	photoBusy: (busy: boolean) => void;
};
export const GuestContext = createContext<GuestEditorContext | null>(null);
export const useGuestEditor = () => useContext(GuestContext);
