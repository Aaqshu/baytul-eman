#!/usr/bin/env bash
# ============================================================
# One-time setup: Connects GitHub Actions CI/CD to your Contabo VPS
# 1. Generates a dedicated ED25519 deploy key
# 2. Authorizes it on root@178.212.35.171 (asks password once)
# 3. Uploads CONTABO_HOST, CONTABO_USER, CONTABO_SSH_KEY to GitHub Secrets
# ============================================================
set -euo pipefail

SERVER_IP="${1:-178.212.35.171}"
SERVER_USER="root"
REPO="Aaqshu/baytul-eman"
KEY_PATH="${HOME}/.ssh/baytul_eman_deploy"
GH_BIN="$(command -v gh || echo /Users/aaquib_apple/.homebrew/bin/gh)"

mkdir -p "${HOME}/.ssh"
chmod 700 "${HOME}/.ssh"

if [[ ! -f "$KEY_PATH" ]]; then
  echo "Generating dedicated deploy key: ${KEY_PATH}"
  ssh-keygen -t ed25519 -f "$KEY_PATH" -N "" -C "github-actions-baytul-eman"
else
  echo "Using existing deploy key: ${KEY_PATH}"
fi

echo ""
echo "Authorizing deploy key on ${SERVER_USER}@${SERVER_IP} (enter Contabo root password once):"
ssh-copy-id -i "${KEY_PATH}.pub" -o StrictHostKeyChecking=accept-new "${SERVER_USER}@${SERVER_IP}"

echo ""
echo "Saving GitHub Actions secrets to ${REPO}..."
"$GH_BIN" secret set CONTABO_HOST --repo "$REPO" --body "$SERVER_IP"
"$GH_BIN" secret set CONTABO_USER --repo "$REPO" --body "$SERVER_USER"
"$GH_BIN" secret set CONTABO_SSH_KEY --repo "$REPO" < "$KEY_PATH"

echo ""
echo "============================================================"
echo "  CI/CD CONNECTED!"
echo "  Every push to 'main' on https://github.com/${REPO}"
echo "  will now auto-test and auto-deploy to ${SERVER_IP}!"
echo "  (Your remote .env and SQLite database stay untouched.)"
echo "============================================================"
