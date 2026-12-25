// The GitHub Actions runner a host install unpacks for each job. Update the version and checksums
// together by hand, from the release's notes, and keep the version in step with image/Dockerfile.
// The pin it replaces moves to `earlier`, so `up` can still name the runner of a Mac set up with it.
const VERSION = "2.339.1";

export const RUNNER_RELEASE = {
  version: VERSION,
  darwin: {
    url: `https://github.com/actions/runner/releases/download/v${VERSION}/actions-runner-osx-arm64-${VERSION}.tar.gz`,
    sha256: "7858ee3f0b31047857e4d2a5ab1858ac57dc585152033cc3c806434376826962",
    earlier: { "2.338.2": "25a065af409ffa317ab4d5a3b614dd15fc9c40f2172bc1b35a1b1258e919a388" },
  },
} as const;
