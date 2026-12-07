import type { Icon } from "@phosphor-icons/react";
import type { BuilderPreviewPageLayout } from "./page-layout";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
	AlignCenterHorizontalIcon,
	AlignTopIcon,
	ArrowUUpLeftIcon,
	ArrowUUpRightIcon,
	ChatCircleDotsIcon,
	LinkSimpleIcon,
	MagnifyingGlassMinusIcon,
	MagnifyingGlassPlusIcon,
} from "@phosphor-icons/react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { useNavigate } from "@tanstack/react-router";
import { m } from "motion/react";
import { useControls, useTransformComponent } from "react-zoom-pan-pinch";
import { useCopyToClipboard } from "usehooks-ts";
import { Button } from "@reactive-resume/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@reactive-resume/ui/components/dropdown-menu";
import { toast } from "@reactive-resume/ui/components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@reactive-resume/ui/components/tooltip";
import { cn } from "@reactive-resume/utils/style";
import {
	isEditableElementFocused,
	useCurrentBuilderResumeSelector,
	useResumeStore,
} from "@/features/resume/builder/draft";
import { FitOnePageButton } from "@/features/resume/builder/fit-button";
import { useGuestEditor } from "@/features/resume/guest/context";
import { authClient } from "@/libs/auth/client";
import { useBuilderPanel } from "./panel-context";

type BuilderDockProps = {
	pageLayout: BuilderPreviewPageLayout;
	onTogglePageLayout: () => void;
	onFitToView: () => void;
	onActualSize: () => void;
};

export function BuilderDock({ pageLayout, onTogglePageLayout, onFitToView, onActualSize }: BuilderDockProps) {
	const guest = useGuestEditor();
	const { data: session } = authClient.useSession();
	// Narrow slices: selecting the whole resume re-renders the dock on every keystroke.
	const panel = useBuilderPanel();
	const isPublic = useCurrentBuilderResumeSelector((resume) => resume.isPublic === true);
	const resumeSlug = useCurrentBuilderResumeSelector((resume) => resume.slug);
	const resumeId = useCurrentBuilderResumeSelector((resume) => resume.id);
	const navigate = useNavigate();

	const [_, copyToClipboard] = useCopyToClipboard();
	const { zoomIn, zoomOut } = useControls();

	const canUndo = useResumeStore((state) => state.canUndo);
	const canRedo = useResumeStore((state) => state.canRedo);
	const undo = useResumeStore((state) => state.undo);
	const redo = useResumeStore((state) => state.redo);

	useHotkey("Mod+0", onFitToView);
	// App-level undo/redo of resume state, scoped to the builder. Mod maps to Cmd (mac) / Ctrl (win/linux).
	// Inside a focused text field, defer to the browser's native input undo; the dock buttons remain
	// available for resume-level history while editing a field.
	useHotkey("Mod+Z", () => {
		if (isEditableElementFocused()) return;
		undo();
	});
	useHotkey("Mod+Shift+Z", () => {
		if (isEditableElementFocused()) return;
		redo();
	});
	useHotkey("Control+Y", () => {
		if (isEditableElementFocused()) return;
		redo();
	});

	const publicUrl =
		session?.user.username && resumeSlug ? `${window.location.origin}/${session.user.username}/${resumeSlug}` : "";

	return (
		<m.div
			initial={{ opacity: 0, y: -18 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.2, ease: "easeOut" }}
			className="absolute inset-x-0 bottom-4 z-10 flex items-center justify-center px-2"
		>
			<m.div
				whileHover={{ y: -2, scale: 1.01 }}
				transition={{ duration: 0.2, ease: "easeOut" }}
				className="flex max-w-full touch-manipulation items-center overflow-x-auto rounded-full bg-popover px-2 opacity-95 shadow-xl transition-opacity will-change-transform md:opacity-75 md:hover:opacity-100 md:focus-within:opacity-100"
			>
				<FitOnePageButton dock />
				<DockIcon icon={ArrowUUpLeftIcon} title={t`Undo`} disabled={!canUndo} onClick={() => undo()} />
				<DockIcon icon={ArrowUUpRightIcon} title={t`Redo`} disabled={!canRedo} onClick={() => redo()} />
				<div className="mx-1 h-8 w-px bg-border" />
				<DockIcon icon={MagnifyingGlassMinusIcon} title={t`Zoom out`} onClick={() => zoomOut(0.15)} />
				<ZoomMenu onFitToView={onFitToView} onActualSize={onActualSize} />
				<DockIcon icon={MagnifyingGlassPlusIcon} title={t`Zoom in`} onClick={() => zoomIn(0.15)} />
				<DockIcon
					icon={pageLayout === "horizontal" ? AlignTopIcon : AlignCenterHorizontalIcon}
					title={t`Toggle page stacking`}
					onClick={onTogglePageLayout}
				/>
				<DockIcon
					icon={ChatCircleDotsIcon}
					title={guest ? t`Open AI assistant` : t`Open AI agent`}
					onClick={() => {
						if (guest) {
							void guest.requestAction("ai");
							return;
						}
						if (!resumeId) return;
						void navigate({ to: "/agent/new", search: { resumeId } });
					}}
				/>
				<div className="mx-1 h-8 w-px bg-border" />
				<DockIcon
					icon={LinkSimpleIcon}
					title={!isPublic || guest ? t`Sharing` : t`Copy URL`}
					onClick={async () => {
						if (guest) {
							void guest.requestAction("sharing");
							return;
						}
						if (!isPublic || !publicUrl) {
							panel?.setPanel("sharing");
							return;
						}
						if (!(await copyToClipboard(publicUrl))) {
							toast.add({ type: "error", description: t`Could not copy the link.` });
							return;
						}
						toast.add({ type: "success", description: t`Resume link copied to clipboard.` });
					}}
				/>
			</m.div>
		</m.div>
	);
}

function ZoomMenu({ onFitToView, onActualSize }: Pick<BuilderDockProps, "onFitToView" | "onActualSize">) {
	const scale = useTransformComponent((ctx) => ctx.state.scale);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						size="sm"
						variant="ghost"
						aria-label={t`Zoom level`}
						className="h-8 min-w-14 px-2 font-medium text-xs tabular-nums"
					>
						{Math.round(scale * 100)}%
					</Button>
				}
			/>

			<DropdownMenuContent side="top" align="center">
				<DropdownMenuItem onClick={onActualSize}>
					<Trans>Actual size (100%)</Trans>
				</DropdownMenuItem>
				<DropdownMenuItem onClick={onFitToView}>
					<Trans>Fit to view</Trans>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

type DockIconProps = {
	title: string;
	icon: Icon;
	disabled?: boolean;
	onClick: () => void;
	iconClassName?: string;
	active?: boolean;
};

function DockIcon({ icon: Icon, title, disabled, onClick, iconClassName, active }: DockIconProps) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<m.div
						className="will-change-transform"
						whileHover={disabled ? undefined : { y: -1, scale: 1.04 }}
						whileTap={disabled ? undefined : { scale: 0.97 }}
						transition={{ duration: 0.15, ease: "easeOut" }}
					>
						<Button
							size="icon"
							variant="ghost"
							disabled={disabled}
							className={cn(active && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary")}
							onClick={onClick}
							aria-label={title}
						>
							<Icon className={cn("size-4", iconClassName)} />
						</Button>
					</m.div>
				}
			/>

			<TooltipContent side="top" align="center" className="font-medium">
				{title}
			</TooltipContent>
		</Tooltip>
	);
}
