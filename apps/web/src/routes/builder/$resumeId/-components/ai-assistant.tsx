import type { ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { GearSixIcon, SparkleIcon, XIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@reactive-resume/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@reactive-resume/ui/components/empty";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@reactive-resume/ui/components/sheet";
import { Spinner } from "@reactive-resume/ui/components/spinner";
import { useHasUsableAiProvider } from "@/features/settings/integrations/hooks/use-has-usable-ai-provider";
import { getLocalizedErrorMessage } from "@/libs/error-message";
import { orpc } from "@/libs/orpc/client";
import { useBuilderPanel } from "./panel-context";

const AgentChat = lazy(() =>
	import("@/routes/agent/-components/agent-chat").then((module) => ({ default: module.AgentChat })),
);

type BuilderAiAssistantProps = {
	resumeId: string;
};

type AiAssistantThreadProps = {
	threadId: string;
	quotaExhausted: boolean;
	onClose: () => void;
};

function CenteredState({ children }: { children: ReactNode }) {
	return (
		<Empty className="h-full text-muted-foreground text-sm">
			{children}
			<SheetClose
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						className="absolute inset-e-3 top-3"
						aria-label={t`Close AI assistant`}
					/>
				}
			>
				<XIcon />
			</SheetClose>
		</Empty>
	);
}

function NoProviderHint() {
	return (
		<CenteredState>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<SparkleIcon />
				</EmptyMedia>
				<EmptyTitle>
					<Trans>No AI provider connected</Trans>
				</EmptyTitle>
				<EmptyDescription>
					<Trans>Set up an AI provider to chat about this resume and apply edits automatically.</Trans>
				</EmptyDescription>
			</EmptyHeader>
			<EmptyContent>
				<Button nativeButton={false} render={<Link to="/dashboard/settings/integrations" />}>
					<GearSixIcon />
					<Trans>Set up an AI provider</Trans>
				</Button>
			</EmptyContent>
		</CenteredState>
	);
}

// Loads the full thread detail (messages, actions) once the in-place thread is resolved, then mounts the shared
// agent chat. The builder's own resume-update subscription applies the agent's server-side patches to the live
// store, so edits appear in the preview and undo/version history without any extra wiring here.
function AiAssistantThread({ threadId, onClose, quotaExhausted }: AiAssistantThreadProps) {
	const { data, isLoading, error, refetch } = useQuery(
		orpc.agent.threads.get.queryOptions({ input: { id: threadId }, refetchOnMount: "always" }),
	);

	if (isLoading || !data) {
		return (
			<CenteredState>
				{error ? (
					<>
						<Trans>This assistant could not be opened.</Trans>
						<Button onClick={() => void refetch()}>{t`Retry`}</Button>
					</>
				) : (
					<Spinner />
				)}
			</CenteredState>
		);
	}

	const readOnlyReason = data.isReadOnly
		? data.thread.status === "archived"
			? "archived"
			: "missing"
		: quotaExhausted
			? "quota"
			: null;

	return (
		<AgentChat
			threadId={threadId}
			initialMessages={data.messages}
			isReadOnly={readOnlyReason !== null}
			readOnlyReason={readOnlyReason}
			threadStatus={data.thread.status}
			reviewPatches={data.thread.reviewPatches}
			activeRunId={data.thread.activeRunId}
			actions={data.actions}
			onClose={onClose}
		/>
	);
}

function AiAssistantPanel({ resumeId, onClose }: BuilderAiAssistantProps & { onClose: () => void }) {
	const {
		usableProviders,
		unavailableMessage,
		quotaExhausted,
		isLoading,
		error: providersError,
		refetch,
	} = useHasUsableAiProvider(true, true);
	const queryClient = useQueryClient();
	const {
		mutate,
		data: thread,
		error: setupError,
		variables,
	} = useMutation(
		orpc.agent.threads.getOrCreateForResume.mutationOptions({
			meta: { noInvalidate: true },
			onSuccess: () => {
				void queryClient.invalidateQueries({ queryKey: orpc.agent.threads.list.queryKey() });
			},
		}),
	);
	const providerId = (usableProviders.find((provider) => !provider.isSystem) ?? usableProviders[0])?.id;
	const started = useRef<string | null>(null);
	useEffect(() => {
		if (!providerId || providersError) {
			started.current = null;
			return;
		}
		const key = `${resumeId}:${providerId}`;
		if (started.current === key) return;
		started.current = key;
		mutate({ resumeId, aiProviderId: providerId });
	}, [resumeId, providerId, providersError, mutate]);
	const current = variables?.resumeId === resumeId;
	// A completed free reply remains readable when its quota refresh disables the next send.
	const readable = current && thread && (variables?.aiProviderId === providerId || quotaExhausted);
	if ((unavailableMessage || providersError) && !(quotaExhausted && readable))
		return (
			<CenteredState>
				<p role="status">{unavailableMessage}</p>
				{providersError && <Button onClick={() => void refetch()}>{t`Retry`}</Button>}
				{quotaExhausted && (
					<Link
						to="/dashboard/settings/integrations"
						className={buttonVariants()}
					>{t`Set up a personal AI provider`}</Link>
				)}
			</CenteredState>
		);
	if (providerId && current && variables?.aiProviderId === providerId && setupError)
		return (
			<CenteredState>
				<p role="alert">{getLocalizedErrorMessage(setupError, t`Failed to start the AI assistant.`)}</p>
				<Button onClick={() => mutate({ resumeId, aiProviderId: providerId })}>{t`Retry`}</Button>
			</CenteredState>
		);
	if (!readable || !thread) {
		if (!isLoading && !providerId) return <NoProviderHint />;
		return (
			<CenteredState>
				<Spinner />
			</CenteredState>
		);
	}

	return (
		<Suspense
			fallback={
				<CenteredState>
					<Spinner />
				</CenteredState>
			}
		>
			<AiAssistantThread threadId={thread.id} quotaExhausted={quotaExhausted} onClose={onClose} />
		</Suspense>
	);
}

export function BuilderAiAssistant({ resumeId }: BuilderAiAssistantProps) {
	const panel = useBuilderPanel();
	const [localOpen, setLocalOpen] = useState(false);
	const open = panel ? panel.panel === "ai" : localOpen;
	const setOpen = (next: boolean) => (panel ? panel.setPanel(next ? "ai" : null) : setLocalOpen(next));

	return (
		<Sheet open={open} onOpenChange={setOpen}>
			<Button
				size="icon"
				variant="ghost"
				aria-label={t`Open AI assistant`}
				aria-pressed={open}
				onClick={() => setOpen(true)}
			>
				<SparkleIcon weight={open ? "fill" : "regular"} />
			</Button>

			<SheetContent
				side="right"
				showCloseButton={false}
				className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:max-w-full data-[side=right]:sm:max-w-md data-[side=right]:md:max-w-lg"
			>
				<SheetTitle className="sr-only">
					<Trans>AI assistant</Trans>
				</SheetTitle>
				{/* Remount per open so a fresh thread is resolved and stale chat state is dropped. */}
				{open ? <AiAssistantPanel resumeId={resumeId} onClose={() => setOpen(false)} /> : null}
			</SheetContent>
		</Sheet>
	);
}
