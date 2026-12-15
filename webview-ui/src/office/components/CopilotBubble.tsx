import { useEffect, useState } from 'react';

import { COPILOT_BUBBLE_GAP_PX, COPILOT_BUBBLE_REFRESH_MS } from '../../constants.js';
import { copilotBubbleText } from '../copilotBubble.js';
import type { OfficeState } from '../engine/officeState.js';
import { overlayProjection } from '../projection.js';

interface Props {
  officeState: OfficeState;
  /** The hovered Copilot bot. */
  uid: string;
  container: HTMLDivElement | null;
  zoom: number;
  panRef: React.MutableRefObject<{ x: number; y: number }>;
}

/**
 * The Copilot bot's speech bubble while the pointer is on it: one line over its
 * head (todo progress, what it is doing, or the end of what it said), kept in
 * step with Copilot while shown. The full words are in Copilot (click the bot).
 */
export function CopilotBubble({ officeState, uid, container, zoom, panRef }: Props) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), COPILOT_BUBBLE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const top = officeState.copilotTop(uid);
  const text = copilotBubbleText(officeState.copilotSaid);
  if (!top || !text || !container) return null;
  const project = overlayProjection(
    officeState.getLayout(),
    container.getBoundingClientRect(),
    zoom,
    panRef.current,
    window.devicePixelRatio || 1,
  );
  return (
    <div
      className="absolute pointer-events-none flex flex-col items-center"
      style={{
        left: project.toScreenX(top.x),
        top: project.toScreenY(top.y) - COPILOT_BUBBLE_GAP_PX,
        transform: 'translate(-50%, -100%)',
      }}
    >
      <div
        className="px-3 py-1 text-sm whitespace-nowrap"
        style={{
          background: 'var(--pixel-bg)',
          border: '2px solid var(--pixel-border)',
          boxShadow: 'var(--pixel-shadow)',
          color: 'var(--pixel-text)',
        }}
      >
        {text}
      </div>
      {/* A stepped pixel tail pointing down at the bot */}
      <div style={{ width: 10, height: 3, background: 'var(--pixel-border)' }} />
      <div style={{ width: 4, height: 3, background: 'var(--pixel-border)' }} />
    </div>
  );
}
