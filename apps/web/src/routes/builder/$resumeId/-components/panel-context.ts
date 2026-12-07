import type { GuestPanel } from "@reactive-resume/resume/guest-draft";
import { createContext, useContext } from "react";

export const BuilderPanelContext = createContext<{
	panel: GuestPanel | null;
	setPanel: (panel: GuestPanel | null) => void;
} | null>(null);
export const useBuilderPanel = () => useContext(BuilderPanelContext);
