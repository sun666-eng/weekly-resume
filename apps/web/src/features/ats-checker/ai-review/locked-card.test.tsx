// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";

type MockLinkProps = {
	to: string;
	search?: { callbackURL?: string };
	children?: ReactNode;
};

vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, search, children }: MockLinkProps) => (
		<a href={to} data-callback-url={search?.callbackURL}>
			{children}
		</a>
	),
}));

const { LockedAiCard } = await import("./locked-card");

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
});

describe("LockedAiCard", () => {
	it("preserves the ATS checker callback URL on the sign-in link", () => {
		render(
			<I18nProvider i18n={i18n}>
				<LockedAiCard />
			</I18nProvider>,
		);

		const signInLink = screen.getByRole("link", { name: "Sign in" });
		expect(signInLink).toHaveAttribute("href", "/auth/login");
		expect(signInLink).toHaveAttribute("data-callback-url", "/ats-checker");
	});
});
