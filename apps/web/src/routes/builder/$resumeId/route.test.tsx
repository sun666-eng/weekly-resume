// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { useBuilderPanel } from "./-components/panel-context";
import { DEFAULT_BUILDER_LAYOUT } from "./-store/sidebar";
import { Route } from "./route";

const f = vi.hoisted(() => ({
	read: vi.fn(),
	consume: vi.fn(),
	session: vi.fn(),
	navigate: vi.fn(),
	account: "owner",
}));
vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useLoaderData: () => ({ layout: DEFAULT_BUILDER_LAYOUT }),
		useSearch: () => ({ operation: "operation-1" }),
		useParams: () => ({ resumeId: "resume-1" }),
		useRouteContext: () => ({ session: { user: { id: f.account } } }),
		useNavigate: () => f.navigate,
	}),
	redirect: vi.fn(),
}));
vi.mock("usehooks-ts", async (actual) => ({
	...(await actual<typeof import("usehooks-ts")>()),
	useMediaQuery: () => false,
}));
const loadedResume = { id: "resume-1", data: {}, updatedAt: new Date() };
const builderState = {
	resume: loadedResume,
	resumeId: "resume-1",
	isReady: true,
	initialize: vi.fn(),
	mergeResumeMetadata: vi.fn(),
};
vi.mock("@/features/resume/builder/draft", () => ({
	useResumeStore: (select: (s: typeof builderState) => unknown) => select(builderState),
	bindRuntimeUser: vi.fn(),
	useResumeCleanup: vi.fn(),
	useBuilderResumeUpdateSubscription: vi.fn(),
}));
vi.mock("@/features/resume/builder/draft-recovery", () => ({ loadRecoverableDrafts: () => [] }));
vi.mock("@tanstack/react-query", () => ({ useSuspenseQuery: () => ({ data: loadedResume }) }));
vi.mock("@/libs/orpc/client", () => ({ orpc: { resume: { getById: { queryOptions: () => ({}) } } } }));
vi.mock("@/libs/auth/client", () => ({ authClient: { getSession: f.session } }));
vi.mock("@/features/resume/guest/storage", () => ({ readGuestOperation: f.read, consumeGuestContinuation: f.consume }));
vi.mock("./-components/desktop-builder-shell", () => ({
	DesktopBuilderShell: () => <output>{useBuilderPanel()?.panel ?? "closed"}</output>,
}));
vi.mock("./-components/mobile-builder-shell", () => ({ MobileBuilderShell: () => null }));

const Component = Route.options.component;
if (!Component) throw new Error("Missing builder route component");
const shell = () => (
	<StrictMode>
		<Component />
	</StrictMode>
);
const receipt = () => ({
	id: "operation-1",
	resumeId: "resume-1",
	accountId: "owner",
	state: "claimed",
	action: "ai",
	createdAt: Date.now(),
});
beforeEach(() => {
	vi.resetAllMocks();
	f.account = "owner";
	f.read.mockResolvedValue(receipt());
	f.session.mockResolvedValue({ data: { user: { id: "owner" } } });
	f.consume.mockResolvedValue(true);
});
afterEach(cleanup);
describe("continued builder panels", () => {
	it("shares one pending consumption across StrictMode and navigation effect restarts, without replay on refresh", async () => {
		let finish!: (consumed: boolean) => void;
		f.consume
			.mockImplementationOnce(
				() =>
					new Promise<boolean>((resolve) => {
						finish = resolve;
					}),
			)
			.mockResolvedValue(false);
		const view = render(shell());
		await waitFor(() => expect(f.consume).toHaveBeenCalledExactlyOnceWith("operation-1", "owner"));
		const previous = f.navigate;
		f.navigate = vi.fn();
		view.rerender(shell());
		await act(async () => finish(true));
		expect(screen.getByText("ai")).toBeVisible();
		expect(previous).not.toHaveBeenCalled();
		expect(f.navigate).toHaveBeenCalledExactlyOnceWith({ search: {}, replace: true, resetScroll: false });
		expect(f.consume).toHaveBeenCalledOnce();
		view.unmount();
		f.read.mockResolvedValue({ ...receipt(), state: "attempted" });
		render(shell());
		await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(2));
		expect(screen.getByText("closed")).toBeVisible();
		expect(f.consume).toHaveBeenCalledOnce();
	});
	it.each([{ accountId: "other" }, { resumeId: "other" }, { createdAt: 0 }, { state: "cancelled" }])(
		"ignores an ineligible receipt %j",
		async (overrides) => {
			f.read.mockResolvedValue({ ...receipt(), ...overrides });
			render(shell());
			await waitFor(() => expect(f.navigate).toHaveBeenCalledOnce());
			expect(f.consume).not.toHaveBeenCalled();
			expect(screen.getByText("closed")).toBeVisible();
		},
	);
	it("does not open a panel if the verified session changed", async () => {
		f.session.mockResolvedValue({ data: { user: { id: "other" } } });
		render(shell());
		await waitFor(() => expect(f.navigate).toHaveBeenCalledOnce());
		expect(f.consume).not.toHaveBeenCalled();
	});
});
