#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu 24.04 VM (x86-64 or arm64; Google Cloud, Oracle Cloud or any VPS).
# Installs Docker Engine + Compose, Node 22, Caddy; opens 80/443 in the host firewall; adds swap;
# turns on automatic security updates. Safe to run twice. Run as the default user with sudo:
#   bash scripts/server/bootstrap-ubuntu.sh
set -euo pipefail

[ "$(id -u)" -eq 0 ] && { echo "Run as your normal user (it uses sudo)."; exit 1; }
. /etc/os-release
[ "${ID:-}" = ubuntu ] || { echo "This script expects Ubuntu, found ${ID:-unknown}."; exit 1; }
echo "Ubuntu ${VERSION_ID} on $(uname -m)"

sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg git jq \
  unattended-upgrades iptables-persistent debian-keyring debian-archive-keyring apt-transport-https
sudo dpkg-reconfigure -f noninteractive unattended-upgrades

# Oracle's Ubuntu images ship an iptables policy that rejects everything but SSH, even when the
# VCN security list allows it. Open 80 and 443 just above that REJECT rule and keep it across
# reboots. Done before Docker is installed so the saved rules don't include Docker's own chains.
reject_at=$(sudo iptables -L INPUT --line-numbers -n | awk '$2=="REJECT"{print $1; exit}')
if [ -n "$reject_at" ]; then
  for port in 443 80; do
    sudo iptables -C INPUT -p tcp -m state --state NEW --dport "$port" -j ACCEPT 2>/dev/null \
      || sudo iptables -I INPUT "$reject_at" -p tcp -m state --state NEW --dport "$port" -j ACCEPT
  done
  [ -d /etc/iptables ] && ! command -v docker >/dev/null && sudo netfilter-persistent save
  # With Docker present, write only the filter INPUT rules so Docker's chains are not frozen in.
  if command -v docker >/dev/null; then
    for port in 80 443; do
      grep -q -- "--dport $port -j ACCEPT" /etc/iptables/rules.v4 \
        || sudo sed -i "/-A INPUT -j REJECT/i -A INPUT -p tcp -m state --state NEW -m tcp --dport $port -j ACCEPT" /etc/iptables/rules.v4
    done
  fi
else
  echo "No REJECT rule in INPUT: host firewall is not blocking 80/443."
fi

# Docker Engine + Compose plugin from Docker's own repository (has arm64 packages).
if ! command -v docker >/dev/null; then
  sudo install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo usermod -aG docker "$USER"
fi
# Keep container logs from filling the disk.
if [ ! -f /etc/docker/daemon.json ]; then
  echo '{"log-driver":"local","log-opts":{"max-size":"20m","max-file":"5"}}' | sudo tee /etc/docker/daemon.json >/dev/null
  sudo systemctl restart docker
fi

# Node 22 (for the setup scripts in this repo).
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

# Caddy (TLS reverse proxy) from its official repository.
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y caddy
fi

# 4 GB swap: headroom for image builds and Appsmith's startup peak on a 12 GB VM.
if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 4G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo
echo "Done. Log out and back in once so the docker group applies, then continue with"
echo "the B2 steps in docs/runbooks/gcp.md (or oracle-cloud.md)."
