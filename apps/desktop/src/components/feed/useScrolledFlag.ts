import { useEffect, useState } from 'react';
import type { RefObject } from 'react';

export function useScrolledFlag(scrollRef: RefObject<HTMLElement | null>): boolean {
  const [isScrolled, setIsScrolled] = useState(false);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      setIsScrolled(false);
      return;
    }

    const update = () => {
      const next = element.scrollTop > 0;
      setIsScrolled((previous) => (previous === next ? previous : next));
    };

    update();
    element.addEventListener('scroll', update, { passive: true });
    return () => element.removeEventListener('scroll', update);
  }, [scrollRef]);

  return isScrolled;
}
