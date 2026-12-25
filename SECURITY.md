# Security

runnerbox runs other people's code on your hardware, so please report anything that lets a job reach more than it should, or that exposes a token.

**Report it privately:** [open a draft advisory](https://github.com/aeonentertainment/runnerbox/security/advisories/new). Don't open an issue. Say what you ran, what you expected to be stopped, and the version (`node runnerbox.js --version`).

Fixes go into the next nightly. Only the newest release is supported.

The [threat model](docs/threat-model.md) lists what each control protects and whether it has been tested. A control that doesn't do what it says there is a security bug. A gap it already names isn't, but a better idea for closing one is welcome as an issue.
