import { join } from "node:path";

export type ImageSource = { readonly git: string } | { readonly dir: string };

// Where an image's Dockerfile comes from: a release builds from its own tag on GitHub, so the VM
// gets the Dockerfile that release was tested with; a checkout builds from its own folder.
export function imageSource({ release, version, checkout }: { release: string | null; version: string; checkout: string }, sub: "" | "docker" | "dev"): ImageSource {
  const path = sub ? `image/${sub}` : "image";
  return release ? { git: `https://github.com/${release}.git#v${version}:${path}` } : { dir: join(checkout, path) };
}
