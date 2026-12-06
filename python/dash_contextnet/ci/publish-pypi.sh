#!/usr/bin/env bash
# Upload dist/* to PyPI. Uses PyPI trusted publishing from GitLab CI (PYPI_ID_TOKEN, an OIDC id_token with
# audience "pypi"); falls back to an API token in PYPI_API_TOKEN when that is set instead.
set -euo pipefail
cd "$(dirname "$0")/.."
python -m pip install "twine==7.0.0"

if [ -n "${PYPI_API_TOKEN:-}" ]; then
  token="${PYPI_API_TOKEN}"
elif [ -n "${PYPI_ID_TOKEN:-}" ]; then
  token=$(python - <<'PY'
import json, os, urllib.request
request = urllib.request.Request(
    "https://pypi.org/_/oidc/mint-token",
    data=json.dumps({"token": os.environ["PYPI_ID_TOKEN"]}).encode(),
    headers={"Content-Type": "application/json"},
)
with urllib.request.urlopen(request) as response:
    print(json.load(response)["token"])
PY
)
else
  echo "Neither PYPI_ID_TOKEN (trusted publishing) nor PYPI_API_TOKEN is set." >&2
  exit 1
fi
TWINE_USERNAME=__token__ TWINE_PASSWORD="${token}" twine upload --non-interactive dist/*
