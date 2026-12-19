# Deploying on Google Cloud (free trial, Compute Engine)

The whole stack (Twenty, n8n, Appsmith, OpenGTM) runs on one Compute Engine VM in Mumbai
(asia-south1). This page is the Google Cloud version of [deploy.md](deploy.md): part A is the
console, part B is the VM. (Oracle Cloud is in [oracle-cloud.md](oracle-cloud.md); the owner moved
to Google Cloud on 2026-12-19 because Oracle Mumbai had no free Arm capacity.)

## Zero cost: how the trial works (checked 2026-12-19)
From [Google's free trial page](https://docs.cloud.google.com/free):
- New accounts get **$300 of credit for 90 days**. "You will not be billed for any Google Cloud
  usage during your Free Trial." The card on file only gets a temporary hold of up to $1.
- The trial ends when the credit is spent or the 90 days pass. Then the billing account closes and
  every resource is **stopped, not billed**. Data on the VM is marked for deletion and is
  permanently deleted after a 30-day grace period.
- **The one way to be charged is clicking "Activate full account" (upgrade).** Don't, unless
  you decide to keep running it on paid billing.

So the rules are:
1. **Never click "Activate full account" / "Upgrade"** without deciding to pay.
2. **Budget alert** so you can see the credit running down: **Billing → Budgets & alerts → Create
   budget**. Scope: this project. Under **Credits**, untick the free-trial (promotion) credit so the
   budget tracks real usage. Amount **300 USD**. Alerts at **50%, 90%, 100%** of actual spend, emailed
   to billing admins.
3. **Before day 80, decide:** upgrade and pay, or move elsewhere. Either way take a backup to your
   own Google Drive or laptop first ([backup-restore.md](backup-restore.md)), because the VM's disk
   is deleted after the trial.

Rough monthly use, within the credit: e2-standard-2 VM, 60 GB balanced disk and one static IP come to
roughly $70 a month at list prices, so about $210 over 90 days. Prices change; the budget alert is
the real check.

## Will it fit?
e2-standard-2 has 2 vCPUs and 8 GB. Measured locally the stack uses about 4 GB at rest (Appsmith
1.5 GB, Twenty 1.7 GB, n8n 0.45 GB, databases and OpenGTM under 0.3 GB); OpenGTM's browser service
adds up to ~1.5 GB while scraping. The bootstrap script adds 4 GB of swap for builds and startup
peaks. Every image is x86-64 native, which is what all the tests ran on.

## Part A: what you click
### A1. VM
**Compute Engine → VM instances → Create instance** (enable the Compute Engine API if asked).
1. **Name** `prodtus-gtm`, **Region** `asia-south1 (Mumbai)`, any zone.
2. **Machine configuration:** General purpose → **E2** → **e2-standard-2** (2 vCPU, 8 GB).
3. **OS and storage → Change:** **Ubuntu**, **Ubuntu 24.04 LTS** (x86/64, not Minimal, not Arm),
   **Balanced persistent disk**, **60 GB**.
4. **Networking:** tick **Allow HTTP traffic** and **Allow HTTPS traffic**. This adds Google's
   default firewall rules for ports 80 and 443 and nothing else.
5. **Networking → Network interfaces → External IPv4 address → Reserve static external IP
   address**, name `prodtus-gtm-ip`. A static address keeps DNS working across VM restarts.
6. **Create.** Copy the **External IP**.

Do not add firewall rules for 3000, 3020, 5678 or 8080; those apps are reached only through Caddy
on 443, or over SSH.

### A2. SSH
Easiest: the **SSH** button next to the VM opens a browser terminal; no keys to manage. To use your
own terminal instead: `gcloud compute ssh prodtus-gtm --zone <zone>` (gcloud creates and uploads a
key), or add your public key under the VM's **Edit → SSH keys**.

### A3. DNS (prodtus.com)
A records to the external IP: `one` (Prodtus One), `x3` (X3), `boomerang` (Boomerang), `hive` (Hive)
(public webhooks only).

## Part B: on the VM
### B1. Prepare the host (once)
The repo is private: give the VM a read-only deploy key (GitHub → repo → Settings → Deploy keys):
```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 && cat ~/.ssh/id_ed25519.pub
```
then
```bash
git clone -b phase-1-2-sheets-intake git@github.com:tarangsomanna-pt/prodtus-gtm-os.git ~/prodtus-gtm-os
bash ~/prodtus-gtm-os/scripts/server/bootstrap-ubuntu.sh
exit   # log in again so the docker group applies
```
Installs Docker + Compose, Node 22, Caddy, 4 GB swap and automatic security updates. Google's
Ubuntu image has no host firewall blocking 80/443 (the VPC rules from A1 are the firewall), so the
script's iptables step reports nothing to do.

### B2 to B5
Same as Oracle: [oracle-cloud.md](oracle-cloud.md) sections B2 (Prodtus stack, `.env` values),
B3 (OpenGTM v4.1.0 with `infra/opengtm/compose.prodtus.yml`), B4 (Caddy) and B5 (checks and
backups).

## Notes
- n8n editor: `gcloud compute ssh prodtus-gtm --zone <zone> -- -L 5678:127.0.0.1:5678`, then
  http://localhost:5678.
- Containers restart by themselves after a VM restart (`restart: unless-stopped`).
- Stopping the VM stops the VM charge against the credit, but the disk and static IP still count.
