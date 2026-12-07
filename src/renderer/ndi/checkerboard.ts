import type { CSSProperties } from 'react';

/** Checkerboard that shows where an output is transparent. */
export const CHECKERBOARD: CSSProperties = {
  backgroundColor: '#1b1d22',
  backgroundImage:
    'linear-gradient(45deg, #2a2d34 25%, transparent 25%), linear-gradient(-45deg, #2a2d34 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #2a2d34 75%), linear-gradient(-45deg, transparent 75%, #2a2d34 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
};
