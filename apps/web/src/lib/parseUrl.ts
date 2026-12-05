// `URL.parse` and `URL.canParse` reach Safari only in 17 and 18, so the app parses this way.
export function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}
