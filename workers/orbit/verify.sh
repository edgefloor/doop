#!/bin/sh
# Run from a checkout on the target Linux VM before enabling a worker.
set -eu
cd "$(dirname "$0")/../.."
docker info --format '{{range $name, $_ := .Runtimes}}{{println $name}}{{end}}' | grep -qx runsc || {
  echo 'Register runsc on the target Docker engine before verification.' >&2
  exit 1
}
# The test must never replace a running installation's image tags or
# inherit any of its environment, data, credentials or container labels.
tag="tondo-orbit-verify-$(date +%s)-$$"
cleanup() {
  docker image rm "$tag:worker" "$tag:guest" >/dev/null 2>&1 || true
}
trap cleanup EXIT
for target in guest worker; do
  docker build -f workers/orbit/Dockerfile --target "$target" -t "$tag:$target" .
done
docker run --rm --network none --read-only --tmpfs /tmp \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e "ORBIT_IMAGE=$tag:guest" "$tag:worker" node smoke.ts
