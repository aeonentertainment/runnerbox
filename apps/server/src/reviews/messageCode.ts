import { randomBytes } from "node:crypto";

// The code a review message's tags carry: 64 random bits as lowercase hex, drawn again while
// `text` holds it, so the code occurs in the message only where the server writes it.
export const messageCode = (text: string, draw: () => string = () => randomBytes(8).toString("hex")) => {
  let code = draw();
  while (text.includes(code)) code = draw();
  return code;
};
