import { useEffect, useMemo, useState } from 'react';
import { routingApi } from '@/services/api/routing';
import { neededLiveModels, withLiveModels, type LiveModels } from './liveModels';
import type { ProviderGroup } from './types';

/** Each configuration refresh reads the lists again; a failed read keeps the previous one. */
export function useLiveModels(group: ProviderGroup | null): ProviderGroup | null {
  const [live, setLive] = useState<LiveModels>({});
  useEffect(() => {
    let active = true;
    void routingApi.loadKeyModels(neededLiveModels(group), (index, models) => {
      if (active && models) setLive((previous) => ({ ...previous, [index]: models }));
    });
    return () => {
      active = false;
    };
  }, [group]);
  return useMemo(() => withLiveModels(group, live), [group, live]);
}
