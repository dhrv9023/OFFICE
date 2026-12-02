import { useSyncExternalStore } from 'react';
import { providers } from '@/app/agentRuntime';

/** The registered providers (Gemini and each model connection), live. */
export function useProviders() {
  useSyncExternalStore(
    (listener) => providers.subscribe(listener),
    () => providers.version(),
  );
  return providers;
}

/** Whether a provider needs the Gemini key (only Gemini itself). */
export const usesGeminiKey = (providerId: string | null | undefined) => providerId === 'gemini';
