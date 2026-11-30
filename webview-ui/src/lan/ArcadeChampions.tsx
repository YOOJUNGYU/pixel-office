// The lounge arcade's #1 per game: a gold plate with a medal and sparkles over each
// cabinet, naming who holds the top score on the relay's hall of fame now.
import { type MutableRefObject, type RefObject, useEffect, useState } from 'react';

import { TRANSPORT_STATE_CONNECTED } from '../../../core/src/constants.js';
import { arcadeGameOf, type GameId } from '../../../core/src/lan.js';
import type { ArcadeBoard, OfficePersonMessage } from '../../../core/src/messages.js';
import {
  ARCADE_CHAMP_GAP_PX,
  ARCADE_CHAMP_PAD_PX,
  ARCADE_CHAMP_REFRESH_MS,
  ARCADE_CHAMP_TILE_PX,
  ARCADE_CHAMP_Z_INDEX,
} from '../constants.js';
import { onFrame } from '../office/engine/gameLoop.js';
import type { OfficeState } from '../office/engine/officeState.js';
import { overlayProjection } from '../office/projection.js';
import { TILE_SIZE } from '../office/types.js';
import { transport } from '../transport/index.js';
import { arcadeEvents, type Boards, championName } from './arcade.js';

interface Spot {
  game: GameId;
  /** Screen x of the cabinet's centre, y of its top edge. */
  x: number;
  y: number;
  /** Room for the name (unscaled px): the cabinets stand 2 tiles apart. */
  width: number;
  /** Zooms with the map: drawn for a tile of ARCADE_CHAMP_TILE_PX screen px. */
  scale: number;
}

interface ArcadeChampionsProps {
  officeState: OfficeState;
  people: OfficePersonMessage[];
  containerRef: RefObject<HTMLDivElement | null>;
  zoom: number;
  panRef: MutableRefObject<{ x: number; y: number }>;
  /** On the relay, a new score is pushed the moment it lands (`arcadeBoard`); without it
   *  (team office, relay down) the boards are polled. */
  relayConnected: boolean;
}

const askBoards = () => {
  if (transport.state === TRANSPORT_STATE_CONNECTED) transport.send({ type: 'openArcade' });
};

export function ArcadeChampions({
  officeState,
  people,
  containerRef,
  zoom,
  panRef,
  relayConnected,
}: ArcadeChampionsProps) {
  const [boards, setBoards] = useState<Boards | null>(null);
  useEffect(() => {
    const onBoard = (e: Event) => {
      const b = ((e as MessageEvent).data as ArcadeBoard).boards;
      if (b) setBoards(b); // relay unreachable: keep the last champions
    };
    arcadeEvents.addEventListener('arcadeBoard', onBoard);
    const off = transport.onStateChange((s) => {
      if (s === TRANSPORT_STATE_CONNECTED) askBoards();
    });
    return () => {
      arcadeEvents.removeEventListener('arcadeBoard', onBoard);
      off();
    };
  }, []);
  // Once at start and whenever the relay (re)connects (pushes missed while it was down);
  // polled only while off the relay.
  useEffect(() => {
    askBoards();
    if (relayConnected) return;
    const timer = setInterval(askBoards, ARCADE_CHAMP_REFRESH_MS);
    return () => clearInterval(timer);
  }, [relayConnected]);

  const [spots, setSpots] = useState<Spot[]>([]);
  useEffect(() => {
    let key = '';
    const update = () => {
      const el = containerRef.current;
      if (!el) return;
      const layout = officeState.getLayout();
      const p = overlayProjection(
        layout,
        el.getBoundingClientRect(),
        zoom,
        panRef.current,
        window.devicePixelRatio || 1,
      );
      const tile = p.toScreenX(TILE_SIZE) - p.toScreenX(0);
      const scale = tile / ARCADE_CHAMP_TILE_PX;
      const next: Spot[] = [];
      for (const f of layout.furniture) {
        const game = arcadeGameOf(f.type);
        if (!game) continue;
        next.push({
          game,
          x: Math.round(p.toScreenX((f.col + 0.5) * TILE_SIZE)),
          y: Math.round(p.toScreenY(f.row * TILE_SIZE)) - ARCADE_CHAMP_GAP_PX,
          width: ARCADE_CHAMP_TILE_PX * 2 - ARCADE_CHAMP_PAD_PX,
          scale,
        });
      }
      const k = JSON.stringify(next);
      if (k !== key) {
        key = k;
        setSpots(next);
      }
    };
    update();
    return onFrame(update);
  }, [officeState, containerRef, zoom, panRef]);

  if (!boards) return null;
  return (
    <>
      {spots.map((s) => {
        const top = boards[s.game][0];
        if (!top) return null;
        const name = championName(top, people);
        return (
          <div
            key={`${s.game}:${s.x}:${s.y}`}
            data-arcade-champ={s.game}
            className="absolute select-none pointer-events-none"
            style={{
              left: s.x,
              top: s.y,
              transform: `translate(-50%, -100%) scale(${s.scale})`,
              transformOrigin: 'bottom center',
              zIndex: ARCADE_CHAMP_Z_INDEX,
            }}
          >
            <div className="flex flex-col items-center">
              <span aria-hidden className="champ-medal">
                🥇
              </span>
              <div className="champ-tag px-3 whitespace-nowrap">
                <span aria-hidden className="champ-spark">
                  ✦
                </span>
                <span aria-hidden className="champ-spark">
                  ✦
                </span>
                <span aria-hidden className="champ-spark">
                  ✦
                </span>
                <span aria-hidden className="champ-spark">
                  ✦
                </span>
                <span className="block truncate" style={{ maxWidth: s.width }}>
                  {name}
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
