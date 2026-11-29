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
