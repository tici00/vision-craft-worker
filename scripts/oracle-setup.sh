#!/usr/bin/env bash
set -Eeuo pipefail

# Bootstrap the Vision Craft worker on an Oracle Cloud Ampere A1 Ubuntu VM.
# Run as the ubuntu user with sudo access. This script does not create OCI resources,
# change billing settings, open public firewall ports, or configure a public endpoint.

REPO_URL="${VISION_CRAFT_WORKER_REPO:-https://github.com/tici00/vision-craft-worker.git}"
BRANCH="${VISION_CRAFT_WORKER_BRANCH:-main}"
APP_DIR="/opt/vision-craft-worker"
DATA_DIR="/var/lib/vision-craft-worker"
TEMP_DIR="/var/tmp/vision-craft-worker"
ENV_FILE="/etc/vision-craft-worker.env"
SERVICE_FILE="/etc/systemd/system/vision-craft-worker.service"

if [[ "${EUID}" -eq 0 ]]; then
  echo "Execute como usuário ubuntu, sem sudo no comando. O script usa sudo internamente."
  exit 1
fi

if ! command -v sudo >/dev/null 2>&1; then
  echo "sudo não encontrado. Use uma imagem Ubuntu oficial da Oracle."
  exit 1
fi

echo "==> Instalando dependências do sistema"
sudo apt-get update
sudo apt-get install -y ca-certificates curl git docker.io

sudo systemctl enable --now docker
sudo usermod -aG docker "$USER" || true

echo "==> Preparando diretórios persistentes"
sudo install -d -m 0750 -o "$USER" -g "$USER" "$APP_DIR"
sudo install -d -m 0750 "$DATA_DIR" "$TEMP_DIR"

if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout "$BRANCH"
  git -C "$APP_DIR" pull --ff-only origin "$BRANCH"
else
  sudo rm -rf "$APP_DIR"
  sudo install -d -m 0750 -o "$USER" -g "$USER" "$APP_DIR"
  git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$APP_DIR"
fi

echo "==> Compilando imagem Docker nativa ARM64"
sudo docker build --pull -t vision-craft-worker:oracle "$APP_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  echo
  echo "Crie um token forte para autenticar o worker."
  read -r -s -p "VIDEO_WORKER_TOKEN: " WORKER_TOKEN
  echo
  if [[ "${#WORKER_TOKEN}" -lt 32 ]]; then
    echo "O token precisa ter pelo menos 32 caracteres. Execute novamente."
    exit 1
  fi
  TEMP_ENV_FILE="${ENV_FILE}.tmp"
  sudo install -m 600 -o root -g root /dev/null "$TEMP_ENV_FILE"
  printf 'VIDEO_WORKER_TOKEN=%s\n' "$WORKER_TOKEN" | sudo tee "$TEMP_ENV_FILE" >/dev/null
  unset WORKER_TOKEN
  sudo chown root:root "$TEMP_ENV_FILE"
  sudo chmod 600 "$TEMP_ENV_FILE"
  sudo mv -f "$TEMP_ENV_FILE" "$ENV_FILE"
else
  echo "==> Mantendo o arquivo de ambiente existente (segredos não serão sobrescritos)"
fi

sudo tee "$SERVICE_FILE" >/dev/null <<'UNIT'
[Unit]
Description=Vision Craft video processing worker
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/vision-craft-worker.env
ExecStartPre=-/usr/bin/docker rm -f vision-craft-worker
ExecStart=/usr/bin/docker run --rm --name vision-craft-worker --init --publish 127.0.0.1:10000:10000 --env NODE_ENV=production --env PORT=10000 --env TEMP_DIR=/tmp/vision-craft --env WORKER_DATA_DIR=/var/data --env VIDEO_WORKER_TOKEN --volume /var/lib/vision-craft-worker:/var/data --volume /var/tmp/vision-craft-worker:/tmp/vision-craft --stop-timeout 30 vision-craft-worker:oracle
ExecStop=/usr/bin/docker stop --time 30 vision-craft-worker
Restart=always
RestartSec=5
TimeoutStartSec=0
TimeoutStopSec=45

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now vision-craft-worker
sudo systemctl --no-pager --full status vision-craft-worker || true

echo
echo "Worker instalado e iniciado."
echo "Health local: curl http://127.0.0.1:10000/health"
echo "A porta 10000 está vinculada somente a localhost; não a exponha publicamente."
echo "Próxima etapa: configurar HTTPS (Caddy/Let's Encrypt) quando houver um domínio."
echo "Para atualizar: VISION_CRAFT_WORKER_BRANCH=<branch> bash scripts/oracle-setup.sh"
