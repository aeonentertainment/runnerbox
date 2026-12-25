import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunnerType } from "../launcher/launcher-config.ts";

// runnerbox's own images, each built FROM runnerbox-base, by their folders under image/.
export const RUNNERBOX_IMAGES = [
  { name: "runnerbox-base", sub: "" },
  { name: "runnerbox-base-docker", sub: "docker" },
  { name: "runnerbox-dev", sub: "dev" },
] as const;
export type RunnerboxImage = (typeof RUNNERBOX_IMAGES)[number];

// The label on an image runnerbox built: its name and the release, `runnerbox-base@0.3.2`. An image
// built FROM one carries its label too, so only a label naming the image itself counts.
export const IMAGE_LABEL = "io.runnerbox.image";
export const labelFor = (name: string, version: string) => `${IMAGE_LABEL}=${name}@${version}`;
export const builtByRunnerbox = (name: string, label: string) => label.startsWith(`${name}@`);

// Which of runnerbox's images a prebuilt reference or a Dockerfile names, by name or at :latest.
export const imagesNamed = (text: string) => RUNNERBOX_IMAGES.filter(({ name }) => new RegExp(`(?<![\\w./:-])${name}(?::latest)?(?![\\w./:-])`).test(text));

// What a kind's image is made from: its prebuilt reference, or its context's Dockerfile.
export const imageText = (kind: Pick<RunnerType, "image">) =>
  typeof kind.image === "string" ? Promise.resolve(kind.image) : readFile(join(kind.image.context, "Dockerfile"), "utf8").catch(() => "");

// The images of runnerbox's that an install's kinds start from, with runnerbox-base, which the
// others build on, always first.
export async function imagesUsed(kinds: ReadonlyArray<Pick<RunnerType, "image">>) {
  const named = new Set((await Promise.all(kinds.map(async (kind) => imagesNamed(await imageText(kind))))).flat().map(({ name }) => name));
  return RUNNERBOX_IMAGES.filter(({ name }) => name === "runnerbox-base" || named.has(name));
}
