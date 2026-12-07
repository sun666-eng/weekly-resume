import { createFileRoute, redirect } from "@tanstack/react-router";
import z from "zod";
import { ResetPasswordPage } from "@/features/auth/pages/reset-password";
import { keepAuthSearch } from "@/features/auth/redirect";

const searchSchema = z.object({
	token: z.string().optional().catch(undefined),
	error: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/auth/reset-password")({
	component: RouteComponent,
	validateSearch: searchSchema,
	beforeLoad: ({ context, search }) => {
		if (context.flags.disableEmailAuth)
			throw redirect({ to: "/auth/login", search: keepAuthSearch(search), replace: true });
	},
});

function RouteComponent() {
	const { token, error } = Route.useSearch();

	return <ResetPasswordPage token={token} error={error} />;
}
