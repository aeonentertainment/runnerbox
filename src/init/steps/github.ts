import { readTokenFile } from "../../launcher/token-file.ts";
import { updateAnswers } from "../answers.ts";
import { fileExists } from "../file-exists.ts";
import { checkToken, tokenAdvice } from "../github-access.ts";
import { InitStop } from "../init-stop.ts";
import type { InitContext, InitStep } from "../init-step.ts";
import { madeFiles } from "../made.ts";
import { storeToken } from "../token-file.ts";

const tokenWorks = async ({ paths, system }: InitContext, scope: Awaited<ReturnType<InitContext["answers"]>>["scope"]) =>
  (await fileExists(paths.token)) && (await checkToken(scope, await readTokenFile(paths.token), system.fetch, { write: false })).ok;

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));
// Its own name each time, so it can't be mistaken for, or collide with, any other runner.
const checkRunner = () => `runnerbox-init-check-${Date.now().toString(36)}`;

// `serve`'s App sign-in reaches this org's runners if it can read them, as `up` would ask.
const appWorks = async ({ system }: InitContext, org: string) =>
  system.askServe({ op: "busy", org, runnerIds: [1] }).then(() => null, why);

// And can make one: it registers a runner through serve, as `up` will, then removes it. Null when
// both worked; a runner that couldn't be removed is said, since it stays listed as offline.
async function appMints({ system }: InitContext, org: string) {
  const name = checkRunner();
  const minted = await system.askServe({ op: "mint", org, runnerName: name, label: name, allowPublicRepos: false }).catch((error: unknown) => why(error));
  if (typeof minted === "string") return minted;
  if (!("runnerId" in minted)) return "runnerbox serve answered a registration without one.";
  return system.askServe({ op: "remove", org, runnerId: minted.runnerId }).then(
    () => null,
    (error: unknown) => `The App made a runner but couldn't remove it, so ${name} stays listed as offline in ${org}'s runner settings until you remove it there: ${why(error)}`,
  );
}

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
        const problem = await appMints(context, scope.org);
        if (problem === null) {
          prompter.say(`  The App registered a runner in ${scope.org}, as up will, and removed it again.`);
          return updateAnswers(paths.answers, { registration: "app" });
        }
        prompter.say(`  ${problem}`);
        prompter.say("  So a token instead:");
      }
    }
    for (const line of tokenAdvice(scope)) prompter.say(line);
    for (let tries = 0; tries < 3; tries++) {
      const token = await prompter.secret("Paste the token (it isn't shown): ");
      if (!token) throw new InitStop("No token, so nothing can register runners. Run init again with one.");
      const verdict = await checkToken(scope, token, system.fetch, { write: true });
      if (verdict.ok) {
        const existed = await fileExists(paths.token);
        await storeToken(paths.token, token);
        if (!existed) await madeFiles(paths.made, paths.token);
        prompter.say(`  The token can register runners: GitHub gave it a registration token, which registers nothing by itself and lapses within an hour. Kept in ${paths.token}, readable only by you.`);
        return updateAnswers(paths.answers, { registration: "token" });
      }
      if (!verdict.retry) throw new InitStop(verdict.reason);
      prompter.say(`  ${verdict.reason}`);
    }
    throw new InitStop("No working token after three tries. Check its permission against the list above and run init again.");
  },
};
