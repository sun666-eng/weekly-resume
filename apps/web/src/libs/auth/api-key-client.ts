import { apiKeyClient } from "@better-auth/api-key/client";
import { createAuthClient } from "better-auth/react";
export const apiKeys = createAuthClient({ plugins: [apiKeyClient()] }).apiKey;
