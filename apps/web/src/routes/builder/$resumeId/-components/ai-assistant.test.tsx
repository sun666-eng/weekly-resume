// @vitest-environment happy-dom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BuilderAiAssistant } from "./ai-assistant";

const f = vi.hoisted(() => ({
	open: vi.fn(),
	availability: vi.fn(),
	listKey: ["threads", "list"],
	thread: vi.fn(),
	options: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, ...props }: ComponentProps<"a"> & { to: string }) => <a href={to} {...props} />,
}));
vi.mock("@/routes/agent/-components/agent-chat", () => ({
	AgentChat: ({ threadId, readOnlyReason }: { threadId: string; readOnlyReason: string | null }) => (
		<p data-readonly={readOnlyReason}>Chat {threadId}</p>
	),
}));
vi.mock("@/features/settings/integrations/hooks/use-has-usable-ai-provider", () => ({
	useHasUsableAiProvider: f.availability,
}));
vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		agent: {
			threads: {
				list: { queryKey: () => f.listKey },
				getOrCreateForResume: {
					mutationOptions: (options: object) => {
						f.options(options);
						return { ...options, mutationFn: f.open };
					},
				},
				get: {
					queryOptions: ({ input }: { input: { id: string } }) => ({
						queryKey: ["threads", "get", input.id],
						queryFn: f.thread,
					}),
				},
			},
		},
	},
}));

const app = (client: QueryClient) => (
	<I18nProvider i18n={i18n}>
		<QueryClientProvider client={client}>
			<BuilderAiAssistant resumeId="resume" />
		</QueryClientProvider>
	</I18nProvider>
);
const available = (ids: string[]) => ({ usableProviders: ids.map((id) => ({ id, isSystem: id === "system" })) });
function mount() {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(client, "invalidateQueries");
	const view = render(app(client));
	fireEvent.click(screen.getByRole("button", { name: "Open AI assistant" }));
	return { refresh: () => view.rerender(app(client)), invalidate };
}
beforeEach(() => {
	vi.resetAllMocks();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	f.availability.mockReturnValue(available(["system"]));
	f.open.mockResolvedValue({ id: "existing" });
	f.thread.mockResolvedValue({ messages: [], actions: [], thread: { status: "active" }, isReadOnly: false });
});
afterEach(cleanup);
describe("in-place resume assistant", () => {
	it("passes a working personal provider to the same resume when availability changes and only invalidates the thread list", async () => {
		const { refresh, invalidate } = mount();
		await screen.findByText("Chat existing");
		expect(f.open.mock.calls[0]?.[0]).toEqual({ resumeId: "resume", aiProviderId: "system" });
		f.availability.mockReturnValue(available(["system", "personal"]));
		refresh();
		await waitFor(() => expect(f.open.mock.calls[1]?.[0]).toEqual({ resumeId: "resume", aiProviderId: "personal" }));
		expect(f.options).toHaveBeenCalledWith(expect.objectContaining({ meta: { noInvalidate: true } }));
		expect(invalidate.mock.calls.map((call) => call[0])).toEqual([{ queryKey: f.listKey }, { queryKey: f.listKey }]);
		expect(screen.getByRole("dialog").className).toContain("data-[side=right]:w-full");
		expect(screen.getByRole("dialog").className).toContain("data-[side=right]:md:max-w-lg");
	});
	it("keeps the last free reply readable while disabling new sends when its quota refresh arrives", async () => {
		const { refresh } = mount();
		const chat = await screen.findByText("Chat existing");
		f.availability.mockReturnValue({
			usableProviders: [],
			quotaExhausted: true,
			unavailableMessage: "Free allowance used up",
		});
		refresh();
		expect(screen.getByText("Chat existing")).toBe(chat);
		expect(chat).toHaveAttribute("data-readonly", "quota");
		expect(f.open).toHaveBeenCalledOnce();
	});
	it("links an exhausted free account directly to personal provider settings", async () => {
		f.availability.mockReturnValue({
			usableProviders: [],
			quotaExhausted: true,
			unavailableMessage: "Free allowance used up",
		});
		mount();
		expect(await screen.findByRole("link", { name: "Set up a personal AI provider" })).toHaveAttribute(
			"href",
			"/dashboard/settings/integrations",
		);
		expect(f.open).not.toHaveBeenCalled();
	});
	it("retries a failed availability check", async () => {
		const refetch = vi.fn();
		f.availability.mockReturnValue({
			usableProviders: [],
			error: new Error("Unavailable"),
			unavailableMessage: "Could not check availability",
			refetch,
		});
		mount();
		fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
		expect(refetch).toHaveBeenCalledOnce();
		expect(f.open).not.toHaveBeenCalled();
	});
	it("retries thread setup without creating a second chat UI", async () => {
		f.open.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ id: "existing" });
		mount();
		fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
		await screen.findByText("Chat existing");
		expect(f.open).toHaveBeenCalledTimes(2);
	});
});
