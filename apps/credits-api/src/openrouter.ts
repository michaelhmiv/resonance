/**
 * OpenRouter Management API Client — provisions, inspects, tops up, and disables
 * hard-capped per-wallet API keys under Resonance's OpenRouter workspace.
 *
 * Uses a workspace-scoped Management API key (`OPENROUTER_MANAGEMENT_API_KEY`),
 * which can ONLY administer keys under `/api/v1/keys` and cannot run completions.
 */

const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';

export interface ProvisionedKeyDetails {
  hash: string;
  name: string;
  limit: number;
  usage: number;
  limitRemaining: number;
  disabled: boolean;
}

export interface CreatedProvisionedKey {
  /** Plaintext `sk-or-v1-...` key — returned ONCE by OpenRouter; never stored on server. */
  key: string;
  details: ProvisionedKeyDetails;
}

export interface OpenRouterProvisioner {
  createKey(params: { name: string; limitUsd: number }): Promise<CreatedProvisionedKey>;
  getKey(keyHash: string): Promise<ProvisionedKeyDetails>;
  updateKeyLimit(keyHash: string, newLimitUsd: number): Promise<ProvisionedKeyDetails>;
  disableKey(keyHash: string): Promise<void>;
}

interface RawKeyPayload {
  hash?: string;
  name?: string;
  limit?: number | null;
  usage?: number | null;
  limit_remaining?: number | null;
  disabled?: boolean;
}

function normalizeKeyDetails(raw: RawKeyPayload, fallbackHash = ''): ProvisionedKeyDetails {
  const limit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? raw.limit : 0;
  const usage = typeof raw.usage === 'number' && Number.isFinite(raw.usage) ? raw.usage : 0;
  const limitRemaining =
    typeof raw.limit_remaining === 'number' && Number.isFinite(raw.limit_remaining)
      ? Math.max(0, raw.limit_remaining)
      : Math.max(0, Number((limit - usage).toFixed(6)));

  return {
    hash: raw.hash ?? fallbackHash,
    name: raw.name ?? '',
    limit,
    usage,
    limitRemaining,
    disabled: Boolean(raw.disabled),
  };
}

export class HttpOpenRouterProvisioner implements OpenRouterProvisioner {
  constructor(
    private readonly managementApiKey: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async request<T>(
    path: string,
    init: { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: Record<string, unknown> }
  ): Promise<T> {
    if (!this.managementApiKey) {
      throw new Error('OPENROUTER_MANAGEMENT_API_KEY is not configured');
    }
    const resp = await this.fetchImpl(`${OPENROUTER_API_BASE}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${this.managementApiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://resonance.app',
        'X-Title': 'Resonance Credits Provisioner',
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });

    const text = await resp.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // non-JSON error
    }

    if (!resp.ok) {
      const errObj = json.error as { message?: string } | undefined;
      const msg = errObj?.message || `OpenRouter Management API error (HTTP ${resp.status})`;
      throw new Error(msg);
    }

    return json as T;
  }

  async createKey(params: {
    name: string;
    limitUsd: number;
  }): Promise<CreatedProvisionedKey> {
    const limitUsd = Math.max(0, Number(params.limitUsd.toFixed(4)));
    const res = await this.request<{ key?: string; data?: RawKeyPayload }>('/keys', {
      method: 'POST',
      body: {
        name: params.name,
        limit: limitUsd,
        limit_reset: null,
        include_byok_in_limit: true,
      },
    });

    if (!res.key || !res.data?.hash) {
      throw new Error('OpenRouter did not return a valid provisioned key and hash');
    }

    return {
      key: res.key,
      details: normalizeKeyDetails(res.data, res.data.hash),
    };
  }

  async getKey(keyHash: string): Promise<ProvisionedKeyDetails> {
    const res = await this.request<{ data?: RawKeyPayload }>(
      `/keys/${encodeURIComponent(keyHash)}`,
      { method: 'GET' }
    );
    return normalizeKeyDetails(res.data ?? {}, keyHash);
  }

  async updateKeyLimit(keyHash: string, newLimitUsd: number): Promise<ProvisionedKeyDetails> {
    const limitUsd = Math.max(0, Number(newLimitUsd.toFixed(4)));
    const res = await this.request<{ data?: RawKeyPayload }>(
      `/keys/${encodeURIComponent(keyHash)}`,
      {
        method: 'PATCH',
        body: { limit: limitUsd, disabled: false },
      }
    );
    return normalizeKeyDetails(res.data ?? {}, keyHash);
  }

  async disableKey(keyHash: string): Promise<void> {
    await this.request(`/keys/${encodeURIComponent(keyHash)}`, {
      method: 'PATCH',
      body: { disabled: true },
    });
  }
}

// ── Managed Credits OpenRouter Proxy (strict ZDR allowlist) ──────────────────

const OPENROUTER_ORIGIN = 'https://openrouter.ai';

export const ALLOWED_OPENROUTER_PROXY_PATHS = [
  '/api/v1/chat/completions',
  '/api/v1/decisions',
] as const;

export type AllowedOpenRouterProxyPath = (typeof ALLOWED_OPENROUTER_PROXY_PATHS)[number];

export const STRICT_ZDR_PROXY_PROVIDER = {
  data_collection: 'deny' as const,
  zdr: true as const,
};

export function isAllowedOpenRouterProxyPath(path: string): path is AllowedOpenRouterProxyPath {
  return (ALLOWED_OPENROUTER_PROXY_PATHS as readonly string[]).includes(path);
}

/**
 * Enforces strict Zero Data Retention (`provider: { data_collection: "deny", zdr: true }`)
 * on every proxied OpenRouter request payload.
 */
export function enforceStrictZdrPayload(
  payload: Record<string, unknown>
): Record<string, unknown> {
  const existingProvider =
    payload.provider && typeof payload.provider === 'object' && !Array.isArray(payload.provider)
      ? (payload.provider as Record<string, unknown>)
      : {};

  return {
    ...payload,
    provider: {
      ...existingProvider,
      ...STRICT_ZDR_PROXY_PROVIDER,
    },
  };
}

export interface OpenRouterProxyResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Proxies an allowlisted OpenRouter request (`/api/v1/chat/completions` or
 * `/api/v1/decisions`) while unconditionally enforcing strict ZDR.
 */
export async function proxyOpenRouterRequest(params: {
  path: string;
  apiKey: string;
  body: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<OpenRouterProxyResult> {
  if (!isAllowedOpenRouterProxyPath(params.path)) {
    throw new Error(`Disallowed OpenRouter proxy path: ${params.path}`);
  }
  const key = params.apiKey.trim();
  if (!key) {
    throw new Error('Missing OpenRouter API key');
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const strictPayload = enforceStrictZdrPayload(params.body);

  const resp = await fetchFn(`${OPENROUTER_ORIGIN}${params.path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://resonance.app',
      'X-Title': 'Resonance',
    },
    body: JSON.stringify(strictPayload),
  });

  const text = await resp.text();
  let parsed: Record<string, unknown> = {};
  try {
    const raw = text ? (JSON.parse(text) as unknown) : {};
    parsed =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : { data: raw };
  } catch {
    parsed = { error: text || `Upstream HTTP ${resp.status}` };
  }

  return { status: resp.status, body: parsed };
}

