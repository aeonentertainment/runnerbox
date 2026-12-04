import { UserId } from "@runnerbox/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const Claims = Schema.fromJsonString(Schema.Struct({ sub: UserId }));
const decodeClaims = Schema.decodeUnknownOption(Claims);

// Who signed in to the relay, read from the access token Clerk just gave this CLI: a JWT whose
// `sub` is the user. Read, not verified, since it's only what a personal link must match.
export const signedInUser = (accessToken: string) =>
  decodeClaims(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8")).pipe(
    Option.map((claims) => claims.sub),
    Option.getOrUndefined,
  );
