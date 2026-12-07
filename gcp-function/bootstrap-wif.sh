#!/usr/bin/env bash
# One-time, idempotent Workload Identity Federation (WIF) bootstrap for
# keyless GitHub Actions -> Google Cloud Functions (Gen 2) deployments.
#
# Usage:
#   ./gcp-function/bootstrap-wif.sh <GCP_PROJECT_ID> [GITHUB_OWNER/REPO]
#
# Example:
#   ./gcp-function/bootstrap-wif.sh my-gcp-project bogdan00/receipt_monitor

set -euo pipefail

PROJECT_ID="${1:-}"
GITHUB_REPO="${2:-bogdan00/receipt_monitor}"

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Usage: $0 <GCP_PROJECT_ID> [GITHUB_OWNER/REPO]" >&2
  exit 1
fi

POOL_ID="github-actions-pool"
PROVIDER_ID="github-oidc-provider"
SA_NAME="receipt-monitor-deployer"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

echo "==> Configuring project ${PROJECT_ID} for ${GITHUB_REPO}"
gcloud config set project "${PROJECT_ID}" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"

echo "==> Enabling required GCP APIs..."
gcloud services enable \
  cloudfunctions.googleapis.com \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  cloudresourcemanager.googleapis.com \
  logging.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com

echo "==> Creating deployer service account (if missing)..."
if ! gcloud iam service-accounts describe "${SA_EMAIL}" >/dev/null 2>&1; then
  gcloud iam service-accounts create "${SA_NAME}" \
    --display-name="Receipt Monitor GitHub Actions Deployer"
fi

echo "==> Granting minimal IAM roles to ${SA_EMAIL}..."
for ROLE in \
  roles/cloudfunctions.developer \
  roles/run.admin \
  roles/cloudbuild.builds.editor \
  roles/artifactregistry.writer \
  roles/iam.serviceAccountUser; do
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="${ROLE}" \
    --condition=None >/dev/null
done

echo "==> Creating Workload Identity Pool & GitHub OIDC Provider (if missing)..."
if ! gcloud iam workload-identity-pools describe "${POOL_ID}" --location="global" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "${POOL_ID}" \
    --location="global" \
    --display-name="GitHub Actions Pool"
fi

if ! gcloud iam workload-identity-pools providers describe "${PROVIDER_ID}" \
  --location="global" --workload-identity-pool="${POOL_ID}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "${PROVIDER_ID}" \
    --location="global" \
    --workload-identity-pool="${POOL_ID}" \
    --display-name="GitHub OIDC Provider" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
    --attribute-condition="assertion.repository == '${GITHUB_REPO}'"
fi

WIF_PROVIDER="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/providers/${PROVIDER_ID}"

echo "==> Allowing GitHub repo ${GITHUB_REPO} to impersonate ${SA_EMAIL}..."
gcloud iam service-accounts add-iam-policy-binding "${SA_EMAIL}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}/attribute.repository/${GITHUB_REPO}" >/dev/null

echo ""
echo "========================================================================="
echo "  GCP Workload Identity Federation is ready!"
echo "========================================================================="
echo "Set these 3 GitHub Repository Variables (no secrets/keys needed):"
echo ""
echo "  gh variable set GCP_PROJECT_ID -R ${GITHUB_REPO} --body '${PROJECT_ID}'"
echo "  gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER -R ${GITHUB_REPO} --body '${WIF_PROVIDER}'"
echo "  gh variable set GCP_SERVICE_ACCOUNT -R ${GITHUB_REPO} --body '${SA_EMAIL}'"
echo ""
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  echo "Detected authenticated gh CLI — setting repository variables automatically..."
  gh variable set GCP_PROJECT_ID -R "${GITHUB_REPO}" --body "${PROJECT_ID}"
  gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER -R "${GITHUB_REPO}" --body "${WIF_PROVIDER}"
  gh variable set GCP_SERVICE_ACCOUNT -R "${GITHUB_REPO}" --body "${SA_EMAIL}"
  echo "Done! Push to main or trigger the 'CI & Deploy' workflow to deploy."
fi
