import { join } from "node:path";
import { shellQuote } from "../launcher/docker-command.ts";
import type { RunnerScope } from "../github/runner-registration.ts";
import type { ImageSource } from "./image-source.ts";
import type { InitPaths } from "./init-paths.ts";

// What's left after init's files, by hand, as docs/linux-runners.md gives it: the VM, its image,
// the token, and `up` as a service.
// The scope and label are the runner config's, which may have been kept as it was.
export function manualSteps(paths: InitPaths, { scope, label }: { scope: RunnerScope; label: string }, vmAddress: string, self: { node: string; file: string }, base: ImageSource) {
  const q = shellQuote;
  const ssh = `ssh -i ${q(paths.key)} -o UserKnownHostsFile=${q(paths.knownHosts)} ci@${vmAddress}`;
  const tokenFor = "repo" in scope ? `"Administration: Read and write" on ${scope.repo}` : `"Self-hosted runners: Read and write" on ${scope.org}`;
  return [
    `# Create the VM. Read it first: it downloads Ubuntu's image, defines the firewall and boots the VM.\n${q(join(paths.vmDir, "create.sh"))}`,
    `# Build the runner image in the VM.\n${"git" in base ? `${ssh} ${q(`docker build -t runnerbox-base ${q(base.git)}`)}` : `tar -C ${q(base.dir)} -cf - . | ${ssh} 'docker build -t runnerbox-base -'`}`,
    `# A fine-grained token with only ${tokenFor}, owner-only.\ninstall -m 600 /dev/null ${q(paths.token)} && \${EDITOR:-nano} ${q(paths.token)}`,
    `# Start the runners.\n${q(self.node)} ${q(self.file)} up --config ${q(paths.runnerConfig)}`,
    `# Then point a workflow's job at them:\n#   runs-on: ${label}`,
  ];
}
