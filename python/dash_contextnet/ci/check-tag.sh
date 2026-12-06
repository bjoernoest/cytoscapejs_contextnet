#!/usr/bin/env bash
# Release tags must match the package version: dash-contextnet-vX.Y.Z for PyPI, vX.Y.Z for npm.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
tag="${1:?usage: check-tag.sh TAG}"
case "${tag}" in
  dash-contextnet-v*)
    want="${tag#dash-contextnet-v}"
    have=$(sed -n 's/^__version__ = "\(.*\)"$/\1/p' "${root}/python/dash_contextnet/dash_contextnet/_version.py")
    npm=$(node -p "require('${root}/python/dash_contextnet/package.json').version")
    [ "${npm}" = "${have}" ] || { echo "python/dash_contextnet/package.json has ${npm}, _version.py ${have}" >&2; exit 1; } ;;
  v*)
    want="${tag#v}"
    have=$(node -p "require('${root}/package.json').version") ;;
  *) echo "Unknown release tag ${tag}" >&2; exit 1 ;;
esac
[ "${want}" = "${have}" ] || { echo "Tag ${tag} does not match version ${have}" >&2; exit 1; }
echo "Tag ${tag} matches version ${have}"
