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

For `.py` scripts, all heavy I/O runs purely over stateless HTTP `/api/contents`:
  1. Upload bundle chunks, target script, and `_res_bootstrap_<tag>.py` via HTTP PUT.
  2. Trigger `_res_bootstrap_<tag>.py` detached via a 1-second fire-and-forget
     Jupyter kernel call (`subprocess.Popen(..., start_new_session=True)`).
  3. Poll `<tag>.status.json` and stream `<tag>.log` via HTTP GET.
  4. Download packed `colab-output/` and `colab-artifacts/` chunks via HTTP GET.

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
from typing import Any, Callable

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
        log_fn: Callable[[str], None] | None = None,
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
        return self.wait_for_operation(
            op, timeout_seconds=poll_timeout_seconds, log_fn=log_fn
        )

    def wait_for_operation(
        self,
        operation: dict[str, Any],
        *,
        timeout_seconds: int = 600,
        log_fn: Callable[[str], None] | None = None,
    ) -> dict[str, Any]:
        emit = log_fn or (lambda m: print(m, flush=True))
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
            emit(f"[colab] Waiting for operation {op_name}...")
            time.sleep(sleep_s)
            sleep_s = min(sleep_s * 1.5, 15.0)

        raise TimeoutError(
            f"Timed out after {timeout_seconds}s waiting for operation {op_name}."
        )


def _jupyter_ws_url(
    base_url: str,
    kernel_id: str,
    proxy_token: str,
    session_id: str = "",
) -> str:
    parsed = urllib.parse.urlparse(base_url)
    scheme = "wss" if parsed.scheme == "https" else "ws"
    path = parsed.path.rstrip("/")
    query_params: dict[str, str] = {"colab-runtime-proxy-token": proxy_token}
    if session_id:
        query_params["session_id"] = session_id
    query = urllib.parse.urlencode(query_params)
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


def _is_token_expiring(connection_info: dict[str, Any], skew_seconds: int = 180) -> bool:
    expire_time = connection_info.get("expireTime")
    if not expire_time:
        return False
    expiry = _parse_rfc3339(expire_time)
    remaining = (expiry - dt.datetime.now(dt.timezone.utc)).total_seconds()
    return remaining <= skew_seconds


def _refresh_conn(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    *,
    force: bool = False,
    log_fn: Callable[[str], None] | None = None,
) -> tuple[dict[str, Any], str, str]:
    conn = runtime.get("connectionInfo") or {}
    if force or _is_token_expiring(conn) or not conn.get("url") or not conn.get("token"):
        if log_fn:
            log_fn("[colab] Refreshing runtime proxy token...")
        runtime = colab.get_runtime(runtime_name)
        conn = runtime.get("connectionInfo") or {}
    base_url = conn.get("url", "").rstrip("/")
    proxy_token = conn.get("token", "")
    if not base_url or not proxy_token:
        raise ColabApiError(
            f"Runtime {runtime_name} did not return connectionInfo.url and connectionInfo.token."
        )
    return runtime, base_url, proxy_token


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


def _upload_bundle_chunks(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    paths: list[str],
    log_fn: Callable[[str], None],
) -> tuple[dict[str, Any], list[str]]:
    """Upload tarball chunks purely over HTTP `PUT /api/contents`."""
    if not paths:
        return runtime, []
    runtime, base_url, proxy_token = _refresh_conn(
        colab, runtime_name, runtime, log_fn=log_fn
    )
    data = _build_upload_tarball(paths)
    size_mb = len(data) / (1024 * 1024)
    total_chunks = max(1, (len(data) + CONTENTS_CHUNK_BYTES - 1) // CONTENTS_CHUNK_BYTES)
    bundle_tag = f"res_bundle_{uuid.uuid4().hex[:8]}"
    chunk_names: list[str] = []

    log_fn(
        f"[colab] Uploading bundle ({size_mb:.2f} MiB, {total_chunks} chunk(s)) "
        f"from {len(paths)} path(s)..."
    )
    for idx, offset in enumerate(range(0, len(data), CONTENTS_CHUNK_BYTES)):
        runtime, base_url, proxy_token = _refresh_conn(
            colab, runtime_name, runtime, log_fn=log_fn
        )
        chunk = data[offset : offset + CONTENTS_CHUNK_BYTES]
        cname = f"{bundle_tag}.part{idx:04d}"
        _contents_put_bytes(base_url, proxy_token, cname, chunk)
        chunk_names.append(cname)
        log_fn(f"[colab] Uploaded chunk {idx + 1}/{total_chunks} ({cname})")

    return runtime, chunk_names


def _pull_packed_dir(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    archive_prefix: str,
    local_dest: Path,
    log_fn: Callable[[str], None],
) -> tuple[dict[str, Any], bool]:
    """Download chunked tarball created by bootstrap purely over HTTP."""
    runtime, base_url, proxy_token = _refresh_conn(
        colab, runtime_name, runtime, log_fn=log_fn
    )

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
        runtime, base_url, proxy_token = _refresh_conn(
            colab, runtime_name, runtime, log_fn=log_fn
        )
        part = _contents_get_bytes(base_url, proxy_token, cname)
        if part is None:
            raise ColabApiError(f"Expected remote output chunk missing: {cname}")
        raw.extend(part)
        _contents_delete(base_url, proxy_token, cname)

    local_dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(bytes(raw)), mode="r:gz") as tf:
        tf.extractall(local_dest)
    size_mb = len(raw) / (1024 * 1024)
    log_fn(f"[colab] Pulled {local_dest} ({size_mb:.2f} MiB)")
    return runtime, True


def _build_bootstrap_source(
    *,
    job_tag: str,
    remote_workdir: str,
    bundle_chunks: list[str],
    uploaded_script_name: str,
    target_script_name: str,
    argv_tail: list[str],
    out_prefix: str,
    art_prefix: str,
) -> str:
    """Self-contained bootstrap script using its own directory (Jupyter root_dir)."""
    return (
        "import datetime, json, os, pathlib, shutil, subprocess, sys, tarfile, traceback\n"
        "_CONTENT = pathlib.Path(__file__).resolve().parent\n"
        f"_WORKDIR = pathlib.Path({remote_workdir!r})\n"
        f"_STATUS = _CONTENT / {f'{job_tag}.status.json'!r}\n"
        f"_LOG = _CONTENT / {f'{job_tag}.log'!r}\n"
        f"_CHUNKS = {bundle_chunks!r}\n"
        f"_UPLOADED_SCRIPT = _CONTENT / {uploaded_script_name!r}\n"
        f"_TARGET_SCRIPT = _WORKDIR / {target_script_name!r}\n"
        f"_ARGV_TAIL = {argv_tail!r}\n"
        f"_OUT_PREFIX = {out_prefix!r}\n"
        f"_ART_PREFIX = {art_prefix!r}\n"
        f"_CHUNK_BYTES = {CONTENTS_CHUNK_BYTES}\n"
        "def _now(): return datetime.datetime.now(datetime.timezone.utc).isoformat()\n"
        "def _write_status(payload):\n"
        "    tmp = _STATUS.with_suffix('.tmp')\n"
        "    tmp.write_text(json.dumps(payload), encoding='utf-8')\n"
        "    tmp.replace(_STATUS)\n"
        "def _pack(src_dir, prefix, lf):\n"
        "    manifest = {'exists': src_dir.exists(), 'chunks': []}\n"
        "    if src_dir.exists() and any(src_dir.iterdir()):\n"
        "        arc = _CONTENT / f'{prefix}.tar.gz'\n"
        "        with tarfile.open(arc, 'w:gz') as tf:\n"
        "            tf.add(src_dir, arcname='.')\n"
        "        raw = arc.read_bytes()\n"
        "        manifest['total_bytes'] = len(raw)\n"
        "        for i, off in enumerate(range(0, len(raw), _CHUNK_BYTES)):\n"
        "            cname = f'{prefix}.part{i:04d}'\n"
        "            (_CONTENT / cname).write_bytes(raw[off:off + _CHUNK_BYTES])\n"
        "            manifest['chunks'].append(cname)\n"
        "        arc.unlink(missing_ok=True)\n"
        "    (_CONTENT / f'{prefix}.manifest.json').write_text(json.dumps(manifest), encoding='utf-8')\n"
        "    lf.write(f'[bootstrap] Packed {src_dir} -> {len(manifest[\"chunks\"])} chunk(s)\\n')\n"
        "    lf.flush()\n"
        "_started = _now()\n"
        "_rc = 1\n"
        "_err = None\n"
        "_write_status({'state': 'running', 'stage': 'starting', 'root': str(_CONTENT), 'started_at': _started})\n"
        "with _LOG.open('w', encoding='utf-8', buffering=1) as _lf:\n"
        "    try:\n"
        "        _lf.write(f'[bootstrap] Root dir: {_CONTENT} | Workdir: {_WORKDIR}\\n')\n"
        "        _WORKDIR.mkdir(parents=True, exist_ok=True)\n"
        "        if _CHUNKS:\n"
        "            _write_status({'state': 'running', 'stage': 'unpacking', 'started_at': _started})\n"
        "            _lf.write(f'[bootstrap] Unpacking {len(_CHUNKS)} bundle chunk(s) into {_WORKDIR}...\\n')\n"
        "            _bundle = _WORKDIR / '_upload_bundle.tar.gz'\n"
        "            with _bundle.open('wb') as _bout:\n"
        "                for _p in _CHUNKS:\n"
        "                    _cand = _CONTENT / _p\n"
        "                    if not _cand.exists():\n"
        "                        raise FileNotFoundError(f'Bundle chunk missing in {_CONTENT}: {_p}')\n"
        "                    _bout.write(_cand.read_bytes())\n"
        "                    _cand.unlink(missing_ok=True)\n"
        "            with tarfile.open(_bundle, 'r:gz') as _tf:\n"
        "                _tf.extractall(_WORKDIR)\n"
        "            _bundle.unlink(missing_ok=True)\n"
        "            _lf.write('[bootstrap] Bundle unpacked successfully.\\n')\n"
        "        if _UPLOADED_SCRIPT.exists():\n"
        "            shutil.copy2(_UPLOADED_SCRIPT, _TARGET_SCRIPT)\n"
        "            _UPLOADED_SCRIPT.unlink(missing_ok=True)\n"
        "        _write_status({'state': 'running', 'stage': 'training', 'started_at': _started})\n"
        "        _cmd = [sys.executable, '-u', str(_TARGET_SCRIPT), *_ARGV_TAIL]\n"
        "        _lf.write(f'[bootstrap] Running: {_cmd}\\n')\n"
        "        _lf.flush()\n"
        "        _env = os.environ.copy()\n"
        "        _env['PYTHONUNBUFFERED'] = '1'\n"
        "        _rc = subprocess.call(_cmd, cwd=str(_WORKDIR), env=_env, stdout=_lf, stderr=subprocess.STDOUT)\n"
        "        _lf.write(f'[bootstrap] Target script exited with code {_rc}.\\n')\n"
        "    except Exception as _exc:\n"
        "        _err = f'{type(_exc).__name__}: {_exc}'\n"
        "        _lf.write(traceback.format_exc() + '\\n')\n"
        "    finally:\n"
        "        try:\n"
        "            _pack(_WORKDIR / 'colab-output', _OUT_PREFIX, _lf)\n"
        "            _pack(_WORKDIR / 'colab-artifacts', _ART_PREFIX, _lf)\n"
        "        except Exception:\n"
        "            _lf.write(traceback.format_exc() + '\\n')\n"
        "        _write_status({\n"
        "            'state': 'done',\n"
        "            'returncode': _rc,\n"
        "            'error': _err,\n"
        "            'started_at': _started,\n"
        "            'finished_at': _now(),\n"
        "            'output_prefix': _OUT_PREFIX,\n"
        "            'artifacts_prefix': _ART_PREFIX,\n"
        "        })\n"
    )


def _fire_and_forget_launch(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    bootstrap_rel_name: str,
    status_rel_name: str,
    log_fn: Callable[[str], None],
) -> dict[str, Any]:
    """Trigger detached bootstrap via a <1s kernel launch, verified over HTTP."""
    import websocket

    launch_code = (
        "import pathlib, subprocess, sys\n"
        f"_name = {bootstrap_rel_name!r}\n"
        "_cands = [pathlib.Path('/content') / _name, pathlib.Path.cwd() / _name, pathlib.Path('/') / _name]\n"
        "_bs = next((p for p in _cands if p.exists()), None)\n"
        "if _bs is None:\n"
        "    print(f'[colab] Bootstrap not found in {_cands}; cwd={pathlib.Path.cwd()}', flush=True)\n"
        "    raise FileNotFoundError(f'Bootstrap script not found: {_name}')\n"
        "p = subprocess.Popen(\n"
        "    [sys.executable, '-u', str(_bs)],\n"
        "    cwd=str(_bs.parent),\n"
        "    start_new_session=True,\n"
        "    stdin=subprocess.DEVNULL,\n"
        "    stdout=subprocess.DEVNULL,\n"
        "    stderr=subprocess.DEVNULL,\n"
        ")\n"
        "print(f'[colab] Bootstrap spawned pid={p.pid} from {_bs}', flush=True)\n"
    )

    last_err: Exception | None = None
    for attempt in range(1, 5):
        runtime, base_url, proxy_token = _refresh_conn(
            colab, runtime_name, runtime, force=(attempt > 1), log_fn=log_fn
        )
        headers = {
            "X-Colab-Runtime-Proxy-Token": proxy_token,
            "Content-Type": "application/json",
        }
        start_resp = requests.post(
            f"{base_url}/api/kernels",
            headers=headers,
            json={"name": "python3"},
            timeout=60,
        )
        if start_resp.status_code >= 400:
            raise ColabApiError(
                f"Failed to start Jupyter kernel (HTTP {start_resp.status_code}): {start_resp.text}"
            )
        kernel_id = start_resp.json()["id"]
        session_id = str(uuid.uuid4())
        log_fn(f"[jupyter] Started kernel {kernel_id} on {runtime_name} (launch attempt {attempt}/4)")

        ws = None
        try:
            ws_url = _jupyter_ws_url(base_url, kernel_id, proxy_token, session_id=session_id)
            ws = websocket.create_connection(
                ws_url,
                header=[f"X-Colab-Runtime-Proxy-Token: {proxy_token}"],
                suppress_origin=True,
                timeout=10,
            )
            payload_str = _build_jupyter_msg(
                "execute_request",
                {
                    "code": launch_code,
                    "silent": False,
                    "store_history": False,
                    "user_expressions": {},
                    "allow_stdin": False,
                    "stop_on_error": True,
                },
                session_id,
            )
            parent_msg_id = json.loads(payload_str)["header"]["msg_id"]
            ws.send(payload_str)

            # Drain WS messages briefly (up to 10s) so we log stdout/errors without blocking.
            drain_deadline = time.monotonic() + 10.0
            while time.monotonic() < drain_deadline:
                try:
                    raw = ws.recv()
                except Exception as rx_exc:
                    last_err = rx_exc
                    log_fn(f"[jupyter] WS drain ended ({type(rx_exc).__name__}): {rx_exc}")
                    break
                if not raw:
                    continue
                msg = json.loads(raw)
                if msg.get("parent_header", {}).get("msg_id") != parent_msg_id:
                    continue
                mtype = msg.get("header", {}).get("msg_type")
                content = msg.get("content", {})
                if mtype == "stream":
                    txt = (content.get("text") or "").strip()
                    if txt:
                        log_fn(txt)
                elif mtype == "error":
                    log_fn(
                        f"[jupyter] Launch error: {content.get('ename')}: {content.get('evalue')}",
                        err=True,
                    )
                    break
                elif mtype == "execute_reply":
                    log_fn(f"[jupyter] Launch execute_reply status={content.get('status')}")
                    break
        except Exception as ws_exc:
            last_err = ws_exc
            log_fn(f"[jupyter] WS launch attempt {attempt}/4 warning: {ws_exc}")
        finally:
            if ws is not None:
                try:
                    ws.close()
                except Exception:
                    pass

        # Confirm via stateless HTTP whether bootstrap created status.json.
        for check in range(1, 7):
            time.sleep(3)
            try:
                runtime, base_url, proxy_token = _refresh_conn(
                    colab, runtime_name, runtime, log_fn=log_fn
                )
                status_bytes = _contents_get_bytes(base_url, proxy_token, status_rel_name)
                if status_bytes is not None:
                    log_fn(
                        f"[colab] Confirmed detached bootstrap running ({status_rel_name})."
                    )
                    return runtime
            except Exception as chk_exc:
                log_fn(f"[colab] Status confirmation check {check}/6 warning: {chk_exc}")

        try:
            requests.delete(
                f"{base_url}/api/kernels/{kernel_id}",
                headers={"X-Colab-Runtime-Proxy-Token": proxy_token},
                timeout=15,
            )
        except Exception:
            pass

    raise ColabApiError(
        f"Failed to confirm detached bootstrap launch after 4 attempts. Last WS error: {last_err}"
    )


def _poll_detached_job(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    status_name: str,
    log_name: str,
    *,
    timeout_seconds: int,
    log_fn: Callable[[str], None],
    log_fp: Any,
) -> tuple[dict[str, Any], int, str | None]:
    """Poll remote detached job over stateless HTTP `/api/contents` until done."""
    deadline = time.monotonic() + timeout_seconds
    printed_len = 0
    poll_interval = 10.0
    last_heartbeat = time.monotonic()
    consecutive_errors = 0

    while time.monotonic() < deadline:
        try:
            runtime, base_url, proxy_token = _refresh_conn(
                colab, runtime_name, runtime, log_fn=log_fn
            )
            log_bytes = _contents_get_bytes(base_url, proxy_token, log_name)
            if log_bytes is not None and len(log_bytes) > printed_len:
                new_text = log_bytes[printed_len:].decode("utf-8", errors="replace")
                printed_len = len(log_bytes)
                print(new_text, end="", flush=True)
                log_fp.write(new_text)
                log_fp.flush()
                last_heartbeat = time.monotonic()

            status_bytes = _contents_get_bytes(base_url, proxy_token, status_name)
            if status_bytes is not None:
                status = json.loads(status_bytes.decode("utf-8"))
                if status.get("state") == "done":
                    final_log = _contents_get_bytes(base_url, proxy_token, log_name)
                    if final_log is not None and len(final_log) > printed_len:
                        tail_text = final_log[printed_len:].decode("utf-8", errors="replace")
                        print(tail_text, end="", flush=True)
                        log_fp.write(tail_text)
                        log_fp.flush()
                    rc = int(status.get("returncode", 1))
                    err = status.get("error")
                    log_fn(f"[colab] Detached job finished with returncode={rc}")
                    try:
                        _contents_delete(base_url, proxy_token, status_name)
                        _contents_delete(base_url, proxy_token, log_name)
                    except Exception:
                        pass
                    return runtime, rc, err

            consecutive_errors = 0
            if time.monotonic() - last_heartbeat >= 60.0:
                log_fn(f"[colab] Detached job still running (log bytes: {printed_len})...")
                last_heartbeat = time.monotonic()

        except Exception as poll_exc:
            consecutive_errors += 1
            log_fn(
                f"[colab] Warning: transient poll error ({consecutive_errors}/10): {poll_exc}"
            )
            if consecutive_errors >= 10:
                raise ColabApiError(
                    f"Polling detached job failed {consecutive_errors} times consecutively: {poll_exc}"
                ) from poll_exc
            try:
                runtime, _, _ = _refresh_conn(
                    colab, runtime_name, runtime, force=True, log_fn=log_fn
                )
            except Exception:
                pass

        time.sleep(poll_interval)

    raise TimeoutError(f"Detached job exceeded timeout of {timeout_seconds}s.")


def execute_notebook_blocks(
    colab: ColabClient,
    runtime_name: str,
    runtime: dict[str, Any],
    code_blocks: list[str],
    *,
    timeout_seconds: int,
    log_fp: Any,
    log_fn: Callable[[str], None],
) -> list[dict[str, Any]]:
    """Execute `.ipynb` code cells sequentially on a Colab Jupyter kernel."""
    import websocket

    runtime, base_url, proxy_token = _refresh_conn(
        colab, runtime_name, runtime, log_fn=log_fn
    )
    start_resp = requests.post(
        f"{base_url}/api/kernels",
        headers={
            "X-Colab-Runtime-Proxy-Token": proxy_token,
            "Content-Type": "application/json",
        },
        json={"name": "python3"},
        timeout=60,
    )
    if start_resp.status_code >= 400:
        raise ColabApiError(
            f"Failed to start Jupyter kernel (HTTP {start_resp.status_code}): {start_resp.text}"
        )
    kernel_id = start_resp.json()["id"]
    session_id = str(uuid.uuid4())
    log_fn(f"[jupyter] Started kernel {kernel_id} on {runtime_name}")

    results: list[dict[str, Any]] = []
    ws = None
    deadline = time.monotonic() + timeout_seconds

    try:
        ws_url = _jupyter_ws_url(base_url, kernel_id, proxy_token, session_id=session_id)
        ws = websocket.create_connection(
            ws_url,
            header=[f"X-Colab-Runtime-Proxy-Token: {proxy_token}"],
            suppress_origin=True,
            timeout=20,
        )
        for idx, code in enumerate(code_blocks):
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
                        f"Job exceeded timeout of {timeout_seconds}s while executing cell {idx + 1}."
                    )
                try:
                    raw = ws.recv()
                except websocket.WebSocketTimeoutException:
                    try:
                        ws.ping()
                    except Exception:
                        pass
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
                    print(text, end="", flush=True)
                    log_fp.write(text)
                    log_fp.flush()
                    outputs.append(
                        {"output_type": "stream", "name": content.get("name", "stdout"), "text": text}
                    )
                elif mtype in ("execute_result", "display_data"):
                    outputs.append(
                        {"output_type": mtype, "data": content.get("data", {}), "metadata": content.get("metadata", {})}
                    )
                elif mtype == "error":
                    had_error = True
                    tb = "\n".join(content.get("traceback", []))
                    print(f"\n{tb}\n", end="", file=sys.stderr, flush=True)
                    log_fp.write(f"\n{tb}\n")
                    log_fp.flush()
                    outputs.append(
                        {"output_type": "error", "ename": content.get("ename", "Error"), "evalue": content.get("evalue", ""), "traceback": content.get("traceback", [])}
                    )
                elif mtype == "status" and content.get("execution_state") == "idle":
                    idle_received = True
                elif mtype == "execute_reply":
                    reply_received = True
                    if content.get("status") == "error":
                        had_error = True
            results.append({"index": idx, "outputs": outputs, "error": had_error})
            if had_error:
                raise RuntimeError(f"Notebook cell {idx + 1} failed.")
    finally:
        if ws is not None:
            try:
                ws.close()
            except Exception:
                pass
        try:
            requests.delete(
                f"{base_url}/api/kernels/{kernel_id}",
                headers={"X-Colab-Runtime-Proxy-Token": proxy_token},
                timeout=30,
            )
            log_fn(f"[jupyter] Shut down kernel {kernel_id}")
        except Exception as exc:
            log_fn(f"[jupyter] Warning: failed to shut down kernel {kernel_id}: {exc}")

    return results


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
                            log_fn=_log_line,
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

        if script_path.suffix.lower() == ".ipynb":
            notebook_data = json.loads(script_path.read_text(encoding="utf-8"))
            code_cells = [
                cell
                for cell in notebook_data.get("cells", [])
                if cell.get("cell_type") == "code"
            ]
            code_blocks = ["".join(cell.get("source", [])) for cell in code_cells]
            with log_path.open("a", encoding="utf-8") as log_fp:
                results = execute_notebook_blocks(
                    colab,
                    runtime_name,
                    runtime,
                    code_blocks,
                    timeout_seconds=args.timeout_minutes * 60,
                    log_fp=log_fp,
                    log_fn=_log_line,
                )
            code_idx = 0
            for cell in notebook_data.get("cells", []):
                if cell.get("cell_type") == "code":
                    cell["outputs"] = results[code_idx]["outputs"]
                    code_idx += 1
            exec_nb_path = output_dir / f"executed_{script_path.name}"
            exec_nb_path.write_text(json.dumps(notebook_data, indent=2), encoding="utf-8")
            metadata["executed_notebook"] = str(exec_nb_path)
        else:
            runtime, bundle_chunks = _upload_bundle_chunks(
                colab, runtime_name, runtime, upload_paths, log_fn=_log_line
            )
            job_tag = f"res_job_{uuid.uuid4().hex[:8]}"
            uploaded_script_name = f"{job_tag}_target.py"
            bootstrap_name = f"_res_bootstrap_{job_tag}.py"
            status_name = f"{job_tag}.status.json"
            remote_log_name = f"{job_tag}.log"
            out_prefix = f"{job_tag}_output"
            art_prefix = f"{job_tag}_artifacts"
            argv_tail = shlex.split(args.args) if args.args else []

            runtime, base_url, proxy_token = _refresh_conn(
                colab, runtime_name, runtime, log_fn=_log_line
            )
            _contents_put_bytes(
                base_url, proxy_token, uploaded_script_name, script_path.read_bytes()
            )
            _log_line(f"[colab] Uploaded target script ({uploaded_script_name})")

            bootstrap_source = _build_bootstrap_source(
                job_tag=job_tag,
                remote_workdir=args.remote_workdir,
                bundle_chunks=bundle_chunks,
                uploaded_script_name=uploaded_script_name,
                target_script_name=script_path.name,
                argv_tail=argv_tail,
                out_prefix=out_prefix,
                art_prefix=art_prefix,
            )
            _contents_put_bytes(
                base_url, proxy_token, bootstrap_name, bootstrap_source.encode("utf-8")
            )
            _log_line(f"[colab] Uploaded bootstrap script ({bootstrap_name})")

            runtime = _fire_and_forget_launch(
                colab,
                runtime_name,
                runtime,
                bootstrap_name,
                status_name,
                log_fn=_log_line,
            )

            with log_path.open("a", encoding="utf-8") as log_fp:
                runtime, rc, bs_err = _poll_detached_job(
                    colab,
                    runtime_name,
                    runtime,
                    status_name,
                    remote_log_name,
                    timeout_seconds=args.timeout_minutes * 60,
                    log_fn=_log_line,
                    log_fp=log_fp,
                )

            for prefix, local_dest in ((out_prefix, output_dir), (art_prefix, artifacts_dir)):
                try:
                    runtime, _ = _pull_packed_dir(
                        colab, runtime_name, runtime, prefix, local_dest, log_fn=_log_line
                    )
                except Exception as pull_exc:
                    _log_line(f"[colab] Warning: failed to pull {local_dest}: {pull_exc}", err=True)

            if rc != 0:
                detail = f" ({bs_err})" if bs_err else ""
                raise RuntimeError(f"Remote job exited with returncode={rc}{detail}")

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
