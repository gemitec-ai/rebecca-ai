# ==============================================================================
# Script: deploy-monorepo.ps1
# Description: Manual Production Deployment Orchestrator for Rebecca AI Monorepo (Windows PowerShell)
# ==============================================================================
# Mirrors cloudbuild.yaml steps using immutable Git commit SHA image tags:
#   1. Builds all shared TypeScript libraries and workspaces using Turborepo.
#   2. Builds, pushes, and deploys `bot-backend` to Cloud Run (`rebecca-ai-gal`).
#   3. Builds, pushes, and deploys `dashboard-backend` to Cloud Run (`rebecca-dashboard-bff`).
#   4. Builds, pushes, and deploys `lounge-backend` to Cloud Run (`rebecca-lounge-bff`).
#   5. Deploys Firebase Hosting (portal-web, dashboard-frontend, lounge-frontend),
#      Cloud Functions, Firestore rules/indexes, and Storage rules.
#
# Requirements:
#   - Google Cloud SDK (`gcloud`) authenticated with sufficient IAM roles.
#   - Docker CLI active and authenticated to Artifact Registry.
#   - Node.js >= 24 and npm >= 10.
#
# Usage:
#   .\scripts\deploy-monorepo.ps1 -ProjectId "<GCP_PROJECT_ID>" [-Region "<DEPLOY_REGION>"] [-ImageTag "<SHA>"]
# ==============================================================================

param (
    [Parameter(Mandatory=$true)]
    [string]$ProjectId,

    [Parameter(Mandatory=$false)]
    [string]$Region = "asia-northeast1",

    [Parameter(Mandatory=$false)]
    [string]$ImageTag = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($ImageTag)) {
    $rawSha = git rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($rawSha)) {
        throw "Failed to resolve Git commit SHA for immutable image tag. Pass -ImageTag explicitly."
    }
    $ImageTag = $rawSha.Trim()
}

$ArRegistry = "$Region-docker.pkg.dev/$ProjectId/cloud-run-source-deploy"
$BotImage = "${ArRegistry}/bot-backend:${ImageTag}"
$BffImage = "${ArRegistry}/dashboard-backend:${ImageTag}"
$LoungeImage = "${ArRegistry}/lounge-backend:${ImageTag}"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   REBECCA AI - MONOREPO MANUAL DEPLOYMENT (PowerShell)" -ForegroundColor Cyan
Write-Host "   Target GCP Project : $ProjectId" -ForegroundColor Cyan
Write-Host "   Deployment Region  : $Region" -ForegroundColor Cyan
Write-Host "   Image Tag          : $ImageTag" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

Write-Host "`n[1/7] Installing dependencies and building all workspaces (Turborepo)..." -ForegroundColor Cyan
npm ci
if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
npx turbo run build
if ($LASTEXITCODE -ne 0) { throw "turbo run build failed" }

Write-Host "`n[2/7] Building and pushing bot-backend container ($BotImage)..." -ForegroundColor Cyan
docker build --no-cache -t $BotImage -f apps/bot-backend/Dockerfile .
if ($LASTEXITCODE -ne 0) { throw "bot-backend docker build failed" }
docker push $BotImage
if ($LASTEXITCODE -ne 0) { throw "bot-backend docker push failed" }

Write-Host "`n[3/7] Deploying bot-backend to Cloud Run (rebecca-ai-gal)..." -ForegroundColor Cyan
gcloud run deploy rebecca-ai-gal `
    --platform=managed `
    --image=$BotImage `
    --project=$ProjectId `
    --region=$Region `
    --service-account="rebecca-bot-sa@$ProjectId.iam.gserviceaccount.com" `
    --memory=1Gi `
    --allow-unauthenticated `
    --quiet
if ($LASTEXITCODE -ne 0) { throw "bot-backend Cloud Run deploy failed" }

Write-Host "`n[4/7] Building and pushing dashboard-backend container ($BffImage)..." -ForegroundColor Cyan
docker build --no-cache -t $BffImage -f apps/dashboard-backend/Dockerfile .
if ($LASTEXITCODE -ne 0) { throw "dashboard-backend docker build failed" }
docker push $BffImage
if ($LASTEXITCODE -ne 0) { throw "dashboard-backend docker push failed" }

Write-Host "`n[5/7] Deploying dashboard-backend to Cloud Run (rebecca-dashboard-bff)..." -ForegroundColor Cyan
gcloud run deploy rebecca-dashboard-bff `
    --platform=managed `
    --image=$BffImage `
    --project=$ProjectId `
    --region=$Region `
    --service-account="rebecca-dashboard-sa@$ProjectId.iam.gserviceaccount.com" `
    --memory=1Gi `
    --allow-unauthenticated `
    --quiet
if ($LASTEXITCODE -ne 0) { throw "dashboard-backend Cloud Run deploy failed" }

Write-Host "`n[6/7] Building, pushing, and deploying lounge-backend to Cloud Run (rebecca-lounge-bff)..." -ForegroundColor Cyan
docker build --no-cache -t $LoungeImage -f apps/lounge-backend/Dockerfile .
if ($LASTEXITCODE -ne 0) { throw "lounge-backend docker build failed" }
docker push $LoungeImage
if ($LASTEXITCODE -ne 0) { throw "lounge-backend docker push failed" }
gcloud run deploy rebecca-lounge-bff `
    --platform=managed `
    --image=$LoungeImage `
    --project=$ProjectId `
    --region=$Region `
    --service-account="rebecca-lounge-sa@$ProjectId.iam.gserviceaccount.com" `
    --memory=1Gi `
    --allow-unauthenticated `
    --quiet
if ($LASTEXITCODE -ne 0) { throw "lounge-backend Cloud Run deploy failed" }

Write-Host "`n[7/7] Deploying Firebase Hosting, Cloud Functions, Firestore, and Storage..." -ForegroundColor Cyan
npx -y firebase-tools deploy --only hosting,functions,firestore,storage --project $ProjectId --non-interactive
if ($LASTEXITCODE -ne 0) { throw "Firebase deploy failed" }

Write-Host "`n==========================================================" -ForegroundColor Green
Write-Host "Monorepo manual deployment completed successfully." -ForegroundColor Green
Write-Host "Reminder: run 'npm run setup:scheduler' / 'npm run setup:lounge-scheduler' if scheduler definitions changed." -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Green
