import { RelayError } from "@runnerbox/connect/relay";
import { FREE_LINK_CEILING_REACHED, LINK_LIMIT_REACHED, LinkLimitAnswer } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AlreadyLinked, NotLinked } from "./CloudLink.ts";

const decodeLimit = Schema.decodeUnknownOption(LinkLimitAnswer);

// The line `link`, `unlink` and `link-status` print for an outcome a person can act on, or null
// for a real fault, which keeps its stack. A relay's refusal is found as the failure or its cause.
// `plansUrl` is where the relay sells plans that raise the link cap, if it does.
export function refusalSaid(error: unknown, plansUrl: string | undefined): string | null {
  if (error instanceof AlreadyLinked || error instanceof NotLinked) return error.message;
  const refusal = error instanceof RelayError ? error : error instanceof Error && error.cause instanceof RelayError ? error.cause : null;
  if (refusal === null) return null;
  if (refusal.code === LINK_LIMIT_REACHED.error) return capSaid(Option.getOrUndefined(decodeLimit(refusal.body))?.maxLinks, plansUrl);
  if (refusal.code === FREE_LINK_CEILING_REACHED.error) {
    const plan = plansUrl === undefined ? "a paid plan, where the relay offers one," : `a plan from ${plansUrl}`;
    return `The relay holds as many links as its operator allows in all, so unlinking won't help: its operator has to raise the limit, or ${plan} links past it.`;
  }
  return refusal.message;
}

// A cap of 0 is the operator's own for this owner, which no plan raises. A relay older than
// `maxLinks` doesn't name the cap.
function capSaid(maxLinks: number | undefined, plansUrl: string | undefined) {
  if (maxLinks === 0) return "This account or organization may link no machines on this relay.";
  const held = maxLinks === undefined ? "as many linked machines as its cap allows" : `${maxLinks} linked machine${maxLinks === 1 ? "" : "s"}, its cap`;
  const plans = plansUrl === undefined ? "" : `, or raise the cap with a plan from ${plansUrl}`;
  return `This account or organization already has ${held}: run \`runnerbox unlink\` on one of its machines to link this one${plans}.`;
}
