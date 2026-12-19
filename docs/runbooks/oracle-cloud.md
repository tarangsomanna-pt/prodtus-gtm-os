# Deploying on Oracle Cloud (Always Free, Ampere A1)

The whole stack (Twenty, n8n, Appsmith, OpenGTM) runs on one Oracle Cloud Always Free Arm VM.
This page is the Oracle-specific version of [deploy.md](deploy.md): part A is what you click in the
Oracle console, part B is what runs on the VM.

## Will it fit?
- **Free allowance (checked 2026-12-19).** Oracle's Always Free Ampere A1 allowance is now
  **2 OCPUs and 12 GB of memory** in total (1,500 OCPU hours and 9,000 GB hours a month), plus
  **200 GB** of block storage shared by boot and data volumes. Older guides say 4 OCPUs and 24 GB;
  Oracle halved it in 2026 ([Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm)).
- **Memory.** Measured locally, the stack uses about 4 GB at rest: Appsmith 1.5 GB, Twenty
  server and worker 1.7 GB, n8n 0.45 GB, databases and OpenGTM under 0.3 GB. OpenGTM's browser
  service adds up to about 1.5 GB while it scrapes. 12 GB is enough. The bootstrap script also adds
  4 GB of swap for image builds.
- **arm64.** Every image is available for arm64 or builds on it:
  - Twenty, n8n, Appsmith CE, Postgres, Redis and nginx all publish official arm64 images.
  - Our n8n image was built and run for arm64.
  - OpenGTM builds from source on the VM. Its migrate, API (with the web UI), worker and scheduler
    images were built for arm64 under emulation on 2026-12-19. For the browser service, every
    Python dependency ships linux-arm64 wheels, and its uv and Python base images are multi-arch.
    Playwright supports Chromium on Linux arm64. That build couldn't finish in the test sandbox,
    whose network blocks GitHub's container-blob host, so it is the one piece first built for real
    on the VM.
  - Only Reacher, an optional email checker off by default, is amd64-only. Leave its profile off.
- **Idle reclaim.** Oracle may reclaim an Always Free VM that is idle for 7 days. For A1 that means
  CPU (95th percentile), network and memory are all under 20%. At about 4 GB of 12 GB, memory stays
  above that line, so the VM won't count as idle.

## Part A: what you click (about 15 minutes)

### A1. Zero-cost rules (the owner's hard rule: no charges)
- **Never click "Upgrade to Pay As You Go".** A free-tier account can't be billed. When the trial
  ends, anything that isn't Always Free is stopped, not charged.
- **Use only resources marked "Always Free-eligible":** one VM.Standard.A1.Flex with 2 OCPUs and
  12 GB in total, and no more than 200 GB of boot plus block volumes. No load balancer, no reserved
  public IP, no extra volumes, no Object Storage beyond the free tier.
- **The trial credit is a trap.** For the first 30 days, a larger shape (for example 4 OCPUs and
  24 GB) would run on the trial credit. When the trial ends it would be stopped, so build at
  2 OCPUs and 12 GB from day one.
- **Budget alert.** Go to **Menu → Billing & Cost Management → Budgets → Create Budget**. Choose
  **Compartment**, your root compartment. Set **Monthly**, amount **1** (your currency), and an
  alert rule at **Actual spend, 1%**, sent to your email. Any charge at all then emails you.
- **Home region.** Your home region is fixed at sign-up. Always Free A1 VMs can only be created
  there. Mumbai, Hyderabad, Dubai or Abu Dhabi are all fine for UAE and India.

### A2. Create the VM
1. Go to **Menu → Compute → Instances → Create instance**.
2. **Name:** `prodtus-gtm`.
3. **Placement:** keep the default availability domain. If you get "Out of capacity", change the
   availability domain and try again, or retry a few hours later. A1 capacity comes and goes.
4. **Image and shape → Edit.**
   - **Change image:** choose **Canonical Ubuntu**, then **24.04**. Pick the normal image, not
     "Minimal". The image must say aarch64. It will once the shape below is Ampere.
   - **Change shape:** choose **Ampere**, then **VM.Standard.A1.Flex**. Set **2 OCPUs** and
     **12 GB memory**. It should be labelled "Always Free-eligible".
5. **Networking.** Choose **Create new virtual cloud network** and **Create new public subnet**.
   Tick **Assign a public IPv4 address**.
6. **Add SSH keys.** Choose **Generate a key pair for me**, then click **Save private key** and
   **Save public key**. Keep the private key file safe. It is the only way into the VM.
7. **Boot volume.** Tick **Specify a custom boot volume size** and enter **100 GB**. That is still
   free, since the limit is 200 GB in total.
8. Click **Create**. Wait for the state to read **Running**, then copy the **Public IP address**.

### A3. Open the web ports
1. On the instance page, click the **subnet** link, then **Security** (or **Security Lists**), then
   **Default Security List for …**.
2. Click **Add Ingress Rules** and add two rules:

   | Source CIDR | IP protocol | Destination port |
   |---|---|---|
   | `0.0.0.0/0` | TCP | `80` |
   | `0.0.0.0/0` | TCP | `443` |

3. Leave the existing port 22 (SSH) rule. Optionally narrow its source to your own IP.
4. Don't open 3000, 3020, 5678 or 8080. Those apps are reached only through Caddy on 443, or over
   SSH.

### A4. DNS (at the prodtus.com DNS provider)
Add four **A records**, each pointing to the VM's public IP:

| Name | Purpose |
|---|---|
| `gtm` | Workbench (Appsmith) |
| `crm` | Twenty |
| `opengtm` | OpenGTM |
| `hooks` | Public webhooks only: Sheets relay, Brevo events |

### A5. Check you can log in
On a Mac or Linux machine:
```bash
chmod 600 ~/Downloads/ssh-key-*.key
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<public-ip>
```
On Windows, use the same command in PowerShell.

## Part B: on the VM

### B1. Prepare the host (once)
The repository is private, so the VM needs read access. Create a read-only deploy key on the VM and
add it under GitHub → repository → Settings → Deploy keys:
```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 && cat ~/.ssh/id_ed25519.pub
```
Then:
```bash
git clone -b phase-1-2-sheets-intake git@github.com:tarangsomanna-pt/prodtus-gtm-os.git ~/prodtus-gtm-os
bash ~/prodtus-gtm-os/scripts/server/bootstrap-ubuntu.sh
exit   # log in again so the docker group applies
```
The script installs Docker, Compose, Node 22 and Caddy. It opens 80 and 443 in Ubuntu's own
firewall (Oracle's Ubuntu image blocks them even when the security list allows them), adds swap and
turns on security updates.

### B2. Prodtus stack
Follow [deploy.md](deploy.md) sections 2 and 3, with these values:
- `N8N_WEBHOOK_URL=https://hooks.prodtus.com/`
- `TWENTY_PUBLIC_URL=https://crm.prodtus.com`
- `OPENGTM_URL=http://opengtm`

Start it before OpenGTM, because it creates the `prodtus` Docker network.

### B3. OpenGTM v4.1.0 (unmodified)
```bash
git clone --depth 1 --branch v4.1.0 https://github.com/debpalash/OpenGTM.git ~/opengtm
cd ~/opengtm && bash scripts/install.sh --no-start      # writes .env with generated secrets
echo 'PORT=127.0.0.1:3000' >> .env                       # keep OpenGTM off the public interface
docker compose -f docker-compose.yml -f ~/prodtus-gtm-os/infra/opengtm/compose.prodtus.yml up -d --build
```
The first build on 2 OCPUs takes roughly 15 to 25 minutes. Then create the sync user and workbooks
as described in [opengtm-twenty.md](../integrations/opengtm-twenty.md).

### B4. Caddy (HTTPS)
```bash
sudo cp ~/prodtus-gtm-os/infra/caddy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy && sudo journalctl -u caddy -n 30 --no-pager
```
Caddy gets the certificates once the DNS records from A4 resolve to the VM.

### B5. Check
- `node scripts/health-check.mjs`: every line must say OK.
- Open `https://gtm.prodtus.com` and `https://crm.prodtus.com`.
- Run the synthetic checks in [deploy.md](deploy.md) section 4.
- Set up backups ([backup-restore.md](backup-restore.md)). For a copy outside Oracle, also sync
  `backups/` to Google Drive or Object Storage.

## Notes
- **n8n editor:** `ssh -i <key> -L 5678:127.0.0.1:5678 ubuntu@<ip>`, then open http://localhost:5678.
- **Restarting the VM:** every container restarts by itself (`restart: unless-stopped`). The public
  IP stays the same unless the instance is terminated.
- **Upgrading later** (for example to a paid shape, or a VM elsewhere): take a backup, then restore
  it on the new host. Nothing here is Oracle-specific apart from part A and the firewall step in the
  bootstrap script.
