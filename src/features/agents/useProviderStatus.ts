import { useCallback, useEffect, useState } from 'react';
import { providerService, type CredentialStatus } from '@/services/providerService';

export type ProviderStatusState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly status: CredentialStatus }
  | { readonly kind: 'unreachable'; readonly message: string };

/** Whether the provider service is running and holds a Gemini key (never the key). */
export function useProviderStatus() {
  const [state, setState] = useState<ProviderStatusState>({ kind: 'loading' });
  const refresh = useCallback(async () => {
    const result = await providerService.status();
    setState(
      result.ok
        ? { kind: 'ready', status: result.value }
        : { kind: 'unreachable', message: result.message },
    );
  }, []);
  useEffect(() => {
    let live = true;
    void providerService.status().then((result) => {
      if (!live) return;
      setState(
        result.ok
          ? { kind: 'ready', status: result.value }
          : { kind: 'unreachable', message: result.message },
      );
    });
    return () => {
      live = false;
    };
  }, []);
  return { state, setState, refresh };
}
