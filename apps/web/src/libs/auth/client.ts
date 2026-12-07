import type { auth } from "@reactive-resume/auth/config";
import { passkeyClient } from "@better-auth/passkey/client";
import { emailOTPClient, inferAdditionalFields, twoFactorClient, usernameClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { authSearchSchema } from "@/features/auth/redirect";
import { getRetryAfterSeconds } from "../error-message";

export type AuthFetchErrorContext = { response?: Response };

export function getRetryAfterSecondsFromAuthContext(context: AuthFetchErrorContext): number | undefined {
	return getRetryAfterSeconds(context.response?.headers);
}

export const authClient = createAuthClient({
	plugins: [
		emailOTPClient(),
		passkeyClient(),
		usernameClient(),
		twoFactorClient({
			onTwoFactorRedirect() {
				// Redirect to 2FA verification page
				if (typeof window !== "undefined") {
					const { callbackURL, reauthenticate } = authSearchSchema.parse({
						reauthenticate: new URLSearchParams(window.location.search).get("reauthenticate") === "true",
						callbackURL: new URLSearchParams(window.location.search).get("callbackURL"),
					});
					const search =
						callbackURL || reauthenticate
							? `?${new URLSearchParams({ ...(callbackURL ? { callbackURL } : {}), ...(reauthenticate ? { reauthenticate: "true" } : {}) })}`
							: "";
					window.location.href = `/auth/verify-2fa${search}`;
				}
			},
		}),
		inferAdditionalFields<typeof auth>(),
	],
});
