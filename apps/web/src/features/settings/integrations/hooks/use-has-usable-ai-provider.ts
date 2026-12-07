import { t } from "@lingui/core/macro";
import { ORPCError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

/**
 * Single source of truth for "is an AI provider ready to use" (enabled AND its connection test succeeded).
 * Replaces the predicate that was duplicated across the import dialog, agent setup, and AI settings.
 */
export function useHasUsableAiProvider(enabled = true, forAgent = false) {
	const {
		data: providers,
		isLoading,
		error,
		refetch,
	} = useQuery({
		...orpc.aiProviders.list.queryOptions({ input: forAgent ? { forAgent } : undefined }),
		enabled,
		retry: (count, error) => !(error instanceof ORPCError && error.status === 412) && count < 1,
	});
	const usableProviders = (enabled ? (providers ?? []) : []).filter(
		(provider) =>
			provider.enabled &&
			provider.testStatus === "success" &&
			(!provider.isSystem || (provider.quota?.remainingToday ?? 0) > 0),
	);

	const builtIn = enabled && providers?.find((provider) => provider.isSystem);
	const quotaExhausted = !error && !usableProviders.length && Boolean(builtIn && builtIn.quota?.remainingToday === 0);
	const unavailableMessage = error
		? error instanceof ORPCError && error.status === 412
			? t`The AI assistant service is unavailable. Please try again later.`
			: t`AI availability could not be checked. Please retry.`
		: !usableProviders.length && builtIn
			? builtIn.quota
				? t`Today's free AI allowance is used up.`
				: t`The free AI allowance is temporarily unavailable.`
			: undefined;
	return {
		unavailableMessage,
		quotaExhausted,
		refetch,
		error,
		hasUsableProvider: usableProviders.length > 0,
		isLoading,
		usableProviders,
	};
}
