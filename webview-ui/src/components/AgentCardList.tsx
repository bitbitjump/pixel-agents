import type { CSSProperties, ReactNode } from 'react';
import { useEffect, useSyncExternalStore } from 'react';

import {
  CARD_NAME_LABEL_MAX_WIDTH_PX,
  CARD_SCROLL_INTO_VIEW_MARGIN_PX,
  TERMINAL_SIDEBAR_WIDTH_PX,
} from '../constants.js';
import { agentTitle, subscribeAgentTitles } from '../office/agentTitles.js';
import type { AgentAppearance, TabStatus } from './AgentCard.js';
import { AgentCard } from './AgentCard.js';
import { cardVariant, closeMode } from './cardBar.js';
import type { CardAxis } from './useCardReorder.js';
import { useCardReorder } from './useCardReorder.js';

interface AgentCardListProps {
  /** The cards, in the shared order (useExtensionMessages' cardAgents). */
  agentIds: number[];
  /** A row (phone) or a column (desktop). */
  axis: CardAxis;
  /** The scroller's own classes and style: everything that differs per shell. */
  className: string;
  style?: CSSProperties;
  /** Persist a dragged order; absent where reordering is off (read-only office). */
  onReorder?: (order: number[]) => void;
  /** A touch tap on a card, with its touchend (see useCardReorder). */
  onTouchTap?: (agentId: number, e: TouchEvent) => void;
  /** The agent whose terminal pane is showing: accent border. */
  activeAgentId: number | null;
  /** The agent whose character is selected in the office: tinted. */
  focusedAgentId: number | null;
  /** Show the × only on the active card (phone), else on hover (cardBar.ts `closeMode`). */
  closeOnlyWhenActive?: boolean;
  getAppearance: (agentId: number) => AgentAppearance;
  statusFor: (agentId: number) => TabStatus | null;
  onSelect: (agentId: number) => void;
  onClose: (agentId: number) => void;
  /** Right-click on a card: define its agent (VS Code only). */
  onDefine?: (agentId: number) => void;
  /** Drawn after the cards, in the same scroller (the desktop terminal's hide ribbon). */
  trailing?: ReactNode;
  /** Each agent's name left of its card (the desktop column); the card keeps
   *  a TERMINAL_SIDEBAR_WIDTH_PX slot of its own at the right. */
  nameLabels?: boolean;
}

/**
 * The agent cards themselves, for both shells: the same cards in the same
 * (server-owned) order with the same reorder and the same highlight rules.
 * The phone lays them out as a row in its bottom bar, the desktop as a column
 * along the office's right edge; that layout is all the two wrappers add.
 */
export function AgentCardList({
  agentIds,
  axis,
  className,
  style,
  onReorder,
  onTouchTap,
  activeAgentId,
  focusedAgentId,
  closeOnlyWhenActive = false,
  getAppearance,
  statusFor,
  onSelect,
  onClose,
  onDefine,
  trailing,
  nameLabels = false,
}: AgentCardListProps) {
  const reorder = useCardReorder({
    ids: agentIds,
    axis,
    enabled: onReorder !== undefined,
    onCommit: (order) => onReorder?.(order),
    onTouchTap,
  });
  const { container, cardElement } = reorder;

  // Selecting a character on the canvas focuses an agent whose card may sit
  // outside the scroller: bring it fully into view.
  useEffect(() => {
    if (focusedAgentId === null) return;
    const card = cardElement(focusedAgentId);
    if (container && card) scrollIntoBar(container, card, axis);
  }, [focusedAgentId, axis, container, cardElement]);

  if (agentIds.length === 0) return null;

  return (
    <div ref={reorder.containerRef} className={className} style={style}>
      {reorder.displayIds.map((agentId) => {
        const variant = cardVariant(agentId, {
          activeId: activeAgentId,
          focusedId: focusedAgentId,
        });
        const lifted = reorder.draggingId === agentId;
        return (
          <div
            key={agentId}
            ref={reorder.cardRef(agentId)}
            onTouchStart={reorder.onTouchStart(agentId)}
            onMouseDown={reorder.onMouseDown(agentId)}
            className={`shrink-0 flex ${nameLabels ? 'w-full items-center justify-end gap-4' : 'items-stretch'} transition-transform ${
              lifted ? `relative z-10 opacity-70 ${LIFT[axis]}` : ''
            }`}
          >
            {nameLabels && !lifted && <CardNameLabel agentId={agentId} />}
            <div
              className={nameLabels ? 'flex justify-center shrink-0' : 'contents'}
              style={nameLabels ? { width: TERMINAL_SIDEBAR_WIDTH_PX } : undefined}
            >
              <AgentCard
                agentId={agentId}
                variant={variant}
                appearance={getAppearance(agentId)}
                status={statusFor(agentId)}
                close={closeMode(variant, closeOnlyWhenActive)}
                onSelect={onSelect}
                onClose={onClose}
                onDefine={onDefine}
              />
            </div>
          </div>
        );
      })}
      {trailing}
    </div>
  );
}

/** An agent's name beside its card: the office shows through and stays
 *  clickable around it (no pointer events). */
function CardNameLabel({ agentId }: { agentId: number }) {
  const name = useSyncExternalStore(subscribeAgentTitles, () => agentTitle(agentId));
  return (
    <span
      className="pixel-panel pointer-events-none px-4 py-1 leading-none whitespace-nowrap overflow-hidden text-ellipsis min-w-0"
      style={{ maxWidth: CARD_NAME_LABEL_MAX_WIDTH_PX }}
      data-testid="card-name-label"
    >
      {name ?? `Agent ${agentId}`}
    </span>
  );
}

/** A lifted card steps out of the bar, toward the office. */
const LIFT: Record<CardAxis, string> = { x: '-translate-y-4', y: '-translate-x-4' };

/** Scroll the bar just enough to show the whole card, plus a margin. */
function scrollIntoBar(scroller: HTMLElement, card: HTMLElement, axis: CardAxis): void {
  const bar = scroller.getBoundingClientRect();
  const rect = card.getBoundingClientRect();
  const [start, end, barStart, barEnd] =
    axis === 'x'
      ? [rect.left, rect.right, bar.left, bar.right]
      : [rect.top, rect.bottom, bar.top, bar.bottom];
  const before = barStart + CARD_SCROLL_INTO_VIEW_MARGIN_PX - start;
  const after = end - (barEnd - CARD_SCROLL_INTO_VIEW_MARGIN_PX);
  const delta = before > 0 ? -before : after > 0 ? after : 0;
  if (delta === 0) return;
  scroller.scrollBy(
    axis === 'x' ? { left: delta, behavior: 'smooth' } : { top: delta, behavior: 'smooth' },
  );
}
