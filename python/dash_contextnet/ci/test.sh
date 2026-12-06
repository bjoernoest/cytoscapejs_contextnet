#!/usr/bin/env bash
# Install the built wheel (dist/*.whl) and run the tests against it, not against the source tree.
# Optional: DASH_VERSION=2.9.3 tests with that Dash instead of the newest one.
set -euo pipefail
cd "$(dirname "$0")/.."

wheel=$(ls dist/dash_contextnet-*.whl)
# Dash 2.x imports pkg_resources, which setuptools 81 removed.
python -m pip install "${wheel}[test]" ${DASH_VERSION:+"dash==${DASH_VERSION}" "setuptools<81"}
# System libraries for Chromium only in CI (root in the job image); locally they are usually present.
python -m playwright install ${CI:+--with-deps} chromium

# Run from a copy so that `import dash_contextnet` finds the installed wheel, not the source tree.
work=$(mktemp -d)
cp -r tests "${work}/"
cd "${work}"
python -c "import dash, dash_contextnet; print('dash', dash.__version__, '| dash-contextnet', dash_contextnet.__version__, dash_contextnet.__file__)"
python -m pytest -p no:cacheprovider -v tests
