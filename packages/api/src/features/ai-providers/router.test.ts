import { describe, expect, it, vi } from "vitest";
import { createRouterClient, os } from "@orpc/server";
import { mapAgentEnvironmentError } from "../agent/routing";
import { updateProviderInput } from "./inputs";
import { aiProvidersRouter } from "./router";

vi.mock("@reactive-resume/auth/config", () => ({ auth: { api: { getSession: () => ({ user: { id: "owner" } }) } } }));
vi.mock("@reactive-resume/db/client", () => ({ db: {} }));
vi.mock("../../middleware/rate-limit", () => ({ aiRequestRateLimit: ({ next }: { next: () => unknown }) => next() }));
vi.mock("./service", () => {
	const unavailable = () => Promise.reject(new Error("AI_CREDENTIAL_ENCRYPTION_UNAVAILABLE"));
	return { aiProvidersService: { create: unavailable, update: unavailable, delete: unavailable, test: unavailable } };
});
describe("credential storage errors", () => {
	const client = createRouterClient(aiProvidersRouter, { context: { locale: "en-US", reqHeaders: new Headers() } });
	it.each([
		["create", () => client.create({ label: "Example", model: "example", provider: "openai", apiKey: "synthetic" })],
		["update", () => client.update({ id: "personal", enabled: true })],
		["delete", () => client.delete({ id: "personal" })],
		["test", () => client.test({ id: "personal" })],
	] as const)("maps %s to a stable precondition response", async (_, run) => {
		await expect(run()).rejects.toMatchObject({ code: "AI_ENCRYPTION_UNAVAILABLE", status: 412 });
	});
	it("uses the same precondition for agent requests", async () => {
		const route = os.use(mapAgentEnvironmentError).handler(() => {
			throw new Error("AI_CREDENTIAL_ENCRYPTION_UNAVAILABLE");
		});
		const client = createRouterClient({ route });
		await expect(client.route()).rejects.toMatchObject({ code: "AI_ENCRYPTION_UNAVAILABLE", status: 412 });
	});
});
describe("AI provider router input", () => {
	it("does not default baseURL on switch-only updates", () => {
		expect(updateProviderInput.parse({ id: "provider-1", enabled: false })).not.toHaveProperty("baseURL");
	});
});
