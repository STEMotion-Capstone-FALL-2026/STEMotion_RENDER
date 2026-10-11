param(
  [Parameter(Mandatory=$true)][string]$ProjectId,
  [Parameter(Mandatory=$true)][string]$AllowedSourceCidr,
  [string]$Network = 'default'
)
$ErrorActionPreference = 'Stop'
function Invoke-Gcloud {
  & gcloud @args
  if ($LASTEXITCODE -ne 0) { throw 'gcloud failed; stopping without further mutation.' }
}
# RUN ONLY AFTER HUMAN CONFIRMS AUTH + TRIAL BILLING. This creates billable resources.
Invoke-Gcloud services enable compute.googleapis.com --project=$ProjectId
Invoke-Gcloud compute instances create stemotion-worker --project=$ProjectId --zone=asia-southeast1-b --machine-type=e2-medium --image-family=ubuntu-2404-lts-amd64 --image-project=ubuntu-os-cloud --boot-disk-size=30GB --boot-disk-type=pd-balanced --tags=worker --network=$Network --no-service-account --metadata=block-project-ssh-keys=true
Invoke-Gcloud compute firewall-rules create stemotion-worker-http --project=$ProjectId --network=$Network --direction=INGRESS --action=ALLOW --rules=tcp:4000 --target-tags=worker --source-ranges=$AllowedSourceCidr
Invoke-Gcloud compute firewall-rules create stemotion-worker-iap-ssh --project=$ProjectId --network=$Network --direction=INGRESS --action=ALLOW --rules=tcp:22 --target-tags=worker --source-ranges=35.235.240.0/20
Invoke-Gcloud compute instances describe stemotion-worker --project=$ProjectId --zone=asia-southeast1-b '--format=value(networkInterfaces[0].accessConfigs[0].natIP)'
