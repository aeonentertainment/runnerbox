// Whether main may hand `url` to the system browser for Connect: an https page with no username or
// password in it. What reaches it is Clerk's sign-in page, Slack's install screen and the relay's
// plans page, each read by main from the relay, never named by the renderer.
export function isHttpsPage(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
}
