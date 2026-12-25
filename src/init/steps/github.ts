import { readTokenFile } from "../../launcher/token-file.ts";
import { updateAnswers } from "../answers.ts";
import { fileExists } from "../file-exists.ts";
import { checkToken, tokenAdvice } from "../github-access.ts";
import { InitStop } from "../init-stop.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { storeToken } from "../token-file.ts";

const tokenWorks = async ({ paths, system }: InitContext, scope: Awaited<ReturnType<InitContext["answers"]>>["scope"]) =>
  (await fileExists(paths.token)) && (await checkToken(scope, await readTokenFile(paths.token), system.fetch)).ok;

// `serve`'s App sign-in reaches this org's runners if it can read them, as `up` would ask.
const appWorks = async ({ system }: InitContext, org: string) =>
  system.askServe({ op: "busy", org, runnerIds: [1] }).then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

// How runners register, checked with a real read before anything is built: the App through
// `serve` for an org whose sign-in works, else a token with the least it needs, taken unseen and
// stored owner-only. A public repository, by the token's own answer, stops init here.
export const github: InitStep = {
  id: "github",
  title: "Connect to GitHub",
  done: async (context) => {
    const { scope, registration } = await context.answers();
    if (registration === "app") return "org" in scope && (await appWorks(context, scope.org)) === null;
    return registration === "token" && (await tokenWorks(context, scope));
  },
  run: async (context) => {
    const { prompter, paths, system } = context;
    const { scope } = await context.answers();
    if ("org" in scope && (await appWorks(context, scope.org)) === null) {
      if (await prompter.confirm(`runnerbox serve here is signed in to GitHub and reaches ${scope.org}'s runners. Register through its App, with no token to keep?`, true)) {
        return updateAnswers(paths.answers, { registration: "app" });
      }
    }
    for (const line of tokenAdvice(scope)) prompter.say(line);
    for (let tries = 0; tries < 3; tries++) {
      const token = await prompter.secret("Paste the token (it isn't shown): ");
      if (!token) throw new InitStop("No token, so nothing can register runners. Run init again with one.");
      const verdict = await checkToken(scope, token, system.fetch);
      if (verdict.ok) {
        await storeToken(paths.token, token);
        prompter.say(`  The token works. Kept in ${paths.token}, readable only by you.`);
        return updateAnswers(paths.answers, { registration: "token" });
      }
      if (!verdict.retry) throw new InitStop(verdict.reason);
      prompter.say(`  ${verdict.reason}`);
    }
    throw new InitStop("No working token after three tries. Check its permission against the list above and run init again.");
  },
};
