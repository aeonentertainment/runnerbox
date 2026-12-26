import type { SetupFix } from "./setup-check.ts";
import { VM_PACKAGES } from "./vm-packages.ts";

// Every fix `runnerbox setup fix` can run, as fixed scripts compiled into the bundle. The only
// value put into one is the username, which `fixBody` checks first. Each is safe to run again,
// and runs under pipefail, so no pipe may end early: grep reads all of virsh's output, not `-q`.
export const FIXES = {
  "mask-sleep": {
    title: "Mask sleep, suspend and hibernate",
    sudo: true,
    script: () => "systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target",
  },
  "wifi-powersave-off": {
    title: "Turn Wi-Fi power saving off",
    sudo: true,
    // Applies when the connection next comes up; reconnecting now could drop this SSH session.
    script: () => `printf '[connection]\\nwifi.powersave = 2\\n' > /etc/NetworkManager/conf.d/wifi-powersave-off.conf
systemctl reload NetworkManager
echo "Wi-Fi power saving turns off when the connection next comes up."`,
  },
  "wifi-all-users": {
    title: "Save the Wi-Fi connection for all users",
    sudo: true,
    script: () => `nmcli -t -f NAME,TYPE connection show --active | while IFS= read -r line; do
  case "$line" in *:802-11-wireless) nmcli connection modify "\${line%:802-11-wireless}" connection.permissions "" ;; esac
done`,
  },
  "vm-tools": {
    title: "Install KVM and libvirt, and let the VM's firewall see bridged traffic",
    sudo: true,
    script: (user: string) => `export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ${VM_PACKAGES.join(" ")}
echo br_netfilter > /etc/modules-load.d/runnerbox.conf
modprobe br_netfilter
echo net.bridge.bridge-nf-call-iptables=1 > /etc/sysctl.d/90-runnerbox.conf
sysctl -q --system
usermod -aG libvirt,kvm '${user}'
echo "${user} joins the libvirt and kvm groups from its next login."`,
  },
  "storage-pool": {
    title: "Create libvirt's default storage pool and start it at boot",
    sudo: true,
    script: () => `virsh -c qemu:///system pool-info default >/dev/null 2>&1 || virsh -c qemu:///system pool-define-as default dir --target /var/lib/libvirt/images
virsh -c qemu:///system pool-build default 2>/dev/null || true
virsh -c qemu:///system pool-info default | grep '^State: *running' >/dev/null || virsh -c qemu:///system pool-start default
virsh -c qemu:///system pool-autostart default`,
  },
  linger: {
    title: "Start this user's services at boot",
    sudo: true,
    script: (user: string) => `loginctl enable-linger '${user}'`,
  },
  "unattended-upgrades": {
    title: "Install security updates by themselves",
    sudo: true,
    script: () => `export DEBIAN_FRONTEND=noninteractive
apt-get install -y unattended-upgrades
printf 'APT::Periodic::Update-Package-Lists "1";\\nAPT::Periodic::Unattended-Upgrade "1";\\n' > /etc/apt/apt.conf.d/20auto-upgrades`,
  },
  "auto-reboot": {
    title: "Restart at 04:00 when an update needs it",
    sudo: true,
    script: () => `printf 'Unattended-Upgrade::Automatic-Reboot "true";\\nUnattended-Upgrade::Automatic-Reboot-Time "04:00";\\n' > /etc/apt/apt.conf.d/52runnerbox-reboot`,
  },
  // Boost and the CPU's energy preference decide most of a busy machine's heat. Quiet turns boost
  // off and prefers saving power, kept across restarts by systemd-tmpfiles; jobs run a little slower.
  "power-quiet": {
    title: "Run the CPU quietly: boost off, energy preference power",
    sudo: true,
    script: () => `printf '%s\\n' 'w /sys/devices/system/cpu/cpufreq/boost - - - - 0' 'w /sys/devices/system/cpu/cpufreq/policy*/energy_performance_preference - - - - power' > /etc/tmpfiles.d/runnerbox-power.conf
systemd-tmpfiles --create /etc/tmpfiles.d/runnerbox-power.conf`,
  },
  "power-balanced": {
    title: "Run the CPU as the system does by default: boost on, energy preference balance_performance",
    sudo: true,
    script: () => `rm -f /etc/tmpfiles.d/runnerbox-power.conf
[ -w /sys/devices/system/cpu/cpufreq/boost ] && echo 1 > /sys/devices/system/cpu/cpufreq/boost
for preference in /sys/devices/system/cpu/cpufreq/policy*/energy_performance_preference; do [ -w "$preference" ] && echo balance_performance > "$preference"; done
true`,
  },
} satisfies Record<string, { title: string; sudo: boolean; script: (user: string) => string }>;

// Fixes that run as the user, in runnerbox itself rather than as a script, since they download
// and check a release. `steps` is what `--print` shows in place of a script.
export const USER_FIXES = {
  "serve-from-release": {
    title: "Run runnerbox serve from a signed release that updates itself, instead of a checkout",
    sudo: false,
    steps: [
      "Download the newest nightly runnerbox.js, or --release's, from the checkout's origin repository",
      "Check its sha256 against the release's, and its signature against the checkout's release-keys.json",
      "Put it in ~/.local/share/runnerbox/release, and point runnerbox-serve.service and ~/.local/bin/runnerbox at it",
      "Keep the old unit as runnerbox-serve.service.checkout, turn off runnerbox-update.timer, and restart serve",
    ],
  },
} as const;

export type ScriptFixId = keyof typeof FIXES;
export type FixId = ScriptFixId | keyof typeof USER_FIXES;

// What a check names as its fix, so its sudo flag always matches the fix's.
export const fixFor = (id: FixId): SetupFix => ({ id, sudo: isScriptFix(id) ? FIXES[id].sudo : USER_FIXES[id].sudo });

export const isScriptFix = (id: string): id is ScriptFixId => Object.hasOwn(FIXES, id);
export const isFixId = (id: string): id is FixId => isScriptFix(id) || Object.hasOwn(USER_FIXES, id);

// Bash, since pipefail isn't in every sh: a printed script says so for whoever runs it.
// LC_ALL=C keeps the words of virsh and the rest, which fixes match, in English.
export const SCRIPT_HEADER = "#!/bin/bash\nset -euo pipefail\nexport LC_ALL=C\n";

// The only usernames a fix puts into a script; anything else is refused before a script is made.
export const isFixUser = (user: string) => /^[a-z_][a-z0-9_-]{0,31}$/.test(user);
export const unfitUser = (user: string) => `"${user}" isn't a username setup fixes can use, so run the fixes yourself.`;

// A fix's own lines, without the header, for a username fixes may use.
export function fixBody(id: ScriptFixId, user: string) {
  if (!isFixUser(user)) throw new Error(unfitUser(user));
  return `${FIXES[id].script(user)}\n`;
}

// The script a fix runs, stopping at its first failed step.
export const fixScript = (id: ScriptFixId, user: string) => `${SCRIPT_HEADER}${fixBody(id, user)}`;
