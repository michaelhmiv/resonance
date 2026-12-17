# Headless Google Colab GPU Job Workflow

This workflow runs Python scripts (`.py`) or Jupyter notebooks (`.ipynb`) headlessly on Google Colab CPU, GPU, or TPU runtimes from GitHub Actions using the official Google Colab REST API (announced November 2026).

## Files

- `.github/workflows/colab-gpu-job.yml` — Manual `workflow_dispatch` workflow with runtime spec inputs, `if: always()` cleanup safety net, automatic commit to `colab-results/runs/<run_id>/`, optional `tracking_issue` comment, and artifact upload (`colab-output/`).
- `.github/workflows/colab-smoke-test.yml` — Zero-GPU smoke test that checks OAuth exchange and `GET /v1beta/runtimespecs`, committing `specs.json` and `summary.md` to `colab-results/runs/<run_id>/`.
- `scripts/colab/run_colab_job.py` — OAuth token exchange, runtime spec eligibility check, runtime provisioning/polling, Jupyter kernel execution with live log streaming, and guaranteed runtime deletion in `finally`.

## Verified API Endpoints

Base URL: `https://colaboratory.googleapis.com`  
Discovery doc: `https://colaboratory.googleapis.com/$discovery/rest?version=v1`  
OAuth 2.0 scope: `https://www.googleapis.com/auth/colaboratory` (read-only alternative: `https://www.googleapis.com/auth/colaboratory.readonly`)

- `GET /v1beta/runtimespecs` — List available specs and `eligible` flags (`VARIANT_CPU`, `VARIANT_GPU`, `VARIANT_TPU`; shapes `SHAPE_STANDARD`, `SHAPE_HIGHMEM`; accelerators such as `NONE`, `T4`, `L4`, `A100`, and higher tiers depending on subscription).
- `GET /v1beta/runtimes` — List active runtimes for the user.
- `POST /v1beta/runtimes` — Create a runtime assignment (optional query params `requestId` UUIDv4, `runtimeId` RFC-1034); returns a long-running `Operation`.
- `GET /v1/{name=operations/**}` — Poll long-running operation until `done: true`.
- `GET /v1beta/{name=runtimes/*}` — Fetch runtime details and refresh `connectionInfo.token` before `expireTime`.
- `DELETE /v1beta/{name=runtimes/*}?allowMissing=true` — Delete runtime assignment.

Execution connects to the returned `connectionInfo.url` (Jupyter-compatible server) using:
- HTTP header: `X-Colab-Runtime-Proxy-Token: <connectionInfo.token>`
- WebSocket query parameter: `?colab-runtime-proxy-token=<connectionInfo.token>`

## One-Time Google Cloud Console Setup

1. **Create or select a GCP project** in the Google Cloud Console.
2. **Enable the Colab API**: open `https://console.cloud.google.com/apis/library/colaboratory.googleapis.com` and enable `colaboratory.googleapis.com` (or run `gcloud services enable colaboratory.googleapis.com --project <PROJECT_ID>`).
3. **Configure the OAuth consent screen** (External or Internal) and add your Google account as a test user if the app is in Testing mode.
4. **Create an OAuth 2.0 Client ID** (Desktop app or Web application with a local redirect URI) and copy the **Client ID** and **Client Secret**.
5. **Obtain a long-lived refresh token** with offline access (`access_type=offline`, `prompt=consent`) and scope:
   ```text
   https://www.googleapis.com/auth/colaboratory
   ```
   You can complete this once via the OAuth 2.0 Playground (using your own Client ID/Secret) or a local authorization-code script.

## GitHub Secrets Checklist

Add these repository secrets under **Settings → Secrets and variables → Actions**:

| Secret | Required | Purpose |
| --- | --- | --- |
| `COLAB_CLIENT_ID` | Yes | OAuth 2.0 Client ID |
| `COLAB_CLIENT_SECRET` | Yes | OAuth 2.0 Client Secret |
| `COLAB_REFRESH_TOKEN` | Yes | OAuth 2.0 refresh token with `colaboratory` scope |
| `COLAB_QUOTA_PROJECT` | Optional (recommended) | GCP project ID sent as `x-goog-user-project` |

## Usage

### From GitHub Actions
1. Go to **Actions → Colab GPU Job → Run workflow**.
2. Set `script_path` (e.g. `scripts/phase4-iter3/dev_eval3.py`), `variant`, `accelerator`, `shape`, and optionally `tracking_issue`.
3. Download full logs/artifacts from the workflow run, or read structured summaries directly from the `colab-results` branch under `runs/<run_id>/`.

### Local Verification
```bash
export COLAB_CLIENT_ID=...
export COLAB_CLIENT_SECRET=...
export COLAB_REFRESH_TOKEN=...
export COLAB_QUOTA_PROJECT=... # optional

python scripts/colab/run_colab_job.py --list-specs
```

## Reading Results & Fine-Tuning Output Contract

Both workflows commit structured, secret-free run outputs automatically (`if: always()`) to a dedicated orphan branch **`colab-results`** under `runs/<run_id>/`:

| File | Description |
| --- | --- |
| `summary.md` | Human-readable run status, accelerator spec, and key findings |
| `metrics.json` | Machine-readable evaluation/training metrics (when written by the job script) |
| `run_metadata.json` | Runner metadata (`status`, timestamps, runtime name, error message if failed) |
| `execution_tail.log` | Last 300 lines of stdout/stderr for fast diagnosis without downloading artifacts |
| `specs.json` | Account-eligible runtime specs (smoke test only) |

To make fine-tuning or bakeoff scripts automatically publish structured results, write `metrics.json` and `summary.md` into the output directory (`colab-output/` locally, or pulled back from the remote runtime by future `/api/contents` sync). Never write secrets, tokens, or raw environment dumps into any file under `colab-output/`.

If you pass a GitHub issue number in `tracking_issue`, `colab-gpu-job.yml` also posts a concise summary comment (status, runtime spec, `colab-results` path, and truncated `metrics.json` / `summary.md`) to that issue.

## Notes & Limitations

- **Eligibility & quotas:** Runtime creation enforces per-project and per-user requests-per-minute limits. Refusals return `FAILED_PRECONDITION` (`code: 9`) with details in `google.rpc.ErrorInfo`. Per-user limits are not reportable or overridable per user.
- **Proxy token expiry:** `connectionInfo.token` is short-lived (`connectionInfo.expireTime`). The runner proactively calls `runtimes.get` to refresh before expiry when advancing between cells/blocks.
- **Repo files:** The current runner wraps a single target `.py` script or `.ipynb` notebook and sends it to the remote kernel; it does not yet mirror the full repository or sync binary datasets/outputs via Jupyter's Contents API (`/api/contents`).
- **TODO / Colab proxy specifics:** If Google documents additional Colab proxy WebSocket keepalive or reconnect parameters beyond `X-Colab-Runtime-Proxy-Token` / `colab-runtime-proxy-token`, update `execute_code_blocks()` in `scripts/colab/run_colab_job.py`.
- **Hosted MCP alternative:** Google also provides a hosted MCP endpoint at `https://colaboratory.googleapis.com/mcp` (`execute_code`, `create_session`, etc.), which is useful for agent-driven text execution.
