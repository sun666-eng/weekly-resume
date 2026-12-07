import type { AuthSession } from "@reactive-resume/auth/types";
import { authClient } from "./auth/client";
import { getSession } from "./auth/session";
import { getLocale, loadLocale } from "./locale";
import { client } from "./orpc/client";
import { getTheme } from "./theme";

let bootstrapped = false;
let stopBootstrapSession: (() => void) | undefined;

export function releaseBootstrapSession() {
	stopBootstrapSession?.();
	stopBootstrapSession = undefined;
}

function loadSession() {
	if (typeof window === "undefined" || bootstrapped) return getSession();
	bootstrapped = true;
	// Use the same observable as useSession(), including its normal refresh/error
	// handling. Keep it mounted until React subscribes, even on a slow locale load.
	return new Promise<AuthSession | null>((resolve) => {
		stopBootstrapSession = authClient.$store.atoms.session.subscribe((state) => {
			if (!state.isPending && !state.isRefetching) resolve(state.error ? null : (state.data as AuthSession | null));
		});
	});
}

let flagsCache: { value: ReturnType<typeof client.flags.get>; at: number } | undefined;
function loadFlags() {
	if (flagsCache && Date.now() - flagsCache.at < 30_000) return flagsCache.value;
	const value = client.flags.get().catch((error: unknown) => {
		if (flagsCache?.value === value) flagsCache = undefined;
		throw error;
	});
	flagsCache = { value, at: Date.now() };
	return value;
}
let catalog: { locale: ReturnType<typeof getLocale>; ready: Promise<void> } | undefined;
export async function loadRootContext(sessionOverride?: { session: AuthSession | null }) {
	const locale = getLocale();
	if (!catalog || catalog.locale !== locale) {
		const ready = loadLocale(locale).catch((error: unknown) => {
			if (catalog?.ready === ready) catalog = undefined;
			throw error;
		});
		catalog = { locale, ready };
	}
	const [theme, session, flags] = await Promise.all([
		getTheme(),
		sessionOverride ? sessionOverride.session : loadSession(),
		loadFlags(),
		catalog.ready,
	]);

	return { theme, locale, session, flags };
}
