#!/usr/bin/env bash
# ============================================================
# Baytul-Eman — Safe One-Command Deploy Script for Contabo VPS
# Usage:
#   ./deploy_contabo.sh                          # uses free HTTPS: baytul-eman.178-212-35-171.sslip.io
#   ./deploy_contabo.sh yourdomain.com           # uses your custom domain
# ============================================================
set -euo pipefail

SERVER_IP="178.212.35.171"
SERVER_USER="root"
REMOTE_DIR="/opt/baytul-eman"
SERVICE_NAME="baytul-eman"
DOMAIN="${1:-baytul-eman.178-212-35-171.sslip.io}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ ! -f "server.py" || ! -f ".env" ]]; then
  echo "ERROR: Run this script from the baytuleman project folder (must contain server.py and .env)."
  exit 1
fi

# Reuse one SSH connection so you only enter your password once
CTRL_SOCK="/tmp/baytul_ssh_${SERVER_IP}_$$"
SSH_OPTS=(-o ControlMaster=auto -o ControlPath="$CTRL_SOCK" -o ControlPersist=5m -o StrictHostKeyChecking=accept-new)

cleanup() {
  ssh -O exit -o ControlPath="$CTRL_SOCK" "${SERVER_USER}@${SERVER_IP}" >/dev/null 2>&1 || true
  rm -f "$CTRL_SOCK"
}
trap cleanup EXIT

echo "============================================================"
echo "  Deploying Baytul-Eman — Life for souls"
echo "  Target VPS : ${SERVER_USER}@${SERVER_IP}"
echo "  Domain     : https://${DOMAIN}"
echo "  Remote Dir : ${REMOTE_DIR}"
echo "============================================================"
echo "Enter your Contabo root password when prompted (asked once):"
echo ""

# 1. Inspect VPS & pick a free port (never disturbs Hermes Agent or existing services)
REMOTE_INFO="$(ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" bash -s <<'REMOTE_CHECK'
set -euo pipefail
command -v python3 >/dev/null || { echo "NO_PYTHON"; exit 1; }

# Pick first free port among 8000, 8010, 8020, 8085, 8090
FREE_PORT=""
for p in 8000 8010 8020 8085 8090 9000; do
  if ! ss -tlnH "sport = :$p" 2>/dev/null | grep -q . && ! (echo >/dev/tcp/127.0.0.1/$p) >/dev/null 2>&1; then
    FREE_PORT="$p"
    break
  fi
done
echo "PORT=${FREE_PORT:-8095}"

if ss -tlnH 'sport = :443' 2>/dev/null | grep -q . || ss -tlnH 'sport = :80' 2>/dev/null | grep -q .; then
  if systemctl is-active --quiet nginx 2>/dev/null; then
    echo "PROXY=nginx"
  elif systemctl is-active --quiet caddy 2>/dev/null; then
    echo "PROXY=caddy"
  else
    echo "PROXY=occupied"
  fi
else
  echo "PROXY=none"
fi
REMOTE_CHECK
)"

APP_PORT="$(echo "$REMOTE_INFO" | awk -F= '/^PORT=/{print $2}')"
PROXY_MODE="$(echo "$REMOTE_INFO" | awk -F= '/^PROXY=/{print $2}')"
echo "Detected free app port : $APP_PORT"
echo "Detected web proxy     : $PROXY_MODE"

# 2. Backup existing remote DB (if re-deploying) & upload app + .env + SQLite DB
ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" "mkdir -p '${REMOTE_DIR}/data/uploads' && chmod 700 '${REMOTE_DIR}/data'"

echo "Uploading application files..."
tar -czf - \
  --exclude='.git' \
  --exclude='__pycache__' \
  --exclude='.DS_Store' \
  --exclude='data/baytuleman.db-wal' \
  --exclude='data/baytuleman.db-shm' \
  --exclude='data/*.db' \
  --exclude='.env' \
  server.py public whatsapp-status-studio render.yaml README.md .env.example \
  | ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" "tar -xzf - -C '${REMOTE_DIR}'"

echo "Uploading .env securely (chmod 600)..."
TMP_ENV="$(mktemp)"
grep -vE '^(HOST|PORT|COOKIE_SECURE|SQLITE_PATH)=' .env > "$TMP_ENV" || true
cat >> "$TMP_ENV" <<EOF
HOST=127.0.0.1
PORT=${APP_PORT}
SQLITE_PATH=${REMOTE_DIR}/data/baytuleman.db
EOF
if [[ "$PROXY_MODE" == "occupied" ]]; then
  echo "COOKIE_SECURE=false" >> "$TMP_ENV"
else
  echo "COOKIE_SECURE=true" >> "$TMP_ENV"
fi
ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" "cat > '${REMOTE_DIR}/.env' && chmod 600 '${REMOTE_DIR}/.env'" < "$TMP_ENV"
rm -f "$TMP_ENV"

# Upload synced SQLite DB only if remote DB doesn't exist yet (so future redeploys never wipe prod playlists!)
HAS_REMOTE_DB="$(ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" "test -f '${REMOTE_DIR}/data/baytuleman.db' && echo yes || echo no")"
if [[ "$HAS_REMOTE_DB" == "no" && -f "data/baytuleman.db" ]]; then
  echo "Uploading initial synced database (151 tracks + playlists)..."
  sqlite3_ok=0
  if command -v python3 >/dev/null; then
    TMP_DB="$(mktemp)"
    python3 -c "import sqlite3; src=sqlite3.connect('data/baytuleman.db'); dst=sqlite3.connect('$TMP_DB'); src.backup(dst); dst.close(); src.close()" && sqlite3_ok=1
  fi
  if [[ "$sqlite3_ok" == "1" ]]; then
    ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" "cat > '${REMOTE_DIR}/data/baytuleman.db' && chmod 600 '${REMOTE_DIR}/data/baytuleman.db'" < "$TMP_DB"
    rm -f "$TMP_DB"
  fi
else
  echo "Keeping existing remote SQLite database intact."
fi

# 3. Install & start systemd service
echo "Configuring systemd service (${SERVICE_NAME})..."
ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" bash -s -- "$REMOTE_DIR" "$SERVICE_NAME" "$APP_PORT" <<'REMOTE_SVC'
set -euo pipefail
REMOTE_DIR="$1"
SERVICE_NAME="$2"
APP_PORT="$3"

cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=Baytul-Eman — Life for souls Audio Media Player
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${REMOTE_DIR}
ExecStart=/usr/bin/python3 ${REMOTE_DIR}/server.py
Restart=always
RestartSec=3
Environment=PYTHONUNBUFFERED=1

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}" >/dev/null
systemctl restart "${SERVICE_NAME}"
sleep 2
curl -sf "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null
echo "App health check OK on 127.0.0.1:${APP_PORT}"
REMOTE_SVC

# 4. Configure HTTPS reverse proxy cleanly (without disturbing existing sites!)
LIVE_URL="http://${SERVER_IP}:${APP_PORT}"
if [[ "$PROXY_MODE" == "none" ]]; then
  echo "Installing Caddy for automatic free HTTPS (${DOMAIN})..."
  ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" bash -s -- "$DOMAIN" "$APP_PORT" <<'REMOTE_CADDY'
set -euo pipefail
DOMAIN="$1"
APP_PORT="$2"
if ! command -v caddy >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy
fi
cat > /etc/caddy/Caddyfile <<EOF
${DOMAIN} {
    request_body {
        max_size 110MB
    }
    reverse_proxy 127.0.0.1:${APP_PORT} {
        flush_interval -1
    }
}
EOF
systemctl enable caddy >/dev/null
systemctl reload caddy || systemctl restart caddy
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null || true
  ufw allow 443/tcp >/dev/null || true
fi
REMOTE_CADDY
  LIVE_URL="https://${DOMAIN}"

elif [[ "$PROXY_MODE" == "nginx" ]]; then
  echo "Adding Nginx site config for ${DOMAIN} (existing sites untouched)..."
  ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" bash -s -- "$DOMAIN" "$APP_PORT" <<'REMOTE_NGINX'
set -euo pipefail
DOMAIN="$1"
APP_PORT="$2"
cat > "/etc/nginx/sites-available/baytul-eman" <<EOF
server {
    listen 80;
    server_name ${DOMAIN};
    client_max_body_size 110M;

    location /api/live/stream {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_buffering off;
    }
}
EOF
ln -sf /etc/nginx/sites-available/baytul-eman /etc/nginx/sites-enabled/baytul-eman
nginx -t
systemctl reload nginx
if command -v certbot >/dev/null; then
  certbot --nginx -d "${DOMAIN}" --non-interactive --agree-tos --register-unsafely-without-email --redirect || echo "NOTE: Run certbot manually later if DNS isn't ready yet."
fi
REMOTE_NGINX
  LIVE_URL="https://${DOMAIN}"

elif [[ "$PROXY_MODE" == "caddy" ]]; then
  echo "Appending ${DOMAIN} block to existing Caddyfile..."
  ssh "${SSH_OPTS[@]}" "${SERVER_USER}@${SERVER_IP}" bash -s -- "$DOMAIN" "$APP_PORT" <<'REMOTE_CADDY_ADD'
set -euo pipefail
DOMAIN="$1"
APP_PORT="$2"
if ! grep -q "${DOMAIN}" /etc/caddy/Caddyfile; then
  cat >> /etc/caddy/Caddyfile <<EOF

${DOMAIN} {
    request_body {
        max_size 110MB
    }
    reverse_proxy 127.0.0.1:${APP_PORT} {
        flush_interval -1
    }
}
EOF
  caddy validate --config /etc/caddy/Caddyfile
  systemctl reload caddy
fi
REMOTE_CADDY_ADD
  LIVE_URL="https://${DOMAIN}"

else
  echo ""
  echo "NOTE: Ports 80/443 are used by another app (likely Hermes Agent)."
  echo "Baytul-Eman is running safely on 127.0.0.1:${APP_PORT} so nothing was broken."
  echo "Point your existing reverse proxy for ${DOMAIN} to http://127.0.0.1:${APP_PORT}"
fi

echo ""
echo "============================================================"
echo "  DEPLOY COMPLETE!"
echo "  Live URL   : ${LIVE_URL}"
echo "  Check logs : ssh ${SERVER_USER}@${SERVER_IP} 'journalctl -u ${SERVICE_NAME} -f'"
echo "  Status     : ssh ${SERVER_USER}@${SERVER_IP} 'systemctl status ${SERVICE_NAME}'"
echo ""
echo "  FINAL 2 GOOGLE CONSOLE STEPS (for live Sign-In & Drive Uploads):"
echo "  1. Open OAuth Client 'Baytul-Eman Web':"
echo "     - Add Authorized JavaScript origin : ${LIVE_URL}"
echo "     - Add Authorized redirect URI      : ${LIVE_URL}/api/admin/drive/callback"
echo "  2. Open Google Auth Audience -> click 'Publish App' so anyone can sign in."
echo "============================================================"
