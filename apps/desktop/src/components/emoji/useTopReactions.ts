import { useEffect, useState } from 'react';
import { FALLBACK_TOP8, loadTopReactions } from './topReactions';

export function useTopReactions(): readonly string[] {
  const [names, setNames] = useState<readonly string[]>(() => [...FALLBACK_TOP8]);

  useEffect(() => {
    let active = true;
    void loadTopReactions().then((next) => { if (active) setNames(next); });
    return () => { active = false; };
  }, []);

  return names;
}
