import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/react";
export const oauthClient = createAuthClient({ plugins: [oauthProviderClient()] }).oauth2;
