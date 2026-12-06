import { useEffect, useId, useState, type ReactNode } from 'react';

export interface SettingsAccordionProps {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
  testId?: string;
}

/** Reusable collapsible settings section; collapsed by default (REQ-03). */
export function SettingsAccordion({ title, defaultOpen = false, children, testId }: SettingsAccordionProps) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => { if (defaultOpen) setOpen(true); }, [defaultOpen]);
  const bodyId = useId();
  return (
    <div className="settings-accordion" data-testid={testId ?? 'settings-accordion'}>
      <button
        type="button"
        className="settings-accordion__toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        data-testid={testId ? `${testId}-toggle` : 'settings-accordion-toggle'}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {title}
      </button>
      <div id={bodyId} className="settings-accordion__body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}

export default SettingsAccordion;
