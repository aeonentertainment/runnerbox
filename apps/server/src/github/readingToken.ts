import * as Effect from "effect/Effect";
import type { GitHubSignIn } from "./GitHubSignIn.ts";
import { readReportToken } from "./reportToken.ts";

export type ReadingToken = { readonly from: "report.env" | "sign-in"; readonly token: string };

// Every token the server may read Actions with, report.env's read-only one first, then its GitHub
// App sign-in's, or why there's none.
export const readingTokens = (reportEnvPath: string, signedIn: GitHubSignIn["Service"]) =>
  Effect.gen(function* () {
    const fromFile = yield* Effect.promise(() => readReportToken(reportEnvPath));
    const signInToken = signedIn.app !== null ? yield* signedIn.token.pipe(Effect.orElseSucceed(() => null)) : null;
    const tokens: ReadonlyArray<ReadingToken> = [...("token" in fromFile ? [{ from: "report.env", token: fromFile.token } as const] : []), ...(signInToken !== null ? [{ from: "sign-in", token: signInToken } as const] : [])];
    return { tokens, refused: "refused" in fromFile && signInToken === null ? `${fromFile.refused}, and the server isn't signed in to GitHub` : null };
  });

// The token the queue reads Actions with: report.env's, or else the sign-in's. Or why there's none.
export const readingToken = (reportEnvPath: string, signedIn: GitHubSignIn["Service"]) =>
  readingTokens(reportEnvPath, signedIn).pipe(Effect.map(({ tokens, refused }) => (tokens[0] !== undefined ? { token: tokens[0].token } : { refused: refused ?? "no token" })));
