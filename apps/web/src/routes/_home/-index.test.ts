// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: unknown) => ({ options }),
	lazyRouteComponent: () => () => null,
	redirect: (options: unknown) => options,
}));
vi.mock("@/libs/orpc/client", () => ({
	orpc: { resume: { getRoot: { queryOptions: () => ({ queryKey: ["root"] }) } } },
}));
// The homepage component is unrelated to the loader/head boundary under test.
vi.mock("@/features/homepage/page", () => ({ Homepage: () => null }));
const { Route } = await import("./index");

describe("home root mode", () => {
	it("consumes the server marketing marker once, then checks root mode on subsequent loads", async () => {
		const marker = document.createElement("meta");
		marker.name = "weekly-marketing-home";
		document.head.appendChild(marker);
		const fetchQuery = vi.fn().mockResolvedValue({ status: "unavailable" });
		const loader = Route.options.loader;
		if (typeof loader !== "function") throw new Error("Missing home loader");
		const args = { context: { queryClient: { fetchQuery } } } as never;
		try {
			expect(await loader(args)).toEqual({ root: { status: "disabled" } });
			expect(marker.isConnected).toBe(false);
			expect(fetchQuery).not.toHaveBeenCalled();
			expect(await loader(args)).toEqual({ root: { status: "unavailable" } });
			expect(fetchQuery).toHaveBeenCalledOnce();
		} finally {
			marker.remove();
		}
	});
	it("uses server canonical root for public metadata", async () => {
		const head = await Route.options.head?.({
			loaderData: {
				root: {
					status: "public",
					canonicalUrl: "https://configured.example/",
					username: "owner",
					slug: "resume",
					resume: { data: defaultResumeData, name: "Root Fixture" },
				},
			},
		} as never);
		expect(head).toMatchObject({ links: [{ rel: "canonical", href: "https://configured.example/" }] });
		expect(head?.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
		expect(head?.scripts).toBeUndefined();
	});
	it("keeps unavailable metadata free from target details and marketing structured data", async () => {
		const head = await Route.options.head?.({
			loaderData: { root: { status: "unavailable", canonicalUrl: "https://configured.example/" } },
		} as never);
		expect(head?.meta).toContainEqual({ name: "robots", content: "noindex, follow" });
		expect(head?.scripts).toBeUndefined();
	});
	it("retains marketing structured data when disabled", async () => {
		const head = await Route.options.head?.({ loaderData: { root: { status: "disabled" } } } as never);
		expect(head?.scripts).toHaveLength(1);
	});
});
