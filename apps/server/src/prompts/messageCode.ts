import { randomBytes } from "node:crypto";

const randomCode = () => randomBytes(8).toString("hex");

// The code a message's tags carry: 64 random bits as lowercase hex, drawn again while `text`
// holds it, so the code occurs in the message only where the server writes it.
export const messageCode = (text: string, draw: () => string = randomCode) => {
  let code = draw();
  while (text.includes(code)) code = draw();
  return code;
};

// Writes text the server didn't write between a pair of the message's tags, as it is.
export type Fence = (name: string, attributes: string, text: string) => string;

// A message whose tags all end in its code, `<name-CODE>` … `</name-CODE>`, so no text placed in
// it can close a fence or open one. `build` writes the message given its code and the fence that
// uses it; the code is drawn against the message as it reads with no code, which holds every text
// placed in it, so `build` must place the same text whatever the code.
export const codedMessage = (build: (code: string, fence: Fence) => string, draw: () => string = randomCode) => {
  const withCode = (code: string) => build(code, (name, attributes, text) => `<${name}-${code}${attributes}>\n${text}\n</${name}-${code}>`);
  return withCode(messageCode(withCode(""), draw));
};
