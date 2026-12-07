import { describe, expect, it, vi } from "vitest";
import { Route as forgot } from "./forgot-password";
import { Route as reset } from "./reset-password";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({ options }),
	redirect: (options: object) => options,
}));
vi.mock("@/features/auth/pages/forgot-password", () => ({ ForgotPasswordPage: () => null }));
vi.mock("@/features/auth/pages/reset-password", () => ({ ResetPasswordPage: () => null }));
describe("disabled email authentication", () => {
	it.each([
		["forgot", forgot],
		["reset", reset],
	] as const)("preserves the authenticated return path from %s", (_, route) => {
		const search = {
			callbackURL: "/local-draft/edit/123?operation=12223de3-9247-4abc-b567-6a24de05ebda",
			reauthenticate: true,
			token: "private",
		};
		let redirected: unknown;
		try {
			route.options.beforeLoad?.({ search, context: { flags: { disableEmailAuth: true } } } as never);
		} catch (error) {
			redirected = error;
		}
		expect(redirected).toEqual({
			to: "/auth/login",
			replace: true,
			search: { callbackURL: search.callbackURL, reauthenticate: true },
		});
	});
});
