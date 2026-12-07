import { createFileRoute, redirect } from "@tanstack/react-router";
import { ForgotPasswordPage } from "@/features/auth/pages/forgot-password";
import { keepAuthSearch } from "@/features/auth/redirect";

export const Route = createFileRoute("/auth/forgot-password")({
	component: RouteComponent,
	beforeLoad: ({ context, search }) => {
		if (context.flags.disableEmailAuth)
			throw redirect({ to: "/auth/login", search: keepAuthSearch(search), replace: true });
	},
});

function RouteComponent() {
	const { flags } = Route.useRouteContext();
	return <ForgotPasswordPage smtpEnabled={flags.smtpEnabled} />;
}
