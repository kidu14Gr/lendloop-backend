#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu 24.04 server for LendLoop.
# Run as root:   curl -fsSL <raw url of this file> | bash      (or copy it and: sudo bash setup-server.sh)
#
# Does: updates, Docker, firewall (22/80/443), 2 GB swap, automatic security updates,
# a "deploy" user (SSH key copied from root) that may run docker, /opt/lendloop, nightly backups.
set -euo pipefail

DEPLOY_USER=${DEPLOY_USER:-deploy}
APP_DIR=/opt/lendloop

[[ $EUID -eq 0 ]] || { echo "Run as root (sudo bash $0)"; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "==> System updates"
apt-get update -y
apt-get upgrade -y
apt-get install -y ca-certificates curl ufw unattended-upgrades fail2ban

echo "==> Docker"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

echo "==> Firewall"
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

echo "==> Swap (2 GB)"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> Automatic security updates"
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "==> Deploy user '$DEPLOY_USER'"
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  adduser --disabled-password --gecos '' "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh"
if [[ -f /root/.ssh/authorized_keys ]]; then
  cat /root/.ssh/authorized_keys >> "/home/$DEPLOY_USER/.ssh/authorized_keys"
  sort -u -o "/home/$DEPLOY_USER/.ssh/authorized_keys" "/home/$DEPLOY_USER/.ssh/authorized_keys"
  chown "$DEPLOY_USER:$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh/authorized_keys"
  chmod 600 "/home/$DEPLOY_USER/.ssh/authorized_keys"
fi

echo "==> App folder $APP_DIR"
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR" "$APP_DIR/backups"

echo "==> Nightly database backup (03:15)"
cat > /etc/cron.d/lendloop-backup <<CRON
15 3 * * * $DEPLOY_USER [ -x $APP_DIR/scripts/backup.sh ] && $APP_DIR/scripts/backup.sh >> $APP_DIR/backups/backup.log 2>&1
CRON

echo
echo "Done. Next: put your .env in $APP_DIR (see deploy/README.md), then push to main."
echo "Log in as the deploy user with:  ssh $DEPLOY_USER@$(curl -fsS https://api.ipify.org || hostname -I | cut -d' ' -f1)"
