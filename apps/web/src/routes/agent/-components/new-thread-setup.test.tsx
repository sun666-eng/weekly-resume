// @vitest-environment happy-dom
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { NewThreadSetup } from "./new-thread-setup";

vi.mock("usehooks-ts", () => ({ useIsClient: () => true }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, ...props }: ComponentProps<"a"> & { to: string }) => <a href={to} {...props} />,
	useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [] }), useMutation: () => ({ mutate: vi.fn() }) }));
vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		resume: { list: { queryOptions: () => ({}) } },
		agent: { threads: { create: { mutationOptions: () => ({}) } } },
	},
}));
vi.mock("@/features/settings/integrations/hooks/use-has-usable-ai-provider", () => ({
	useHasUsableAiProvider: () => ({
		usableProviders: [],
		quotaExhausted: true,
		unavailableMessage: "Today's free AI allowance is used up.",
	}),
}));
vi.mock("@/components/ui/combobox", () => ({ Combobox: () => null }));
it("keeps the personal provider settings reachable after the daily quota is exhausted", () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	render(
		<I18nProvider i18n={i18n}>
			<NewThreadSetup />
		</I18nProvider>,
	);
	expect(screen.getByRole("status")).toHaveTextContent("Today's free AI allowance is used up.");
	expect(screen.getByRole("link", { name: "Set up a personal AI provider" })).toHaveAttribute(
		"href",
		"/dashboard/settings/integrations",
	);
	expect(screen.getByRole("button", { name: "Start thread" })).toBeDisabled();
});
