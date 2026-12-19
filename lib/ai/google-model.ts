import 'server-only';

import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';

import config from '@/lib/config/environment';
import { GEMINI_BASE_URL } from '@/lib/config/provider-config';

interface GoogleModelConfig {
  apiKey: string;
  model: string;
}

function normalizeModelId(model: string): string {
  return model.replace(/^google\//, '');
}

export function createGoogleModel(options: GoogleModelConfig) {
  const openai = createOpenAI({
    apiKey: options.apiKey,
    baseURL: GEMINI_BASE_URL,
  });

  return openai(normalizeModelId(options.model));
}

/**
 * OpenRouter speaks the OpenAI chat-completions API only (no `/responses`),
 * so we must use `openai.chat(...)` — calling the provider directly would hit
 * the Responses API and 404.
 */
function createOpenRouterModel(): LanguageModel {
  const openai = createOpenAI({
    apiKey: config.openrouter.apiKey,
    baseURL: config.openrouter.baseUrl,
    headers: { 'X-Title': 'book-ferry' },
  });

  return openai.chat(config.openrouter.model);
}

const configuredModel: LanguageModel = config.openrouter.apiKey
  ? createOpenRouterModel()
  : createGoogleModel(config.google);

export function getGoogleModel() {
  return configuredModel;
}