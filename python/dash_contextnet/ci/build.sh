#!/usr/bin/env bash
# Build dash-contextnet: the ContextNet library, the component bundle, the generated Python class, wheel and sdist.
# Needs Node >= 20.19 and a Python environment with ci/requirements-build.txt installed.
# Used by CI (.github/workflows/ci.yml and release.yml) and locally: python/dash_contextnet/ci/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."

npm ci --prefix ../..          # the ContextNet library (its build goes into the bundle)
npm ci                          # the component's JavaScript dependencies
npm run build                   # library build, webpack bundle + licence notices, dash-generate-components

# The generated files are committed: fail when they are out of date with the component source.
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git diff --exit-code -- dash_contextnet/ContextNet.py dash_contextnet/_imports_.py \
    dash_contextnet/metadata.json dash_contextnet/THIRD_PARTY_LICENSES.txt \
    || { echo "Generated files changed: run ci/build.sh and commit them." >&2; exit 1; }
fi

rm -rf dist
python -m build
twine check --strict dist/*
ls -l dist
