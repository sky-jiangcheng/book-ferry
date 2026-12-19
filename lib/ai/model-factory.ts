import 'server-only';

import { createOpenAI } from '@ai-sdk/openai';
import type { LLMProviderConfig } from '@/lib/config/provider-config';
import type { LanguageModel } from 'ai';

function normalizeModelId(model: string, baseUrl?: string): string {
  // Only the Gemini OpenAI-compatible endpoint expects the bare model id
  // (without its `google/` vendor prefix). OpenRouter and other
  // OpenAI-compatible gateways need the namespaced id (e.g. `deepseek/...`).
  const isGoogleCompat = !baseUrl || baseUrl.includes('generativelanguage.googleapis.com');
  return isGoogleCompat ? model.replace(/^(google\/|openai\/)/, '') : model;
}

function createNormalizedFetch(): typeof fetch {
  return async (input, init) => {
    const res = await fetch(input, init);
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) {
      return res;
    }
    const cloned = res.clone();
    const body = await cloned.json().catch(() => null);
    if (!body || !body.usage) return res;

    const usage = body.usage as Record<string, unknown>;
    if (usage.input_tokens !== undefined && usage.output_tokens !== undefined) {
      return res;
    }
    if (usage.prompt_tokens !== undefined) {
      usage.input_tokens = usage.prompt_tokens;
    }
    if (usage.completion_tokens !== undefined) {
      usage.output_tokens = usage.completion_tokens;
    }
    const patched = JSON.stringify(body);
    return new Response(patched, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
}

export function createModel(config: LLMProviderConfig): LanguageModel {
  const openai = createOpenAI({
    apiKey: config.apiKey || undefined,
    baseURL: config.baseUrl || undefined,
    fetch: createNormalizedFetch(),
  });
  // `openai.chat(...)` talks to `/chat/completions`, which is what OpenRouter
  // and the Gemini OpenAI-compatible endpoint actually implement.
  return openai.chat(normalizeModelId(config.model, config.baseUrl));
}
