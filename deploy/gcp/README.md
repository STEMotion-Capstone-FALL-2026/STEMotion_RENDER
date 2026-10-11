# GCP worker preparation — 2026-10-11

## Boundaries

Local preparation only. No VM, firewall, billing, production environment or DB change is authorized until the owner confirms account/auth readiness. Do not push. After VM smoke verification, stop before connecting BE.

Target: GCP `e2-medium`, `asia-southeast1-b`, Ubuntu 24.04 amd64, 30 GB pd-balanced. E2 medium exposes two shared vCPUs but sustained aggregate CPU is one vCPU; render one job and one browser tab at a time. This is an initial measured trial, not a performance guarantee.

## Owner setup

1. Enroll at https://cloud.google.com/free and confirm trial billing is linked to the chosen project (previous project: `stemotion-511107`; verify before resource creation).
2. gcloud CLI is already installed locally (560.0.0). Run `gcloud auth login` in PowerShell and complete browser login.
3. Tell the operator authentication is complete and confirm the project ID. Do not send credentials into chat.

$300 credit expires after 90 days: it cannot fund twelve months. Payment verification can involve temporary authorization holds; trial usage is not charged unless upgraded to paid billing. Confirm the billing dashboard, not an assumed eligibility.

## Local image

From STEMotion_RENDER:

```powershell
docker buildx build --platform linux/amd64 --build-context fe=../STEMotion_FE --load -t stemotion-render:gcp-20261011 .
docker image inspect stemotion-render:gcp-20261011 --format '{{.Os}}/{{.Architecture}} {{.Id}}'
docker save -o deploy/gcp/.local/stemotion-render-amd64.tar stemotion-render:gcp-20261011
Get-FileHash deploy/gcp/.local/stemotion-render-amd64.tar -Algorithm SHA256
```

The image contains FE Remotion source and public assets from current local code. `.env`, node_modules, caches and tar files are excluded from build contexts. No backend credential is included. Image and private generated key live under ignored `.local/`; never add these to Git.

## After human auth confirmation only

```powershell
# This script creates billable resources; stop at the first failed gcloud command.
./create-vm.ps1 -ProjectId stemotion-511107 -AllowedSourceCidr YOUR_PUBLIC_IP/32
gcloud compute scp bootstrap.sh stemotion-worker:~/bootstrap.sh --project=stemotion-511107 --zone=asia-southeast1-b --tunnel-through-iap
gcloud compute ssh stemotion-worker --project=stemotion-511107 --zone=asia-southeast1-b --tunnel-through-iap --command='sudo bash ~/bootstrap.sh'
gcloud compute scp .local/stemotion-render-amd64.tar docker-compose.yml .env.template smoke.mjs stemotion-worker:~/ --project=stemotion-511107 --zone=asia-southeast1-b --tunnel-through-iap
gcloud compute ssh stemotion-worker --project=stemotion-511107 --zone=asia-southeast1-b --tunnel-through-iap
```

IAP requires sufficient Compute SSH and IAP tunnel permissions. The script assumes an existing VPC called `default`; if absent, stop and review networking rather than silently creating a different architecture. Existing VPC firewall rules also need inspection: the new source restriction does not override another broader allow rule. Redis has no published host port.

On the VM:

```bash
sudo docker load -i ~/stemotion-render-amd64.tar
sudo install -m 0644 ~/docker-compose.yml /opt/stemotion-worker/docker-compose.yml
sudo install -m 0600 ~/.env.template /opt/stemotion-worker/.env
# Edit locally on VM: generated WORKER_API_KEY + real FPT key; don't print .env.
sudo nano /opt/stemotion-worker/.env
cd /opt/stemotion-worker
sudo docker compose config --quiet
sudo docker compose up -d
sudo docker compose ps
curl --fail http://127.0.0.1:4000/health
```

`WORKER_API_KEY` maps to existing worker `RENDER_SERVICE_KEY`. After separate approval, BE must use that same value for `RENDER_SERVICE_KEY`; do not set production env now. Callback template is the full endpoint `https://stemotion-be.onrender.com/api/v1/render/callback`, not just the hostname.

## Direct smoke without touching production

Before enqueuing ANY smoke job, temporarily set API_CALLBACK_URL to a loopback stub (`http://127.0.0.1:4999/api/v1/render/callback`) and recreate worker. Never send a smoke callback to production. The local smoke script launches this stub in the container, submits a short 1080p30 FullSTEMVideo job and polls it to terminal success. For cloud FPT validation, set USE_TTS=true and run it with `--tts`; no silent Edge fallback. Capture provider 429/401 failures and stop rather than claiming audio works.

```bash
sudo docker cp ~/smoke.mjs "$(sudo docker compose ps -q worker):/tmp/smoke.mjs"
sudo docker compose exec -T worker node /tmp/smoke.mjs
# With USE_TTS=true, instead run: sudo docker compose exec -T worker node /tmp/smoke.mjs --tts
```

Copy `smoke.mjs` into the worker with `docker cp` first; script uses the worker secret from its environment, never logs it. Probe the result with bundled ffprobe and record H.264, 1920x1080, 30fps, duration, AAC narration when enabled, elapsed time, and callback receipt. Restore the intended callback only after the smoke job has finished; no BE job is submitted at this stage.

Worker binds host loopback initially. SSH tunnel for health/manual access:

```powershell
gcloud compute ssh stemotion-worker --project=stemotion-511107 --zone=asia-southeast1-b --tunnel-through-iap -- -N -L 4000:127.0.0.1:4000
```

Opening the prepared TCP4000 rule does not change loopback binding. Before BE wiring, decide domain + HTTPS proxy and durable public video URLs; HTTPS FE cannot directly consume HTTP worker videos. Do not expose shared keys over plaintext HTTP. Docker port publishing bypasses UFW; GCP VPC firewall remains the access control for published ports.

## Costs and remaining gates

Do not promise ~$25/month including everything. Confirm the Singapore VM price in the billing calculator; add 30 GB pd-balanced, external IPv4, egress and any snapshots. Planning allowance $35–45/month is provisional, not a verified SKU quotation; capture the actual Console estimate before VM creation. Stop VM when idle (disks and reserved addresses can still accrue cost). Configure trial/budget alerts; alerts are not hard spend caps.

FPT previously returned 429; cloud audio verification remains pending quota. Callback delivery/retry/outbox and durable storage items from the audit remain separately pending. A Docker smoke does not establish production reliability.

Sources:
- https://cloud.google.com/signup-faqs
- https://docs.cloud.google.com/compute/docs/general-purpose-machines
- https://cloud.google.com/products/compute/pricing/general-purpose
- https://cloud.google.com/compute/disks-image-pricing
- https://cloud.google.com/vpc/network-pricing
- https://docs.docker.com/engine/install/ubuntu/
