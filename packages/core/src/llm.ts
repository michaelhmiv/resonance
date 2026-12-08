/**
 * LLM model catalog — pure data, no platform dependencies.
 */

import type { LlmModelInfo } from './types';

export const LLM_MODELS: readonly LlmModelInfo[] = [
  { id: 'qwen-2.5-1.5b', label: 'Qwen 2.5 1.5B (Q4 local)', sizeMb: 1024, license: 'Apache 2.0', tier: 'local' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro (cloud)', sizeMb: 0, license: 'Commercial API', tier: 'cloud' },
] as const;

export const CLOUD_LLM_MODELS = LLM_MODELS.filter(m => m.tier === 'cloud');
export const LOCAL_LLM_MODELS = LLM_MODELS.filter(m => m.tier === 'local');

export const DEFAULT_CLOUD_LLM_MODEL = 'deepseek/deepseek-v4-pro';
