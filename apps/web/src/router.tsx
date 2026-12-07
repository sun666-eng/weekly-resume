import { createRouter } from "@tanstack/react-router";
import { ErrorScreen } from "./components/layout/error-screen";
import { LoadingScreen } from "./components/layout/loading-screen";
import { NotFoundScreen } from "./components/layout/not-found-screen";
import { authClient } from "./libs/auth/client";
import { orpc } from "./libs/orpc/client";
import { getQueryClient } from "./libs/query/client";
import { loadRootContext } from "./libs/root-context";
import { routeTree } from "./routeTree.gen";

export const getRouter = async () => {
	const queryClient = getQueryClient();

	// WebKit can lose an in-flight bootstrap request on reload. Retry its read once.
	const { theme, locale, session, flags } = await loadRootContext().catch((error: unknown) => {
		if (error instanceof TypeError && error.message === "Load failed") return loadRootContext();
		throw error;
	});
	let verifiedAt = Date.now();
	let verified = session;
	let first = true;
	let previousPath = "";
	let pending: ReturnType<typeof loadRootContext> | undefined;
	const resolveRootContext = (pathname: string) => {
		const fromAuth = previousPath.startsWith("/auth/");
		previousPath = pathname;
		if (first) {
			first = false;
			return Promise.resolve({ theme, locale, session, flags });
		}
		const live = authClient.$store.atoms.session.get();
		const current = live.data as typeof session;
		// Only share a recent, settled lookup while the identity and session still agree.
		// Auth callbacks, expiry and changes in the Better Auth observable force a fresh read.
		if (
			!fromAuth &&
			!pathname.startsWith("/auth/") &&
			!live.isPending &&
			!live.isRefetching &&
			!live.error &&
			Date.now() - verifiedAt < 15_000 &&
			(current?.session.id ?? null) === (verified?.session.id ?? null) &&
			(!current || new Date(current.session.expiresAt).getTime() > Date.now())
		) {
			return loadRootContext({ session: current });
		}
		pending ??= loadRootContext()
			.then((context) => {
				verified = context.session;
				verifiedAt = Date.now();
				return context;
			})
			.finally(() => {
				pending = undefined;
			});
		return pending;
	};

	const router = createRouter({
		routeTree,
		scrollRestoration: true,
		// WebKit can crash when startViewTransition snapshots a scrollable page on mount.
		defaultViewTransition: false,
		defaultStructuralSharing: true,
		defaultErrorComponent: ErrorScreen,
		defaultPendingComponent: LoadingScreen,
		defaultNotFoundComponent: NotFoundScreen,
		context: { orpc, queryClient, theme, locale, session, flags, resolveRootContext },
	});

	return router;
};
