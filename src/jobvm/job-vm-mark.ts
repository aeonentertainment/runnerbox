// Every job VM carries this in its libvirt metadata, naming its install and the golden copy its disk
// is over, so `up` only ever destroys domains it made, and keeps the copies they still use.
const NAMESPACE = "urn:runnerbox:job-vm:2";

export const jobVmMark = (install: string, golden: string) => `<metadata><runnerbox:job xmlns:runnerbox='${NAMESPACE}' install='${install}' golden='${golden}'/></metadata>`;

// The mark in a domain's `virsh dumpxml`: exactly the element `jobVmMark` writes, as libvirt writes
// it back, alone in the domain's one metadata block, outside any comment. Anything looser isn't a
// mark, so the domain isn't ours.
const MARK = new RegExp(
  `^<metadata>\\s*<runnerbox:job xmlns:runnerbox=(['"])${NAMESPACE.replaceAll(".", "\\.")}\\1 install=(['"])([a-z0-9]{1,20})\\2 golden=(['"])([a-z0-9]{1,20}-golden-\\d+\\.qcow2)\\4\\s*/>\\s*</metadata>$`,
);

export function markOf(xml: string) {
  const blocks = xml.match(/<metadata\b[\s\S]*?<\/metadata>/g) ?? [];
  const [only] = blocks;
  if (blocks.length !== 1 || !only || xml.includes("<!--")) return null;
  const match = MARK.exec(only);
  const install = match?.[3];
  const golden = match?.[5];
  if (!install || !golden || !golden.startsWith(`${install}-golden-`)) return null;
  return { install, golden };
}
