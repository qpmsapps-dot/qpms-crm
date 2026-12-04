import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import './retailLoadingOverlay.css';

const REVEAL_DELAY_MS = 150;

export default function RetailLoadingOverlay({ label = 'Loading Reliance Retail…' }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), REVEAL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return createPortal(
    <div role="status" className={visible ? 'retail-load-backdrop' : 'sr-only'}>
      <div className="retail-load-card">
        {visible && <span className="retail-load-spinner" aria-hidden="true" />}
        <span>{label}</span>
      </div>
    </div>,
    document.body,
  );
}
