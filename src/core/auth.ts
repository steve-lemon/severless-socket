import type { AuthContext, Authenticator, AuthResult } from "./types.js";

export class StaticTokenAuthenticator implements Authenticator {
  authenticate(context: AuthContext): AuthResult {
    if (!context.token) {
      return {
        accepted: false,
        reasonCode: "auth.missing_token",
        retryable: false
      };
    }

    if (context.token.startsWith("invalid")) {
      return {
        accepted: false,
        reasonCode: "auth.invalid_token",
        retryable: false
      };
    }

    return {
      accepted: true,
      userId: `user:${context.token}`
    };
  }
}
