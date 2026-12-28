#!/usr/bin/env bash
# ==============================================================================
# Script: deploy-monorepo.sh
# Description: Manual Production Deployment Orchestrator for Rebecca AI Monorepo (Linux / macOS)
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
#   - Git CLI available when omitting IMAGE_TAG.
#   - Node.js >= 24 and npm >= 10.
#
# Usage:
#   ./scripts/deploy-monorepo.sh <PROJECT_ID> [REGION] [IMAGE_TAG]
# Example:
#   ./scripts/deploy-monorepo.sh <GCP_PROJECT_ID> <DEPLOY_REGION>
# ==============================================================================

set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: ./scripts/deploy-monorepo.sh <PROJECT_ID> [REGION] [IMAGE_TAG]" >&2
  exit 1
fi

PROJECT_ID="$1"
REGION="${2:-asia-northeast1}"
IMAGE_TAG="${3:-$(git rev-parse --verify HEAD)}"

AR_REGISTRY="${REGION}-docker.pkg.dev/${PROJECT_ID}/cloud-run-source-deploy"
BOT_IMAGE="${AR_REGISTRY}/bot-backend:${IMAGE_TAG}"
BFF_IMAGE="${AR_REGISTRY}/dashboard-backend:${IMAGE_TAG}"
LOUNGE_IMAGE="${AR_REGISTRY}/lounge-backend:${IMAGE_TAG}"

echo "=========================================================="
echo "   REBECCA AI - MONOREPO MANUAL DEPLOYMENT"
echo "   Target GCP Project : ${PROJECT_ID}"
echo "   Deployment Region  : ${REGION}"
echo "   Image Tag          : ${IMAGE_TAG}"
echo "=========================================================="

echo ""
echo "[1/7] Installing dependencies and building all workspaces (Turborepo)..."
npm ci
npx turbo run build

echo ""
echo "[2/7] Building and pushing bot-backend container (${BOT_IMAGE})..."
docker build --no-cache -t "${BOT_IMAGE}" -f apps/bot-backend/Dockerfile .
docker push "${BOT_IMAGE}"

echo ""
echo "[3/7] Deploying bot-backend to Cloud Run (rebecca-ai-gal)..."
gcloud run deploy rebecca-ai-gal \
  --platform=managed \
  --image="${BOT_IMAGE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --service-account="rebecca-bot-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
  --memory=1Gi \
  --allow-unauthenticated \
  --quiet

echo ""
echo "[4/7] Building and pushing dashboard-backend container (${BFF_IMAGE})..."
docker build --no-cache -t "${BFF_IMAGE}" -f apps/dashboard-backend/Dockerfile .
docker push "${BFF_IMAGE}"

echo ""
echo "[5/7] Deploying dashboard-backend to Cloud Run (rebecca-dashboard-bff)..."
gcloud run deploy rebecca-dashboard-bff \
  --platform=managed \
  --image="${BFF_IMAGE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --service-account="rebecca-dashboard-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
  --memory=1Gi \
  --allow-unauthenticated \
  --quiet

echo ""
echo "[6/7] Building, pushing, and deploying lounge-backend to Cloud Run (rebecca-lounge-bff)..."
docker build --no-cache -t "${LOUNGE_IMAGE}" -f apps/lounge-backend/Dockerfile .
docker push "${LOUNGE_IMAGE}"
gcloud run deploy rebecca-lounge-bff \
  --platform=managed \
  --image="${LOUNGE_IMAGE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --service-account="rebecca-lounge-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
  --memory=1Gi \
  --allow-unauthenticated \
  --quiet

echo ""
echo "[7/7] Deploying Firebase Hosting, Cloud Functions, Firestore, and Storage..."
npx -y firebase-tools deploy --only hosting,functions,firestore,storage --project "${PROJECT_ID}" --non-interactive

echo ""
echo "=========================================================="
echo "Monorepo manual deployment completed successfully."
echo "Reminder: run 'npm run setup:scheduler' / 'npm run setup:lounge-scheduler' if scheduler definitions changed."
echo "=========================================================="
