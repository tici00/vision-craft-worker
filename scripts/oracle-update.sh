#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="/opt/vision-craft-worker"

if [[ "${EUID}" -eq 0 ]]; then
  echo "Execute como usuário ubuntu, sem sudo no comando."
  exit 1
fi

cd "$APP_DIR"
git pull --ff-only
sudo docker build --pull -t vision-craft-worker:oracle .
sudo systemctl restart vision-craft-worker
sudo systemctl --no-pager --full status vision-craft-worker
curl --fail --silent --show-error http://127.0.0.1:10000/health
