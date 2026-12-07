import type { CSSProperties } from 'react';
import { DEFAULT_STUDIO_TEXT, type StudioText } from '../../shared/ndiStudio';

/**
 * A text layer (name, verse, announcement) drawn to fill its box: sizes follow the box height, so
 * resizing the box scales the title. Shared by the studio output and the editor's draft monitor.
 */
export default function StudioTextView({ text = DEFAULT_STUDIO_TEXT, height, placeholder }: { text?: StudioText; height: number; placeholder?: string }) {
  const title = text.title || (text.subtitle ? '' : placeholder ?? '');
  if (!title && !text.subtitle) return null;
  const two = !!title && !!text.subtitle;
  const h = Math.max(1, height);
  const plain = text.style === 'plain';
  const justify = text.align === 'center' ? 'center' : text.align === 'right' ? 'flex-end' : 'flex-start';
  const line: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.15 };
  const shadow = plain ? `0 ${h * 0.02}px ${h * 0.06}px rgba(0,0,0,.9), 0 0 ${h * 0.03}px rgba(0,0,0,.8)` : undefined;
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: justify, opacity: text.title || text.subtitle ? 1 : 0.5 }}>
      <div
        style={{
          display: 'flex', height: plain ? undefined : '100%', maxWidth: '100%', overflow: 'hidden',
          background: plain ? undefined : text.style === 'box' ? 'rgba(0,0,0,0.62)' : 'rgba(12,14,20,0.86)',
          borderRadius: text.style === 'box' ? h * 0.16 : h * 0.05,
        }}
      >
        {text.style === 'band' && <div style={{ width: Math.max(2, h * 0.07), flex: 'none', background: text.accent }} />}
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: 0, padding: plain ? 0 : `0 ${h * 0.24}px`, textAlign: text.align, color: '#fff', textShadow: shadow }}>
          {title && <div style={{ ...line, fontSize: h * (two ? 0.38 : 0.5), fontWeight: 800 }}>{title}</div>}
          {text.subtitle && (
            <div style={{ ...line, fontSize: h * (two ? 0.25 : 0.4), fontWeight: 600, color: text.style === 'band' ? text.accent : 'rgba(255,255,255,0.85)', marginTop: two ? h * 0.03 : 0 }}>
              {text.subtitle}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
