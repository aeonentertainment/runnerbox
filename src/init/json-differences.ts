const show = (value: unknown) => (value === undefined ? "nothing" : JSON.stringify(value));
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// Where two JSON values differ, one line each, such as `runners.0.label: "linux-box" → "gpu-box"`.
export function differences(was: unknown, now: unknown, path = ""): string[] {
  if (isRecord(was) && isRecord(now)) {
    return [...new Set([...Object.keys(was), ...Object.keys(now)])].flatMap((key) => differences(was[key], now[key], path ? `${path}.${key}` : key));
  }
  if (Array.isArray(was) && Array.isArray(now) && was.length === now.length) {
    return was.flatMap((each, index) => differences(each, now[index], `${path}.${index}`));
  }
  return JSON.stringify(was) === JSON.stringify(now) ? [] : [`${path || "the file"}: ${show(was)} → ${show(now)}`];
}
