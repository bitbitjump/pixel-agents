import { useCallback, useEffect, useRef, useState } from 'react';

import {
  ARROW_PAN_FAST_MULTIPLIER,
  ARROW_PAN_STEP_PX,
  CAMERA_FOLLOW_LERP,
  CAMERA_FOLLOW_SNAP_THRESHOLD,
  CHARACTER_GRAB_SLOP_PX,
  OFFICE_CANVAS_TEST_ID,
  PAN_MARGIN_FRACTION,
  RIGHT_PAN_CLICK_SLOP_PX,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_SCROLL_THRESHOLD,
} from '../../constants.js';
import { unlockAudio } from '../../notificationSound.js';
import { transport } from '../../transport/index.js';
import { furnitureAt } from '../editor/editorActions.js';
import { buildEditorRenderState } from '../editor/editorRenderState.js';
import type { EditorState, SelectionButton } from '../editor/editorState.js';
import { startGameLoop } from '../engine/gameLoop.js';
import type { OfficeState } from '../engine/officeState.js';
import type { EditorRenderState, SelectionRenderState } from '../engine/renderer.js';
import { renderFrame } from '../engine/renderer.js';
import type { ButtonBounds } from '../engine/selectionButtons.js';
import { selectionButtonAt as buttonAt } from '../engine/selectionButtons.js';
import { EditTool, TILE_SIZE } from '../types.js';
import { CopilotBubble } from './CopilotBubble.js';
import { computeNormalModeCursor } from './officeCanvasCursor.js';

/** The memory book's name shows this far from the pointer. */
const BOOK_TIP_OFFSET_PX = 12;
/** The Copilot bot's hover text wraps at this width. */
import { useCanvasTouchGestures } from './useCanvasTouchGestures.js';

/**
 * Cursor for a furniture drag that has started moving: 'copy' — the platform's
 * own duplicate-drag affordance — while Alt makes the drop a copy, 'grabbing'
 * for a move. Set wherever dragDuplicate changes, so the cursor never claims a
 * move the drop would turn into a copy (or the reverse).
 */
function dragMoveCursor(editorState: EditorState): string {
  return editorState.dragDuplicate ? 'copy' : 'grabbing';
}

/** Paint tools erase with the right button; furniture tools pan with it. */
function erasesOnRightClick(editorState: EditorState): boolean {
  const tool = editorState.activeTool;
  return (
    tool === EditTool.TILE_PAINT ||
    tool === EditTool.WALL_PAINT ||
    tool === EditTool.ERASE ||
    tool === EditTool.CARPET_PAINT ||
    tool === EditTool.AREA_PAINT
  );
}

interface OfficeCanvasProps {
  officeState: OfficeState;
  onClick: (agentId: number) => void;
  isEditMode: boolean;
  editorState: EditorState;
  onEditorTileAction: (col: number, row: number) => void;
  onEditorEraseAction: (col: number, row: number) => void;
  onEditorSelectionChange: () => void;
  onDeleteSelected: () => void;
  onRotateSelected: () => void;
  /** A furniture drag released with the item's top-left over (col,row);
   *  `duplicate` when Alt was held. The handler decides what that commits. */
  onDrop: (uid: string, col: number, row: number, opts: { duplicate: boolean }) => void;
  editorTick: number;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  panRef: React.MutableRefObject<{ x: number; y: number }>;
  /** Whether the area overlay + labels should render (settings toggle OR active edit). */
  showAreas: boolean;
  /** Currently-selected area label in the editor (alpha-bumped overlay). null otherwise. */
  activeAreaLabel: string | null;
  /** Mobile two-step tap: the first tap on a character selects it (camera
   *  follow + status label), and only a second tap on the already-selected
   *  character fires onClick (opens its terminal). Desktop keeps single-click
   *  focus with tap-again-to-deselect. */
  tapSelectsFirst?: boolean;
}

export function OfficeCanvas({
  officeState,
  onClick,
  isEditMode,
  editorState,
  onEditorTileAction,
  onEditorEraseAction,
  onEditorSelectionChange,
  onDeleteSelected,
  onRotateSelected,
  onDrop,
  editorTick: _editorTick,
  zoom,
  onZoomChange,
  panRef,
  showAreas,
  activeAreaLabel,
  tapSelectsFirst = false,
}: OfficeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** The memory book under the pointer: its name shows beside it. */
  const [bookTip, setBookTip] = useState<{ name: string; x: number; y: number } | null>(null);
  /** The Copilot bot under the pointer: its speech bubble shows over it. */
  const [copilotHover, setCopilotHover] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef({ x: 0, y: 0 });
  // Middle-mouse pan state (imperative, no re-renders)
  const isPanningRef = useRef(false);
  const panStartRef = useRef({ mouseX: 0, mouseY: 0, panX: 0, panY: 0 });
  /** Which button drives the pan (1 = middle, 2 = right) and whether it has
   *  moved past the click slop: a right press that never did is a click. */
  const panButtonRef = useRef(1);
  const panMovedRef = useRef(false);
  /** A left press on an agent: becomes a pick-up once it moves past the slop. */
  const grabRef = useRef<{ id: number; mouseX: number; mouseY: number } | null>(null);
  /** The click that ends a pick-up is not a click on the agent. */
  const suppressClickRef = useRef(false);
  // Delete/rotate button bounds (updated each frame by renderer)
  const deleteButtonBoundsRef = useRef<ButtonBounds | null>(null);
  const rotateButtonBoundsRef = useRef<ButtonBounds | null>(null);
  // Right-click erase dragging
  const isEraseDraggingRef = useRef(false);
  // Zoom scroll accumulator for trackpad pinch sensitivity
  const zoomAccumulatorRef = useRef(0);
  // Clamp pan so the map edge can't go past a margin inside the viewport
  const clampPan = useCallback(
    (px: number, py: number): { x: number; y: number } => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: px, y: py };
      const layout = officeState.getLayout();
      const mapW = layout.cols * TILE_SIZE * zoom;
      const mapH = layout.rows * TILE_SIZE * zoom;
      const marginX = canvas.width * PAN_MARGIN_FRACTION;
      const marginY = canvas.height * PAN_MARGIN_FRACTION;
      const maxPanX = mapW / 2 + canvas.width / 2 - marginX;
      const maxPanY = mapH / 2 + canvas.height / 2 - marginY;
      return {
        x: Math.max(-maxPanX, Math.min(maxPanX, px)),
        y: Math.max(-maxPanY, Math.min(maxPanY, py)),
      };
    },
    [officeState, zoom],
  );

  // Resize canvas backing store to device pixels (no DPR transform on ctx)
  const resizeCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    // No ctx.scale(dpr) — we render directly in device pixels
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    resizeCanvas();

    const loop = startGameLoop(canvas, {
      update: (dt) => {
        officeState.update(dt);
      },
      render: (ctx) => {
        // Canvas dimensions are in device pixels
        const w = canvas.width;
        const h = canvas.height;

        const editorRender: EditorRenderState | undefined = isEditMode
          ? buildEditorRenderState(editorState, officeState.getLayout())
          : undefined;

        // Camera: smoothly center on the followed agent, or — while the greeter
        // is speaking the Intro — on the character+bubble center the IntroBubble
        // overlay feeds via greeterCameraTarget. An explicit follow (clicking an
        // agent) outranks the greeter target; a manual pan cancels both.
        const followCh =
          officeState.cameraFollowId !== null
            ? officeState.characters.get(officeState.cameraFollowId)
            : undefined;
        const cameraFocus = followCh ?? officeState.greeterCameraTarget;
        if (cameraFocus) {
          const layout = officeState.getLayout();
          const mapW = layout.cols * TILE_SIZE * zoom;
          const mapH = layout.rows * TILE_SIZE * zoom;
          const targetX = mapW / 2 - cameraFocus.x * zoom;
          const targetY = mapH / 2 - cameraFocus.y * zoom;
          const dx = targetX - panRef.current.x;
          const dy = targetY - panRef.current.y;
          if (
            Math.abs(dx) < CAMERA_FOLLOW_SNAP_THRESHOLD &&
            Math.abs(dy) < CAMERA_FOLLOW_SNAP_THRESHOLD
          ) {
            panRef.current = { x: targetX, y: targetY };
          } else {
            panRef.current = {
              x: panRef.current.x + dx * CAMERA_FOLLOW_LERP,
              y: panRef.current.y + dy * CAMERA_FOLLOW_LERP,
            };
          }
        }

        // Build selection render state
        const selectionRender: SelectionRenderState = {
          selectedAgentId: officeState.selectedAgentId,
          // Carrying an agent: outline the one it would meet if let go now
          hoveredAgentId:
            officeState.heldAgentId !== null
              ? officeState.heldMeetTarget()
              : officeState.hoveredAgentId,
          hoveredTile: officeState.hoveredTile,
          seats: officeState.seats,
          characters: officeState.characters,
        };

        const layout = officeState.getLayout();
        const { offsetX, offsetY } = renderFrame(
          ctx,
          w,
          h,
          officeState.tileMap,
          officeState.furniture,
          officeState.getCharacters(),
          zoom,
          panRef.current.x,
          panRef.current.y,
          selectionRender,
          editorRender,
          layout.tileColors,
          layout.cols,
          layout.rows,
          layout.carpetTiles,
          layout.areas,
          layout.areaTiles,
          showAreas,
          activeAreaLabel,
          officeState.pets,
          officeState.copilotAlerts(),
        );
        offsetRef.current = { x: offsetX, y: offsetY };

        // Store delete/rotate button bounds for hit-testing
        deleteButtonBoundsRef.current = editorRender?.deleteButtonBounds ?? null;
        rotateButtonBoundsRef.current = editorRender?.rotateButtonBounds ?? null;
      },
    });

    // Resizing clears the canvas after this frame's render ran, so draw again
    // at once: a container that grows or shrinks every frame (the sidebar
    // sliding) would otherwise flash blank.
    const observer = new ResizeObserver(() => {
      resizeCanvas();
      loop.redraw();
    });
    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => {
      loop.stop();
      observer.disconnect();
    };
  }, [
    officeState,
    resizeCanvas,
    isEditMode,
    editorState,
    _editorTick,
    zoom,
    panRef,
    showAreas,
    activeAreaLabel,
  ]);

  // Convert CSS mouse coords to world (sprite pixel) coords
  const screenToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      // CSS coords relative to canvas
      const cssX = clientX - rect.left;
      const cssY = clientY - rect.top;
      // Convert to device pixels
      const deviceX = cssX * dpr;
      const deviceY = cssY * dpr;
      // Convert to world (sprite pixel) coords
      const worldX = (deviceX - offsetRef.current.x) / zoom;
      const worldY = (deviceY - offsetRef.current.y) / zoom;
      return { worldX, worldY, screenX: cssX, screenY: cssY, deviceX, deviceY };
    },
    [zoom],
  );

  const screenToTile = useCallback(
    (clientX: number, clientY: number): { col: number; row: number } | null => {
      const pos = screenToWorld(clientX, clientY);
      if (!pos) return null;
      const col = Math.floor(pos.worldX / TILE_SIZE);
      const row = Math.floor(pos.worldY / TILE_SIZE);
      const layout = officeState.getLayout();
      // In edit mode with floor/wall/erase tool, extend valid range by 1 for ghost border
      if (
        isEditMode &&
        (editorState.activeTool === EditTool.TILE_PAINT ||
          editorState.activeTool === EditTool.WALL_PAINT ||
          editorState.activeTool === EditTool.ERASE)
      ) {
        if (col < -1 || col > layout.cols || row < -1 || row > layout.rows) return null;
        return { col, row };
      }
      if (col < 0 || col >= layout.cols || row < 0 || row >= layout.rows) return null;
      return { col, row };
    },
    [screenToWorld, officeState, isEditMode, editorState],
  );

  /** Which of the selected item's buttons is under these device-pixel coords. */
  const selectionButtonAt = useCallback(
    (deviceX: number, deviceY: number): SelectionButton | null =>
      buttonAt(
        { delete: deleteButtonBoundsRef.current, rotate: rotateButtonBoundsRef.current },
        deviceX,
        deviceY,
      ),
    [],
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      // Handle middle-mouse panning
      // Holding an agent (or about to pick one up)
      if (grabRef.current) {
        const pos = screenToWorld(e.clientX, e.clientY);
        if (officeState.heldAgentId === null) {
          const moved = Math.hypot(
            e.clientX - grabRef.current.mouseX,
            e.clientY - grabRef.current.mouseY,
          );
          if (moved >= CHARACTER_GRAB_SLOP_PX && pos) {
            officeState.pickUp(grabRef.current.id, pos.worldX, pos.worldY);
            const canvas = canvasRef.current;
            if (canvas) canvas.style.cursor = 'grabbing';
          }
        } else if (pos) {
          officeState.moveHeld(pos.worldX, pos.worldY);
        }
        if (officeState.heldAgentId !== null) return;
      }

      if (isPanningRef.current) {
        const cssDx = e.clientX - panStartRef.current.mouseX;
        const cssDy = e.clientY - panStartRef.current.mouseY;
        if (!panMovedRef.current) {
          if (Math.hypot(cssDx, cssDy) < RIGHT_PAN_CLICK_SLOP_PX) return;
          panMovedRef.current = true;
          // Break camera follow + greeter centering on manual pan
          officeState.breakCameraFollow();
          const canvas = canvasRef.current;
          if (canvas) canvas.style.cursor = 'grabbing';
        }
        const dpr = window.devicePixelRatio || 1;
        panRef.current = clampPan(
          panStartRef.current.panX + cssDx * dpr,
          panStartRef.current.panY + cssDy * dpr,
        );
        return;
      }

      if (isEditMode) {
        const tile = screenToTile(e.clientX, e.clientY);
        if (tile) {
          editorState.ghostCol = tile.col;
          editorState.ghostRow = tile.row;

          // Drag-to-move: check if cursor moved to different tile
          if (editorState.dragUid) {
            // Alt is sampled every move, so it can be pressed or released
            // part-way through a drag and the ghost follows.
            editorState.dragDuplicate = e.altKey;
            if (
              !editorState.isDragMoving &&
              (tile.col !== editorState.dragStartCol || tile.row !== editorState.dragStartRow)
            ) {
              editorState.isDragMoving = true;
            }
          }

          // Paint on drag (paint-style tools only, not during furniture drag).
          // Carpet + Area paint join the drag set so a single click-drag stamps
          // every tile under the cursor — stroke-based undo (one undo per
          // click-drag) lives in useEditorActions for floor/wall/erase/carpet;
          // area paint stays per-tile.
          if (
            editorState.isDragging &&
            (editorState.activeTool === EditTool.TILE_PAINT ||
              editorState.activeTool === EditTool.WALL_PAINT ||
              editorState.activeTool === EditTool.ERASE ||
              editorState.activeTool === EditTool.CARPET_PAINT ||
              editorState.activeTool === EditTool.AREA_PAINT) &&
            !editorState.dragUid
          ) {
            onEditorTileAction(tile.col, tile.row);
          }
          // Right-click erase drag — also extends over carpets/areas so right-
          // drag wipes them just like floor/wall.
          if (
            isEraseDraggingRef.current &&
            (editorState.activeTool === EditTool.TILE_PAINT ||
              editorState.activeTool === EditTool.WALL_PAINT ||
              editorState.activeTool === EditTool.ERASE ||
              editorState.activeTool === EditTool.CARPET_PAINT ||
              editorState.activeTool === EditTool.AREA_PAINT)
          ) {
            const layout = officeState.getLayout();
            if (
              tile.col >= 0 &&
              tile.col < layout.cols &&
              tile.row >= 0 &&
              tile.row < layout.rows
            ) {
              onEditorEraseAction(tile.col, tile.row);
            }
          }
        } else {
          editorState.ghostCol = -1;
          editorState.ghostRow = -1;
        }

        // Cursor: show grab during drag, pointer over delete button, crosshair otherwise
        const canvas = canvasRef.current;
        if (canvas) {
          if (editorState.isDragMoving) {
            editorState.selectionButtonHover = null;
            canvas.style.cursor = dragMoveCursor(editorState);
          } else {
            const pos = screenToWorld(e.clientX, e.clientY);
            // The renderer lights the hovered button up.
            editorState.selectionButtonHover = pos
              ? selectionButtonAt(pos.deviceX, pos.deviceY)
              : null;
            if (editorState.selectionButtonHover) {
              canvas.style.cursor = 'pointer';
            } else if (
              (editorState.activeTool === EditTool.FURNITURE_PICK ||
                editorState.activeTool === EditTool.COLOR_PICK) &&
              tile
            ) {
              // Copy modes (type or colour): pointer over furniture, crosshair elsewhere
              const hit = furnitureAt(officeState.getLayout(), tile.col, tile.row);
              canvas.style.cursor = hit ? 'pointer' : 'crosshair';
            } else if (
              (editorState.activeTool === EditTool.SELECT ||
                (editorState.activeTool === EditTool.FURNITURE_PLACE &&
                  editorState.placing === null)) &&
              tile
            ) {
              // Check if hovering over furniture
              const hit = furnitureAt(officeState.getLayout(), tile.col, tile.row);
              canvas.style.cursor = hit ? 'grab' : 'crosshair';
            } else {
              canvas.style.cursor = 'crosshair';
            }
          }
        }
        return;
      }

      const pos = screenToWorld(e.clientX, e.clientY);
      if (!pos) return;
      const hitId = officeState.getCharacterAt(pos.worldX, pos.worldY);
      // Only run pet hit-test if no character was hit (avoids redundant work).
      const petId = hitId === null ? officeState.getPetAt(pos.worldX, pos.worldY) : null;
      const tile = screenToTile(e.clientX, e.clientY);
      officeState.hoveredTile = tile;
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.style.cursor = computeNormalModeCursor({
          hitId,
          petId,
          selectedAgentId: officeState.selectedAgentId,
          tile,
          getSeatAtTile: (col, row) => officeState.getSeatAtTile(col, row),
          getSeat: (seatId) => officeState.seats.get(seatId),
          getCharacter: (id) => officeState.characters.get(id),
        });
      }
      officeState.hoveredAgentId = hitId;
      // A book on the memory shelf: its memory's name by the pointer
      const book =
        hitId === null && petId === null ? officeState.bookAt(pos.worldX, pos.worldY) : null;
      const box = containerRef.current?.getBoundingClientRect();
      // ...or the Copilot bot: a speech bubble over its head
      setCopilotHover(
        !book && hitId === null && petId === null
          ? officeState.copilotAt(pos.worldX, pos.worldY)
          : null,
      );
      setBookTip(
        book && box ? { name: book.name, x: e.clientX - box.left, y: e.clientY - box.top } : null,
      );
      if (book && canvas) canvas.style.cursor = 'pointer';
    },
    [
      officeState,
      screenToWorld,
      screenToTile,
      isEditMode,
      editorState,
      onEditorTileAction,
      onEditorEraseAction,
      panRef,
      selectionButtonAt,
      clampPan,
    ],
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      unlockAudio();
      // Middle mouse button (button 1), the right button outside the editor,
      // or the right button with a furniture tool (where nothing is erased)
      // drags the view. The pan starts once the press moves past the click
      // slop, so a right click still walks the selected agent / puts down the
      // held piece (on mouse up).
      if (e.button === 1 || (e.button === 2 && (!isEditMode || !erasesOnRightClick(editorState)))) {
        e.preventDefault();
        isPanningRef.current = true;
        panButtonRef.current = e.button;
        panMovedRef.current = false;
        panStartRef.current = {
          mouseX: e.clientX,
          mouseY: e.clientY,
          panX: panRef.current.x,
          panY: panRef.current.y,
        };
        return;
      }

      // A left press on an agent may become a pick-up (see handleMouseMove)
      if (e.button === 0 && !isEditMode) {
        const pos = screenToWorld(e.clientX, e.clientY);
        const hitId = pos ? officeState.getCharacterAt(pos.worldX, pos.worldY) : null;
        const hit = hitId !== null ? officeState.characters.get(hitId) : undefined;
        grabRef.current =
          hit && !hit.isSubagent ? { id: hit.id, mouseX: e.clientX, mouseY: e.clientY } : null;
      }

      // Right-click in edit mode for erasing
      if (e.button === 2 && isEditMode) {
        const tile = screenToTile(e.clientX, e.clientY);
        if (tile && erasesOnRightClick(editorState)) {
          const layout = officeState.getLayout();
          if (tile.col >= 0 && tile.col < layout.cols && tile.row >= 0 && tile.row < layout.rows) {
            isEraseDraggingRef.current = true;
            onEditorEraseAction(tile.col, tile.row);
          }
        }
        return;
      }

      if (!isEditMode) return;

      // Rotate / delete buttons first. A press only sinks the button; it acts
      // on release over the same button (handleMouseUp), so sliding off cancels.
      const pos = screenToWorld(e.clientX, e.clientY);
      const button = pos ? selectionButtonAt(pos.deviceX, pos.deviceY) : null;
      if (button) {
        editorState.selectionButtonPressed = button;
        return;
      }

      const tile = screenToTile(e.clientX, e.clientY);

      // SELECT tool (or furniture tool with nothing selected): check for furniture hit to start drag
      const actAsSelect =
        editorState.activeTool === EditTool.SELECT ||
        (editorState.activeTool === EditTool.FURNITURE_PLACE && editorState.placing === null);
      if (actAsSelect && tile) {
        const hitFurniture = furnitureAt(officeState.getLayout(), tile.col, tile.row);
        if (hitFurniture) {
          // Start drag — record offset from furniture's top-left. Alt at press
          // time means "drag out a copy"; mousemove keeps it in sync after that.
          editorState.startDrag(
            hitFurniture.uid,
            tile.col,
            tile.row,
            tile.col - hitFurniture.col,
            tile.row - hitFurniture.row,
            e.altKey,
          );
          return;
        } else {
          // Clicked empty space — deselect
          editorState.clearSelection();
          onEditorSelectionChange();
        }
      }

      // Non-select tools: start paint drag
      editorState.isDragging = true;
      if (tile) {
        onEditorTileAction(tile.col, tile.row);
      }
    },
    [
      officeState,
      isEditMode,
      editorState,
      screenToTile,
      screenToWorld,
      onEditorTileAction,
      onEditorEraseAction,
      onEditorSelectionChange,
      selectionButtonAt,
      panRef,
    ],
  );

  const handleMouseUp = useCallback(
    (e: React.MouseEvent) => {
      if (e.button === 0 && grabRef.current) {
        grabRef.current = null;
        if (officeState.heldAgentId !== null) {
          const dropped = officeState.drop();
          suppressClickRef.current = true;
          const canvas = canvasRef.current;
          if (canvas) canvas.style.cursor = 'default';
          // Put down beside another agent: ask what it should pass on
          if (dropped && dropped.nextToId !== null) {
            transport.send({
              type: 'pairAgents',
              fromId: dropped.agentId,
              toId: dropped.nextToId,
            });
          } else if (dropped?.awayFromDesk) {
            // A working agent taken away from its computer: offer to interrupt it
            transport.send({ type: 'interruptAgent', id: dropped.agentId });
          }
          return;
        }
      }
      if (isPanningRef.current && e.button === panButtonRef.current) {
        isPanningRef.current = false;
        const canvas = canvasRef.current;
        if (canvas) canvas.style.cursor = isEditMode ? 'crosshair' : 'default';
        // A right click that never dragged, in the editor: put down the held
        // piece (or the Copy tool) / stop placing
        if (e.button === 2 && !panMovedRef.current && isEditMode) {
          if (editorState.activeTool === EditTool.FURNITURE_PICK) {
            editorState.activeTool = EditTool.FURNITURE_PLACE;
            editorState.clearGhost();
            onEditorSelectionChange();
          } else if (
            editorState.activeTool === EditTool.FURNITURE_PLACE &&
            editorState.placing !== null
          ) {
            editorState.placing = null;
            editorState.clearGhost();
            onEditorSelectionChange();
          }
          return;
        }
        // ...outside it: walk the selected agent there
        if (e.button === 2 && !panMovedRef.current && officeState.selectedAgentId !== null) {
          const tile = screenToTile(e.clientX, e.clientY);
          if (tile) officeState.walkToTile(officeState.selectedAgentId, tile.col, tile.row);
        }
        return;
      }
      if (e.button === 1) return;
      if (e.button === 2) {
        isEraseDraggingRef.current = false;
        // Close the in-progress stroke so the next stroke starts a fresh undo
        // entry instead of bundling into this one.
        editorState.endStroke();
        return;
      }

      // A rotate / delete press ends: act if released over the same button.
      if (editorState.selectionButtonPressed) {
        const pressed = editorState.selectionButtonPressed;
        editorState.selectionButtonPressed = null;
        const pos = screenToWorld(e.clientX, e.clientY);
        if (pos && selectionButtonAt(pos.deviceX, pos.deviceY) === pressed) {
          if (pressed === 'rotate') onRotateSelected();
          else onDeleteSelected();
        }
        return;
      }

      // Handle drag-to-move completion
      if (editorState.dragUid) {
        if (editorState.isDragMoving) {
          onDrop(
            editorState.dragUid,
            editorState.ghostCol - editorState.dragOffsetCol,
            editorState.ghostRow - editorState.dragOffsetRow,
            { duplicate: editorState.dragDuplicate },
          );
        } else {
          // Click (no movement) — toggle selection. Selecting also collapses
          // the open tool tab, so the toolbar shows the item's own controls.
          if (editorState.selectedFurnitureUid === editorState.dragUid) {
            editorState.clearSelection();
          } else {
            editorState.selectPlacedFurniture(editorState.dragUid);
          }
        }
        editorState.clearDrag();
        onEditorSelectionChange();
        const canvas = canvasRef.current;
        if (canvas) canvas.style.cursor = 'crosshair';
        return;
      }

      editorState.isDragging = false;
      // Releasing the mouse ends the stroke, so the next click starts a fresh
      // undo entry — one click-drag collapses to a single undo.
      editorState.endStroke();
    },
    [
      editorState,
      isEditMode,
      officeState,
      screenToTile,
      onDrop,
      onEditorSelectionChange,
      onRotateSelected,
      onDeleteSelected,
      screenToWorld,
      selectionButtonAt,
    ],
  );

  // Shared by mouse click and touch tap — both resolve a viewport point to a
  // character / pet / seat interaction.
  const performTap = useCallback(
    (clientX: number, clientY: number) => {
      const pos = screenToWorld(clientX, clientY);
      if (!pos) return;

      const hitId = officeState.getCharacterAt(pos.worldX, pos.worldY);
      if (hitId !== null) {
        // Dismiss any active bubble on click
        officeState.dismissBubble(hitId);
        // Two-step (mobile): first tap selects + follows so the status label
        // shows; only a repeat tap on the same character opens its terminal.
        // Deselection is tapping empty floor, as ever.
        if (tapSelectsFirst) {
          if (officeState.selectedAgentId === hitId) {
            onClick(hitId);
          } else {
            officeState.selectedAgentId = hitId;
            officeState.cameraFollowId = hitId;
          }
          return;
        }
        // Toggle selection: click same agent deselects, different agent selects
        if (officeState.selectedAgentId === hitId) {
          officeState.selectedAgentId = null;
          officeState.cameraFollowId = null;
        } else {
          officeState.selectedAgentId = hitId;
          officeState.cameraFollowId = hitId;
        }
        onClick(hitId); // still focus terminal
        return;
      }

      // Pet hit: toggle the heart bubble.
      const petId = officeState.getPetAt(pos.worldX, pos.worldY);
      if (petId !== null) {
        const pet = officeState.pets.find((p) => p.id === petId);
        if (pet?.bubbleType) {
          officeState.dismissPetBubble(petId);
        } else {
          officeState.showPetBubble(petId);
        }
        return;
      }

      // A notebook: what the agents beside it (or at the meeting) last said
      const notebook = officeState.notebookAt(pos.worldX, pos.worldY);
      if (notebook) {
        transport.send({ type: 'openNotebook', ids: notebook.ids, meeting: notebook.meeting });
        return;
      }

      // The meeting table, with agents at it: tell them all something
      const attendees = officeState.meetingAt(pos.worldX, pos.worldY);
      if (attendees && attendees.length > 0) {
        transport.send({ type: 'startMeeting', ids: attendees });
        return;
      }
      // Nobody at it: what agents asked to talk about (the outbox)
      if (attendees) {
        transport.send({ type: 'openOutbox' });
        return;
      }

      // A book: open that memory
      const book = officeState.bookAt(pos.worldX, pos.worldY);
      if (book) {
        transport.send({ type: 'openMemory', path: book.path });
        return;
      }

      // The whiteboard: read its notes and send them on
      if (officeState.whiteboardAt(pos.worldX, pos.worldY) !== null) {
        transport.send({ type: 'openWhiteboard' });
        return;
      }

      // The Copilot bot: open Copilot (its light says what it is up to)
      if (officeState.copilotAt(pos.worldX, pos.worldY) !== null) {
        transport.send({ type: 'openCopilot' });
        return;
      }

      // The wall calendar: the schedule (report, chart, update now)
      if (officeState.calendarAt(pos.worldX, pos.worldY) !== null) {
        transport.send({ type: 'openCalendar' });
        return;
      }

      // The guest book: the other machines' chats the office remembers
      if (officeState.guestbookAt(pos.worldX, pos.worldY) !== null) {
        transport.send({ type: 'openGuestbook' });
        return;
      }

      // A letter tray: the calls agents left in the outbox
      if (officeState.outboxAt(pos.worldX, pos.worldY) !== null) {
        transport.send({ type: 'openOutbox' });
        return;
      }

      // A window: Copilot's latest reply (its pigeon brings the finished ones)
      if (officeState.windowAt(pos.worldX, pos.worldY) !== null) {
        transport.send({ type: 'openCopilotReply' });
        return;
      }

      // A bookshelf: open the agents' memory
      if (officeState.bookshelfAt(pos.worldX, pos.worldY) !== null) {
        transport.send({ type: 'openMemory' });
        return;
      }

      // No agent hit — check seat click while agent is selected
      if (officeState.selectedAgentId !== null) {
        const selectedCh = officeState.characters.get(officeState.selectedAgentId);
        // Skip seat reassignment for sub-agents
        if (selectedCh && !selectedCh.isSubagent) {
          const tile = screenToTile(clientX, clientY);
          if (tile) {
            const seatId = officeState.getSeatAtTile(tile.col, tile.row);
            if (seatId) {
              const seat = officeState.seats.get(seatId);
              if (seat && selectedCh) {
                if (selectedCh.seatId === seatId) {
                  // Clicked own seat — send agent back to it
                  officeState.sendToSeat(officeState.selectedAgentId);
                  officeState.selectedAgentId = null;
                  officeState.cameraFollowId = null;
                  return;
                } else if (!seat.assigned) {
                  // Clicked available seat — reassign
                  officeState.reassignSeat(officeState.selectedAgentId, seatId);
                  officeState.selectedAgentId = null;
                  officeState.cameraFollowId = null;
                  transport.send({
                    type: 'saveAgentSeats',
                    seats: officeState.getPersistableSeats(),
                  });
                  return;
                }
              }
            }
          }
        }
        // Clicked empty space — deselect
        officeState.selectedAgentId = null;
        officeState.cameraFollowId = null;
      }
    },
    [officeState, onClick, screenToWorld, screenToTile, tapSelectsFirst],
  );

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (isEditMode) return; // handled by mouseDown/mouseUp
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      performTap(e.clientX, e.clientY);
    },
    [isEditMode, performTap],
  );

  const handleMouseLeave = useCallback(() => {
    isPanningRef.current = false;
    // Carried out of the office: put the agent down where it was last held
    grabRef.current = null;
    if (officeState.heldAgentId !== null) officeState.drop();
    editorState.selectionButtonHover = null;
    editorState.selectionButtonPressed = null;
    isEraseDraggingRef.current = false;
    editorState.isDragging = false;
    editorState.endStroke();
    editorState.clearDrag();
    editorState.ghostCol = -1;
    editorState.ghostRow = -1;
    officeState.hoveredAgentId = null;
    officeState.hoveredTile = null;
    setBookTip(null);
    setCopilotHover(null);

    // Reset cursor in non-edit mode so pointer doesn't get stuck after hovering a pet.
    if (!isEditMode) {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.style.cursor = 'default';
      }
    }
  }, [officeState, editorState, isEditMode]);

  // Alt tapped or released with the mouse already down flips the in-flight drag
  // between move and copy without waiting for the next mouse move — the rAF
  // loop redraws the ghost from editorState every frame, so no re-render here.
  // The cursor flips with it: a stationary pointer gets no mouse move to do it.
  useEffect(() => {
    if (!isEditMode) return;
    const syncAlt = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' || !editorState.dragUid) return;
      editorState.dragDuplicate = e.type === 'keydown';
      const canvas = canvasRef.current;
      if (canvas && editorState.isDragMoving) canvas.style.cursor = dragMoveCursor(editorState);
    };
    window.addEventListener('keydown', syncAlt);
    window.addEventListener('keyup', syncAlt);
    return () => {
      window.removeEventListener('keydown', syncAlt);
      window.removeEventListener('keyup', syncAlt);
    };
  }, [isEditMode, editorState]);

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    // No browser menu over the office. A right click walks the selected
    // agent on mouse up (handleMouseUp), so a right drag can pan instead.
    e.preventDefault();
  }, []);

  // Wheel: Ctrl+wheel to zoom, plain wheel/trackpad to pan
  const handleWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        // Accumulate scroll delta, step zoom when threshold crossed
        zoomAccumulatorRef.current += e.deltaY;
        if (Math.abs(zoomAccumulatorRef.current) >= ZOOM_SCROLL_THRESHOLD) {
          const delta = zoomAccumulatorRef.current < 0 ? 1 : -1;
          zoomAccumulatorRef.current = 0;
          const newZoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom + delta));
          if (newZoom !== zoom) {
            onZoomChange(newZoom);
          }
        }
      } else {
        // Pan via trackpad two-finger scroll or mouse wheel
        const dpr = window.devicePixelRatio || 1;
        officeState.breakCameraFollow();
        panRef.current = clampPan(
          panRef.current.x - e.deltaX * dpr,
          panRef.current.y - e.deltaY * dpr,
        );
      }
    },
    [zoom, onZoomChange, officeState, panRef, clampPan],
  );

  // Attach wheel listener with { passive: false } so preventDefault() works.
  // React's onWheel is passive by default in modern browsers.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

  // Arrow keys move the view (Shift: further), unless a text field or the
  // terminal has the keyboard.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const step: Record<string, [number, number]> = {
        ArrowLeft: [1, 0],
        ArrowRight: [-1, 0],
        ArrowUp: [0, 1],
        ArrowDown: [0, -1],
      };
      const dir = step[e.key];
      if (!dir || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest('input, textarea, select, [role="slider"], .xterm') !== null)
      ) {
        return;
      }
      e.preventDefault();
      const px =
        ARROW_PAN_STEP_PX *
        (e.shiftKey ? ARROW_PAN_FAST_MULTIPLIER : 1) *
        (window.devicePixelRatio || 1);
      officeState.breakCameraFollow();
      panRef.current = clampPan(panRef.current.x + dir[0] * px, panRef.current.y + dir[1] * px);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [officeState, panRef, clampPan]);

  // Touch: one-finger pan, two-finger pinch zoom, short tap = click.
  useCanvasTouchGestures({
    canvasRef,
    enabled: !isEditMode,
    zoom,
    onZoomChange,
    panRef,
    clampPan,
    onManualPan: () => officeState.breakCameraFollow(),
    onTap: performTap,
  });

  // Prevent default middle-click browser behavior (auto-scroll)
  const handleAuxClick = useCallback((e: React.MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  }, []);

  return (
    <div ref={containerRef} className="w-full h-full relative overflow-hidden bg-bg">
      <canvas
        ref={canvasRef}
        data-testid={OFFICE_CANVAS_TEST_ID}
        onMouseMove={handleMouseMove}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onClick={handleClick}
        onAuxClick={handleAuxClick}
        onMouseLeave={handleMouseLeave}
        onContextMenu={handleContextMenu}
        className="block touch-none"
      />
      {bookTip && (
        <div
          className="absolute pointer-events-none px-4 py-2 text-sm whitespace-nowrap"
          style={{
            left: bookTip.x + BOOK_TIP_OFFSET_PX,
            top: bookTip.y + BOOK_TIP_OFFSET_PX,
            background: 'var(--pixel-bg)',
            border: '2px solid var(--pixel-border)',
            boxShadow: 'var(--pixel-shadow)',
            color: 'var(--pixel-text)',
          }}
        >
          {bookTip.name}
        </div>
      )}
      {copilotHover && !isEditMode && (
        <CopilotBubble
          officeState={officeState}
          uid={copilotHover}
          container={containerRef.current}
          zoom={zoom}
          panRef={panRef}
        />
      )}
    </div>
  );
}
