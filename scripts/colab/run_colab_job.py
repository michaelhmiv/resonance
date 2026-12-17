#!/usr/bin/env python3
"""Headless Google Colab GPU/TPU/CPU job runner via the Google Colab REST API.

Uses the verified Google Colab API endpoints announced November 2026:
  - Discovery doc: https://colaboratory.googleapis.com/$discovery/rest?version=v1
  - Runtime specs: GET    https://colaboratory.googleapis.com/v1beta/runtimespecs
  - List runtimes: GET    https://colaboratory.googleapis.com/v1beta/runtimes
  - Create runtime: POST  https://colaboratory.googleapis.com/v1beta/runtimes
  - Get runtime:   GET    https://colaboratory.googleapis.com/v1beta/{name=runtimes/*}
  - Delete runtime: DELETE https://colaboratory.googleapis.com/v1beta/{name=runtimes/*}
  - Operations:    GET    https://colaboratory.googleapis.com/v1/{name=operations/**}

Code execution connects to the runtime's Jupyter-compatible server using the
short-lived proxy token returned in `connectionInfo`:
  - HTTP header: X-Colab-Runtime-Proxy-Token: <token>
  - WebSocket query param: ?colab-runtime-proxy-token=<token>

Supports optional repo-bundle upload and output/artifact pull-back via chunked
Jupyter Contents API (`/api/contents`) transfers so training scripts can read
checked-in datasets and publish `metrics.json`, `summary.md`, and model weights.

Required environment variables:
  COLAB_CLIENT_ID
  COLAB_CLIENT_SECRET
  COLAB_REFRESH_TOKEN

Optional environment variables:
  COLAB_QUOTA_PROJECT  (sent as `x-goog-user-project` header when provided)
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import io
import json
import os
import re
import shlex
import sys
import tarfile
import time
import urllib.parse
import uuid
from pathlib import Path
from typing import Any

import requests

OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
COLAB_API_BASE = "https://colaboratory.googleapis.com"
COLAB_SCOPE = "https://www.googleapis.com/auth/colaboratory"
RFC1034_RE = re.compile(r"^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$")
DEFAULT_REMOTE_WORKDIR = "/content/resonance_job"
CONTENTS_CHUNK_BYTES = 4 * 1024 * 1024  # 4 MiB raw per chunk (safe behind proxies)


class ColabApiError(RuntimeError):
    """Raised when a Google Colab REST API request fails."""


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _parse_rfc3339(ts: str) -> dt.datetime:
    normalized = ts.replace("Z", "+00:00")
    return dt.datetime.fromisoformat(normalized)


def _is_no_runtimes_error(exc: Exception) -> bool:
    msg = str(exc)
    return any(
        tok in msg
        for tok in ("NO_RUNTIMES", "resource_exhausted", "RESOURCE_EXHAUSTED", "CreateAssignment")
    )


def _parse_fallback_specs(raw: str) -> list[tuple[str, str, str]]:
    specs: list[tuple[str, str, str]] = []
    for item in raw.split(","):
        item = item.strip()
        if not item:
            continue
        parts = [p.strip() for p in item.split(":")]
        if len(parts) != 3 or not all(parts):
            raise ValueError(
                f"Invalid fallback spec '{item}': expected VARIANT:ACCELERATOR:SHAPE"
            )
        specs.append((parts[0], parts[1], parts[2]))
    return specs


def exchange_refresh_token(
    client_id: str,
    client_secret: str,
    refresh_token: str,
) -> str:
    """Exchange an OAuth 2.0 refresh token for a short-lived access token."""
    resp = requests.post(
        OAUTH_TOKEN_URL,
        data={
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
        timeout=30,
    )
    if resp.status_code != 200:
        raise ColabApiError(
            f"OAuth token exchange failed (HTTP {resp.status_code}): {resp.text}"
        )
    payload = resp.json()
    token = payload.get("access_token")
    if not token:
        raise ColabApiError("OAuth token response did not include 'access_token'.")
    return token


class ColabClient:
    """Minimal REST client for colaboratory.googleapis.com."""

    def __init__(self, access_token: str, quota_project: str | None = None) -> None:
        self.access_token = access_token
        self.quota_project = quota_project
        self.session = requests.Session()

    def _headers(self) -> dict[str, str]:
        headers = {
            "Authorization": f"Bearer {self.access_token}",
            "Content-Type": "application/json",
        }
        if self.quota_project:
            headers["x-goog-user-project"] = self.quota_project
        return headers

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        timeout: int = 60,
    ) -> dict[str, Any]:
        url = f"{COLAB_API_BASE}{path}"
        resp = self.session.request(
            method=method,
            url=url,
            headers=self._headers(),
            params=params,
            json=json_body,
            timeout=timeout,
        )
        if resp.status_code >= 400:
            raise ColabApiError(
                f"{method} {path} failed (HTTP {resp.status_code}): {resp.text}"
            )
        if not resp.text.strip():
            return {}
        return resp.json()

    def list_runtime_specs(self) -> list[dict[str, Any]]:
        data = self._request("GET", "/v1beta/runtimespecs")
        return data.get("runtimeSpecs", [])

    def list_runtimes(self) -> list[dict[str, Any]]:
        data = self._request("GET", "/v1beta/runtimes")
        return data.get("runtimes", [])

    def get_runtime(self, name: str) -> dict[str, Any]:
        return self._request("GET", f"/v1beta/{name}")

    def delete_runtime(self, name: str, *, allow_missing: bool = True) -> dict[str, Any]:
        return self._request(
            "DELETE",
            f"/v1beta/{name}",
            params={"allowMissing": str(allow_missing).lower()},
        )

    def create_runtime(
        self,
        *,
        variant: str,
        accelerator: str,
        shape: str,
        runtime_id: str | None = None,
        version: str | None = None,
        poll_timeout_seconds: int = 600,
    ) -> dict[str, Any]:
        if runtime_id and not RFC1034_RE.match(runtime_id):
            raise ValueError(
                f"Invalid runtime_id '{runtime_id}': must match RFC-1034 "
                "(1-63 lowercase letters, digits, hyphens; start with letter; end with letter/digit)."
            )

        params: dict[str, str] = {"requestId": str(uuid.uuid4())}
        if runtime_id:
            params["runtimeId"] = runtime_id

        body: dict[str, Any] = {
            "runtimeSpec": {
                "variant": variant,
                "accelerator": accelerator,
                "shape": shape,
            }
        }
        if version:
            body["version"] = version

        op = self._request("POST", "/v1beta/runtimes", params=params, json_body=body)
        return self.wait_for_operation(op, timeout_seconds=poll_timeout_seconds)

    def wait_for_operation(
        self,
        operation: dict[str, Any],
        *,
        timeout_seconds: int = 600,
    ) -> dict[str, Any]:
        if operation.get("done"):
            if "error" in operation:
                raise ColabApiError(
                    f"Operation failed immediately: {json.dumps(operation['error'])}"
                )
            return operation.get("response", {})

        op_name = operation.get("name")
        if not op_name:
            raise ColabApiError(f"Operation response missing 'name': {operation}")

        deadline = time.monotonic() + timeout_seconds
        sleep_s = 2.0
        while time.monotonic() < deadline:
            current = self._request("GET", f"/v1/{op_name}")
            if current.get("done"):
                if "error" in current:
                    raise ColabApiError(
                        f"Operation {op_name} failed: {json.dumps(current['error'])}"
                    )
                return current.get("response", {})
            print(f"[colab] Waiting for operation {op_name}...", flush=True)
            time.sleep(sleep_s)
            sleep_s = min(sleep_s * 1.5, 15.0)

        raise TimeoutError(
            f"Timed out after {timeout_seconds}s waiting for operation {op_name}."
        )


def _jupyter_ws_url(base_url: str, kernel_id: str, proxy_token: str) -> str:
    parsed = urllib.parse.urlparse(base_url)
    scheme = "wss" if parsed.scheme == "https" else "ws"
    path = parsed.path.rstrip("/")
    query = urllib.parse.urlencode({"colab-runtime-proxy-token": proxy_token})
    return urllib.parse.urlunparse(
        (scheme, parsed.netloc, f"{path}/api/kernels/{kernel_id}/channels", "", query, "")
    )


def _build_jupyter_msg(msg_type: str, content: dict[str, Any], session_id: str) -> str:
    msg = {
        "header": {
            "msg_id": str(uuid.uuid4()),
            "username": "colab-ci",
            "session": session_id,
            "date": _now_iso(),
            "msg_type": msg_type,
            "version": "5.3",
        },
        "parent_header": {},
        "metadata": {},
        "content": content,
        "buffers": [],
    }
    return json.dumps(msg)


def _is_token_expiring(connection_info: dict[str, Any], skew_seconds: int = 120) -> bool:
    expire_time = connection_info.get("expireTime")
    if not expire_time:
        return False
    expiry = _parse_rfc3339(expire_time)
    remaining = (expiry - dt.datetime.now(dt.timezone.utc)).total_seconds()
    return remaining <= skew_seconds


def _build_upload_tarball(paths: list[str]) -> bytes:
    """Pack repo-relative files/directories into a gzipped tarball in memory."""
    buf = io.BytesIO()
    seen: set[str] = set()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for raw in paths:
            p = Path(raw)
            if not p.exists():
                raise FileNotFoundError(f"Upload path does not exist: {raw}")
            arcname = p.as_posix().lstrip("./")
            if arcname in seen:
                continue
            seen.add(arcname)
            tf.add(p, arcname=arcname)
    return buf.getvalue()


def _contents_put_bytes(
    base_url: str,
    proxy_token: str,
    remote_rel_path: str,
    data: bytes,
) -> None:
    """Upload raw bytes to Jupyter Contents API `/api/contents/<remote_rel_path>`."""
    encoded_path = urllib.parse.quote(remote_rel_path.lstrip("/"), safe="/")
    resp = requests.put(
        f"{base_url}/api/contents/{encoded_path}",
        headers={
            "X-Colab-Runtime-Proxy-Token": proxy_token,
            "Content-Type": "application/json",
        },
        json={
            "type": "file",
            "format": "base64",
            "content": base64.b64encode(data).decode("ascii"),
        },
        timeout=120,
    )
    if resp.status_code >= 400:
        raise ColabApiError(
            f"Contents PUT {remote_rel_path} failed (HTTP {resp.status_code}): {resp.text}"
        )


def _contents_get_bytes(
    base_url: str,
    proxy_token: str,
    remote_rel_path: str,
) -> bytes | None:
    """Download raw bytes from Jupyter Contents API; returns None on 404."""
    encoded_path = urllib.parse.quote(remote_rel_path.lstrip("/"), safe="/")
    resp = requests.get(
        f"{base_url}/api/contents/{encoded_path}",
        headers={"X-Colab-Runtime-Proxy-Token": proxy_token},
        params={"type": "file", "format": "base64", "content": "1"},
        timeout=120,
    )
    if resp.status_code == 404:
        return None
    if resp.status_code >= 400:
        raise ColabApiError(
            f"Contents GET {remote_rel_path} failed (HTTP {resp.status_code}): {resp.text}"
        )
    payload = resp.json()
    content = payload.get("content") or ""
    if payload.get("format") == "base64":
        return base64.b64decode(content)
    return content.encode("utf-8")


def _contents_delete(base_url: str, proxy_token: str, remote_rel_path: str) -> None:
    encoded_path = urllib.parse.quote(remote_rel_path.lstrip("/"), safe="/")
    requests.delete(
        f"{base_url}/api/contents/{encoded_path}",
        headers={"X-Colab-Runtime-Proxy-Token": proxy_token},
        timeout=30,
    )


def _upload_bundle_code(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    paths: list[str],
    remote_workdir: str,
) -> tuple[dict[str, Any], str]:
    """Upload tarball chunks via `/api/contents` and return kernel extraction code."""
    conn = runtime.get("connectionInfo") or {}
    if _is_token_expiring(conn):
        runtime = colab.get_runtime(runtime_name)
        conn = runtime.get("connectionInfo") or {}
    base_url = conn["url"].rstrip("/")
    proxy_token = conn["token"]

    data = _build_upload_tarball(paths)
    size_mb = len(data) / (1024 * 1024)
    job_tag = f"res_bundle_{uuid.uuid4().hex[:8]}"
    chunk_names: list[str] = []

    print(
        f"[colab] Uploading bundle ({size_mb:.2f} MiB) from {len(paths)} path(s)...",
        flush=True,
    )
    for idx, offset in enumerate(range(0, len(data), CONTENTS_CHUNK_BYTES)):
        conn = runtime.get("connectionInfo") or {}
        if _is_token_expiring(conn):
            runtime = colab.get_runtime(runtime_name)
            conn = runtime.get("connectionInfo") or {}
            proxy_token = conn["token"]
        chunk = data[offset : offset + CONTENTS_CHUNK_BYTES]
        cname = f"{job_tag}.part{idx:04d}"
        _contents_put_bytes(base_url, proxy_token, cname, chunk)
        chunk_names.append(cname)

    extract_code = (
        "import os, pathlib, tarfile\n"
        f"_workdir = pathlib.Path({remote_workdir!r})\n"
        "_workdir.mkdir(parents=True, exist_ok=True)\n"
        "os.chdir(_workdir)\n"
        "_cwd_candidates = [pathlib.Path('/content'), pathlib.Path.cwd()]\n"
        f"_parts = {chunk_names!r}\n"
        "_bundle = _workdir / '_upload_bundle.tar.gz'\n"
        "with _bundle.open('wb') as _out:\n"
        "    for _p in _parts:\n"
        "        _found = None\n"
        "        for _base in _cwd_candidates:\n"
        "            _cand = _base / _p\n"
        "            if _cand.exists():\n"
        "                _found = _cand\n"
        "                break\n"
        "        if _found is None:\n"
        "            _found = pathlib.Path(_p)\n"
        "        if not _found.exists():\n"
        "            raise FileNotFoundError(f'Uploaded chunk not found: {_p}')\n"
        "        _out.write(_found.read_bytes())\n"
        "        _found.unlink(missing_ok=True)\n"
        "with tarfile.open(_bundle, 'r:gz') as _tf:\n"
        "    _tf.extractall(_workdir)\n"
        "_bundle.unlink(missing_ok=True)\n"
        "print(f'[colab] Extracted bundle into {_workdir}', flush=True)\n"
    )
    return runtime, extract_code


def _build_pack_dir_code(remote_dir: str, archive_prefix: str) -> str:
    """Kernel snippet to tar + chunk a remote directory into `/content/` for pull-back."""
    return (
        "import json, pathlib, tarfile\n"
        f"_src = pathlib.Path({remote_dir!r})\n"
        f"_prefix = {archive_prefix!r}\n"
        f"_chunk_bytes = {CONTENTS_CHUNK_BYTES}\n"
        "_content_root = pathlib.Path('/content')\n"
        "_manifest = {'exists': _src.exists(), 'chunks': []}\n"
        "if _src.exists() and any(_src.iterdir()):\n"
        "    _archive = _content_root / f'{_prefix}.tar.gz'\n"
        "    with tarfile.open(_archive, 'w:gz') as _tf:\n"
        "        _tf.add(_src, arcname='.')\n"
        "    _raw = _archive.read_bytes()\n"
        "    _manifest['total_bytes'] = len(_raw)\n"
        "    for _i, _off in enumerate(range(0, len(_raw), _chunk_bytes)):\n"
        "        _cname = f'{_prefix}.part{_i:04d}'\n"
        "        (_content_root / _cname).write_bytes(_raw[_off:_off + _chunk_bytes])\n"
        "        _manifest['chunks'].append(_cname)\n"
        "    _archive.unlink(missing_ok=True)\n"
        "(_content_root / f'{_prefix}.manifest.json').write_text(json.dumps(_manifest), encoding='utf-8')\n"
        "print(f'[colab] Packed {_src} -> {len(_manifest[\"chunks\"])} chunk(s)', flush=True)\n"
    )


def _pull_packed_dir(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    archive_prefix: str,
    local_dest: Path,
) -> tuple[dict[str, Any], bool]:
    """Download chunked tarball created by `_build_pack_dir_code` and extract locally."""
    conn = runtime.get("connectionInfo") or {}
    if _is_token_expiring(conn):
        runtime = colab.get_runtime(runtime_name)
        conn = runtime.get("connectionInfo") or {}
    base_url = conn["url"].rstrip("/")
    proxy_token = conn["token"]

    manifest_rel = f"{archive_prefix}.manifest.json"
    manifest_bytes = _contents_get_bytes(base_url, proxy_token, manifest_rel)
    if manifest_bytes is None:
        return runtime, False

    manifest = json.loads(manifest_bytes.decode("utf-8"))
    chunks: list[str] = manifest.get("chunks") or []
    _contents_delete(base_url, proxy_token, manifest_rel)
    if not chunks:
        return runtime, False

    raw = bytearray()
    for cname in chunks:
        conn = runtime.get("connectionInfo") or {}
        if _is_token_expiring(conn):
            runtime = colab.get_runtime(runtime_name)
            conn = runtime.get("connectionInfo") or {}
            proxy_token = conn["token"]
        part = _contents_get_bytes(base_url, proxy_token, cname)
        if part is None:
            raise ColabApiError(f"Expected remote output chunk missing: {cname}")
        raw.extend(part)
        _contents_delete(base_url, proxy_token, cname)

    local_dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(bytes(raw)), mode="r:gz") as tf:
        tf.extractall(local_dest)
    size_mb = len(raw) / (1024 * 1024)
    print(f"[colab] Pulled {local_dest} ({size_mb:.2f} MiB)", flush=True)
    return runtime, True


def execute_code_blocks(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    code_blocks: list[str],
    *,
    timeout_seconds: int,
    log_fp: Any,
    post_pull_targets: list[tuple[str, Path]] | None = None,
) -> list[dict[str, Any]]:
    """Execute one or more code blocks sequentially on a Colab Jupyter kernel."""
    import websocket  # Imported lazily so --list-specs/--cleanup-only do not require it.

    conn = runtime.get("connectionInfo") or {}
    base_url = conn.get("url", "").rstrip("/")
    proxy_token = conn.get("token", "")
    if not base_url or not proxy_token:
        runtime = colab.get_runtime(runtime_name)
        conn = runtime.get("connectionInfo") or {}
        base_url = conn.get("url", "").rstrip("/")
        proxy_token = conn.get("token", "")
    if not base_url or not proxy_token:
        raise ColabApiError(
            f"Runtime {runtime_name} did not return connectionInfo.url and connectionInfo.token."
        )

    def _jupyter_headers() -> dict[str, str]:
        return {
            "X-Colab-Runtime-Proxy-Token": proxy_token,
            "Content-Type": "application/json",
        }

    start_resp = requests.post(
        f"{base_url}/api/kernels",
        headers=_jupyter_headers(),
        json={"name": "python3"},
        timeout=60,
    )
    if start_resp.status_code >= 400:
        raise ColabApiError(
            f"Failed to start Jupyter kernel (HTTP {start_resp.status_code}): {start_resp.text}"
        )
    kernel_id = start_resp.json()["id"]
    print(f"[jupyter] Started kernel {kernel_id} on {runtime_name}", flush=True)

    session_id = str(uuid.uuid4())
    results: list[dict[str, Any]] = []
    ws = None
    deadline = time.monotonic() + timeout_seconds

    def _run_one(code: str, idx_label: str) -> dict[str, Any]:
        nonlocal runtime, conn, proxy_token, ws
        if _is_token_expiring(conn):
            print("[colab] Refreshing runtime proxy token...", flush=True)
            runtime = colab.get_runtime(runtime_name)
            conn = runtime.get("connectionInfo") or {}
            proxy_token = conn.get("token", proxy_token)
            if ws is not None:
                ws.close()
            ws = websocket.create_connection(
                _jupyter_ws_url(base_url, kernel_id, proxy_token),
                header=[f"X-Colab-Runtime-Proxy-Token: {proxy_token}"],
                timeout=30,
            )

        payload_str = _build_jupyter_msg(
            "execute_request",
            {
                "code": code,
                "silent": False,
                "store_history": True,
                "user_expressions": {},
                "allow_stdin": False,
                "stop_on_error": True,
            },
            session_id,
        )
        parent_msg_id = json.loads(payload_str)["header"]["msg_id"]
        ws.send(payload_str)

        outputs: list[dict[str, Any]] = []
        had_error = False
        reply_received = False
        idle_received = False

        while not (reply_received and idle_received):
            if time.monotonic() > deadline:
                raise TimeoutError(
                    f"Job exceeded timeout of {timeout_seconds}s while executing block {idx_label}."
                )
            try:
                raw = ws.recv()
            except websocket.WebSocketTimeoutException:
                continue
            if not raw:
                continue
            msg = json.loads(raw)
            if msg.get("parent_header", {}).get("msg_id") != parent_msg_id:
                continue

            mtype = msg.get("header", {}).get("msg_type")
            content = msg.get("content", {})

            if mtype == "stream":
                text = content.get("text", "")
                stream_name = content.get("name", "stdout")
                target = sys.stderr if stream_name == "stderr" else sys.stdout
                print(text, end="", file=target, flush=True)
                log_fp.write(text)
                log_fp.flush()
                outputs.append(
                    {"output_type": "stream", "name": stream_name, "text": text}
                )
            elif mtype in ("execute_result", "display_data"):
                data = content.get("data", {})
                text_plain = data.get("text/plain")
                if text_plain:
                    line = f"{text_plain}\n"
                    print(line, end="", flush=True)
                    log_fp.write(line)
                    log_fp.flush()
                outputs.append(
                    {
                        "output_type": mtype,
                        "data": data,
                        "metadata": content.get("metadata", {}),
                    }
                )
            elif mtype == "error":
                had_error = True
                tb = "\n".join(content.get("traceback", []))
                err_text = f"\n{tb}\n"
                print(err_text, end="", file=sys.stderr, flush=True)
                log_fp.write(err_text)
                log_fp.flush()
                outputs.append(
                    {
                        "output_type": "error",
                        "ename": content.get("ename", "Error"),
                        "evalue": content.get("evalue", ""),
                        "traceback": content.get("traceback", []),
                    }
                )
            elif mtype == "status" and content.get("execution_state") == "idle":
                idle_received = True
            elif mtype == "execute_reply":
                reply_received = True
                if content.get("status") == "error":
                    had_error = True

        return {"index": idx_label, "outputs": outputs, "error": had_error}

    try:
        ws_url = _jupyter_ws_url(base_url, kernel_id, proxy_token)
        ws = websocket.create_connection(
            ws_url,
            header=[f"X-Colab-Runtime-Proxy-Token: {proxy_token}"],
            timeout=30,
        )

        job_error: RuntimeError | None = None
        for idx, code in enumerate(code_blocks):
            res = _run_one(code, f"{idx + 1}/{len(code_blocks)}")
            results.append(res)
            if res["error"]:
                job_error = RuntimeError(
                    f"Remote execution failed in block {idx + 1} of {len(code_blocks)}."
                )
                break

        # Best-effort pull of colab-output/ and colab-artifacts/ even on partial failure.
        if post_pull_targets:
            for remote_dir, local_dest in post_pull_targets:
                prefix = f"res_pull_{uuid.uuid4().hex[:8]}"
                try:
                    pack_res = _run_one(
                        _build_pack_dir_code(remote_dir, prefix),
                        f"pull:{remote_dir}",
                    )
                    if not pack_res["error"]:
                        runtime, _ = _pull_packed_dir(
                            colab, runtime_name, runtime, prefix, local_dest
                        )
                except Exception as pull_exc:
                    print(
                        f"[colab] Warning: failed to pull {remote_dir}: {pull_exc}",
                        file=sys.stderr,
                        flush=True,
                    )

        if job_error is not None:
            raise job_error
    finally:
        if ws is not None:
            try:
                ws.close()
            except Exception:
                pass
        try:
            requests.delete(
                f"{base_url}/api/kernels/{kernel_id}",
                headers=_jupyter_headers(),
                timeout=30,
            )
            print(f"[jupyter] Shut down kernel {kernel_id}", flush=True)
        except Exception as exc:
            print(
                f"[jupyter] Warning: failed to shut down kernel {kernel_id}: {exc}",
                file=sys.stderr,
                flush=True,
            )

    return results


def _wrap_python_script(script_path: Path, script_args: str, remote_workdir: str) -> str:
    """Wrap a local .py script so it runs cleanly inside a remote Colab kernel."""
    source = script_path.read_text(encoding="utf-8")
    argv = [script_path.name] + (shlex.split(script_args) if script_args else [])
    return (
        "import os, runpy, sys, pathlib\n"
        f"_workdir = pathlib.Path({remote_workdir!r})\n"
        "_workdir.mkdir(parents=True, exist_ok=True)\n"
        "os.chdir(_workdir)\n"
        f"_script_text = {source!r}\n"
        f"_argv = {argv!r}\n"
        f"_tmp_script = _workdir / {script_path.name!r}\n"
        "_tmp_script.write_text(_script_text, encoding='utf-8')\n"
        "sys.argv = _argv\n"
        "runpy.run_path(str(_tmp_script), run_name='__main__')\n"
    )


def _read_env_credentials() -> tuple[str, str, str, str | None]:
    client_id = os.environ.get("COLAB_CLIENT_ID", "").strip()
    client_secret = os.environ.get("COLAB_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("COLAB_REFRESH_TOKEN", "").strip()
    quota_project = os.environ.get("COLAB_QUOTA_PROJECT", "").strip() or None

    missing = [
        name
        for name, val in (
            ("COLAB_CLIENT_ID", client_id),
            ("COLAB_CLIENT_SECRET", client_secret),
            ("COLAB_REFRESH_TOKEN", refresh_token),
        )
        if not val
    ]
    if missing:
        raise SystemExit(
            f"Missing required environment variables: {', '.join(missing)}. "
            "See docs/resonance/colab-gpu-workflow.md."
        )
    return client_id, client_secret, refresh_token, quota_project


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Provision a Google Colab runtime and execute a Python script or notebook."
    )
    parser.add_argument("--script", help="Path to .py script or .ipynb notebook")
    parser.add_argument(
        "--variant",
        default="VARIANT_GPU",
        choices=["VARIANT_CPU", "VARIANT_GPU", "VARIANT_TPU"],
    )
    parser.add_argument("--accelerator", default="T4", help="e.g. T4, L4, A100, NONE")
    parser.add_argument(
        "--shape",
        default="SHAPE_STANDARD",
        choices=["SHAPE_STANDARD", "SHAPE_HIGHMEM"],
    )
    parser.add_argument(
        "--fallback-specs",
        default="",
        help="Optional comma-separated VARIANT:ACCELERATOR:SHAPE fallbacks on NO_RUNTIMES",
    )
    parser.add_argument("--args", default="", help="Optional CLI args for .py script")
    parser.add_argument("--runtime-version", default="", help="Optional image version")
    parser.add_argument("--timeout-minutes", type=int, default=60)
    parser.add_argument(
        "--upload-paths",
        default="",
        help="Optional space-separated repo-relative files/dirs to upload into remote workdir",
    )
    parser.add_argument(
        "--remote-workdir",
        default=DEFAULT_REMOTE_WORKDIR,
        help="Working directory on the Colab runtime",
    )
    parser.add_argument(
        "--output-dir",
        default="colab-output",
        help="Local directory to write execution logs, metadata, and pulled metrics/summaries",
    )
    parser.add_argument(
        "--artifacts-dir",
        default="colab-artifacts",
        help="Local directory to pull large trained model artifacts (ONNX/tokenizers)",
    )
    parser.add_argument(
        "--reuse-runtime-id",
        default="",
        help="Reuse an existing RFC-1034 runtime ID instead of creating/deleting one",
    )
    parser.add_argument(
        "--keep-runtime",
        action="store_true",
        help="Keep the newly created runtime alive after the job finishes",
    )
    parser.add_argument(
        "--state-file",
        default="",
        help="File to store created runtime resource name for CI cleanup safety net",
    )
    parser.add_argument(
        "--list-specs",
        action="store_true",
        help="List eligible Colab runtime specs for this account and exit",
    )
    parser.add_argument(
        "--cleanup-only",
        action="store_true",
        help="Delete the runtime recorded in --state-file and exit",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    client_id, client_secret, refresh_token, quota_project = _read_env_credentials()
    access_token = exchange_refresh_token(client_id, client_secret, refresh_token)
    colab = ColabClient(access_token=access_token, quota_project=quota_project)

    if args.cleanup_only:
        if not args.state_file:
            print("No --state-file provided for --cleanup-only.", file=sys.stderr)
            return 1
        state_path = Path(args.state_file)
        if not state_path.exists():
            print("[colab] No state file found; nothing to delete.")
            return 0
        runtime_name = state_path.read_text(encoding="utf-8").strip()
        if not runtime_name:
            print("[colab] State file empty; nothing to delete.")
            return 0
        print(f"[colab] Cleanup deleting {runtime_name} (allowMissing=true)...", flush=True)
        colab.delete_runtime(runtime_name, allow_missing=True)
        state_path.unlink(missing_ok=True)
        return 0

    if args.list_specs:
        specs = colab.list_runtime_specs()
        print(json.dumps(specs, indent=2))
        return 0

    if not args.script:
        raise SystemExit("--script is required unless using --list-specs or --cleanup-only.")

    script_path = Path(args.script)
    if not script_path.exists():
        raise SystemExit(f"Target script/notebook not found: {script_path}")

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    artifacts_dir = Path(args.artifacts_dir)
    log_path = output_dir / "execution.log"
    meta_path = output_dir / "run_metadata.json"
    state_path = Path(args.state_file) if args.state_file else None
    upload_paths = shlex.split(args.upload_paths) if args.upload_paths.strip() else []
    fallback_specs = _parse_fallback_specs(args.fallback_specs) if args.fallback_specs.strip() else []

    def _log_line(msg: str, *, err: bool = False) -> None:
        stream = sys.stderr if err else sys.stdout
        print(msg, file=stream, flush=True)
        with log_path.open("a", encoding="utf-8") as lf:
            lf.write(msg + "\n")

    metadata: dict[str, Any] = {
        "started_at": _now_iso(),
        "script": str(script_path),
        "upload_paths": upload_paths,
        "variant": args.variant,
        "accelerator": args.accelerator,
        "shape": args.shape,
        "fallback_specs": [f"{v}:{a}:{s}" for v, a, s in fallback_specs],
        "allocation_attempts": [],
        "reused_runtime": bool(args.reuse_runtime_id),
        "status": "starting",
    }

    created_runtime_name: str | None = None
    should_delete = False

    try:
        if args.reuse_runtime_id:
            runtime_name = f"runtimes/{args.reuse_runtime_id}"
            _log_line(f"[colab] Fetching existing runtime {runtime_name}...")
            runtime = colab.get_runtime(runtime_name)
        else:
            specs = colab.list_runtime_specs()
            eligible_keys = {
                (
                    s.get("key", {}).get("variant"),
                    s.get("key", {}).get("accelerator"),
                    s.get("key", {}).get("shape"),
                )
                for s in specs
                if s.get("eligible", False)
            }
            candidates: list[tuple[str, str, str]] = []
            for spec in [(args.variant, args.accelerator, args.shape), *fallback_specs]:
                if spec in candidates:
                    continue
                if spec in eligible_keys:
                    candidates.append(spec)
                else:
                    _log_line(
                        f"[colab] Skipping ineligible spec {spec[0]} / {spec[1]} / {spec[2]}"
                    )
            if not candidates:
                raise ColabApiError(
                    f"Requested spec ({args.variant}, {args.accelerator}, {args.shape}) "
                    f"is not eligible for this account (and no eligible fallbacks). "
                    f"Available specs: {json.dumps(specs)}"
                )

            runtime = None
            runtime_name = ""
            last_exc: Exception | None = None
            for idx, (cand_variant, cand_accel, cand_shape) in enumerate(candidates):
                max_attempts = 2 if idx == 0 else 1
                for attempt in range(1, max_attempts + 1):
                    runtime_id = f"res-{uuid.uuid4().hex[:12]}"
                    candidate_name = f"runtimes/{runtime_id}"
                    if state_path:
                        state_path.write_text(candidate_name, encoding="utf-8")
                    _log_line(
                        f"[colab] Creating runtime {candidate_name} "
                        f"({cand_variant}, {cand_accel}, {cand_shape}) "
                        f"[attempt {attempt}/{max_attempts}]..."
                    )
                    try:
                        runtime = colab.create_runtime(
                            variant=cand_variant,
                            accelerator=cand_accel,
                            shape=cand_shape,
                            runtime_id=runtime_id,
                            version=args.runtime_version or None,
                        )
                        runtime_name = runtime.get("name", candidate_name)
                        created_runtime_name = runtime_name
                        if state_path:
                            state_path.write_text(created_runtime_name, encoding="utf-8")
                        should_delete = not args.keep_runtime
                        metadata["actual_variant"] = cand_variant
                        metadata["actual_accelerator"] = cand_accel
                        metadata["actual_shape"] = cand_shape
                        metadata["allocation_attempts"].append(
                            {
                                "variant": cand_variant,
                                "accelerator": cand_accel,
                                "shape": cand_shape,
                                "attempt": attempt,
                                "status": "succeeded",
                            }
                        )
                        break
                    except Exception as alloc_exc:
                        last_exc = alloc_exc
                        if state_path:
                            state_path.unlink(missing_ok=True)
                        metadata["allocation_attempts"].append(
                            {
                                "variant": cand_variant,
                                "accelerator": cand_accel,
                                "shape": cand_shape,
                                "attempt": attempt,
                                "status": "failed",
                                "error": str(alloc_exc),
                            }
                        )
                        _log_line(
                            f"[colab] Allocation failed for {cand_variant} / {cand_accel} / {cand_shape} "
                            f"(attempt {attempt}/{max_attempts}): {alloc_exc}",
                            err=True,
                        )
                        if not _is_no_runtimes_error(alloc_exc):
                            raise
                        if attempt < max_attempts:
                            _log_line("[colab] Waiting 15s before retrying allocation...")
                            time.sleep(15)
                if runtime is not None:
                    break

            if runtime is None:
                assert last_exc is not None
                raise last_exc

        metadata["runtime_name"] = runtime_name
        _log_line(f"[colab] Runtime ready: {runtime_name}")

        code_blocks: list[str] = []
        if upload_paths:
            runtime, extract_code = _upload_bundle_code(
                colab, runtime_name, runtime, upload_paths, args.remote_workdir
            )
            code_blocks.append(extract_code)

        notebook_data: dict[str, Any] | None = None
        if script_path.suffix.lower() == ".ipynb":
            notebook_data = json.loads(script_path.read_text(encoding="utf-8"))
            code_cells = [
                cell
                for cell in notebook_data.get("cells", [])
                if cell.get("cell_type") == "code"
            ]
            code_blocks.extend("".join(cell.get("source", [])) for cell in code_cells)
        else:
            code_blocks.append(
                _wrap_python_script(script_path, args.args, args.remote_workdir)
            )

        pull_targets = [
            (f"{args.remote_workdir.rstrip('/')}/colab-output", output_dir),
            (f"{args.remote_workdir.rstrip('/')}/colab-artifacts", artifacts_dir),
        ]

        with log_path.open("a", encoding="utf-8") as log_fp:
            results = execute_code_blocks(
                colab,
                runtime_name,
                runtime,
                code_blocks,
                timeout_seconds=args.timeout_minutes * 60,
                log_fp=log_fp,
                post_pull_targets=pull_targets,
            )

        if notebook_data is not None:
            offset = 1 if upload_paths else 0
            code_idx = 0
            for cell in notebook_data.get("cells", []):
                if cell.get("cell_type") == "code":
                    cell["outputs"] = results[offset + code_idx]["outputs"]
                    code_idx += 1
            exec_nb_path = output_dir / f"executed_{script_path.name}"
            exec_nb_path.write_text(json.dumps(notebook_data, indent=2), encoding="utf-8")
            metadata["executed_notebook"] = str(exec_nb_path)

        metadata["status"] = "succeeded"
        metadata["finished_at"] = _now_iso()
        meta_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
        return 0

    except Exception as exc:
        metadata["status"] = "failed"
        metadata["error"] = str(exc)
        metadata["finished_at"] = _now_iso()
        meta_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
        _log_line(f"[colab] ERROR: {exc}", err=True)
        return 1

    finally:
        if should_delete and created_runtime_name:
            try:
                _log_line(f"[colab] Deleting runtime {created_runtime_name}...")
                colab.delete_runtime(created_runtime_name, allow_missing=True)
                if state_path:
                    state_path.unlink(missing_ok=True)
            except Exception as del_exc:
                _log_line(
                    f"[colab] Warning: failed to delete runtime {created_runtime_name}: {del_exc}",
                    err=True,
                )


if __name__ == "__main__":
    raise SystemExit(main())
