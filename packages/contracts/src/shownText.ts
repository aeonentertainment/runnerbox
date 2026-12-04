import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

// Text a relay or sign-in service sends that a terminal or page shows. Nothing in it may move the
// cursor, recolour the terminal or reorder what's shown around it: C0 and C1 control characters,
// DEL, and bidirectional marks and overrides.

const CONTROL = "\\u0000-\\u001f\\u007f-\\u009f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069";
const controls = new RegExp(`[${CONTROL}]`, "g");

// Drops those characters on decode, then bounds what's left.
export const shownText = (maxLength: number) =>
  Schema.String.pipe(
    Schema.decodeTo(
      Schema.String.check(Schema.isMaxLength(maxLength)),
      SchemaTransformation.transform<string, string>({ decode: (text) => text.replace(controls, ""), encode: (text) => text }),
    ),
  );

// A moment as an ISO 8601 UTC timestamp.
export const IsoTime = Schema.String.check(Schema.isMaxLength(40), Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/));

// An http(s) URL to show or open, refused rather than cleaned, since a changed URL goes elsewhere.
export const ShownUrl = Schema.String.check(Schema.isMaxLength(2048), Schema.isPattern(new RegExp(`^https?://[^\\s${CONTROL}]+$`)));
