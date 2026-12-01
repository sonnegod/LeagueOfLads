import { useMemo, useRef, useState } from 'react';
import {mapStructures,playerPositionToPercent} from '../utils/dotaMapGeometry';

const MINIMAP_SRC = '/maps/dota_minimap.png?v=7.42';
const MARKER_STORAGE_KEY = 'leagueOfLadsDotaMapMarkerPositions:7.42';

function bitActive(value, bit) {
  const number = Number(value);
  if (!Number.isFinite(number)) return false;
  return (number & (1 << bit)) !== 0;
}

function getStateForMarker(marker, states) {
  if (marker.side === 'radiant' && marker.type === 'barracks') return states.radiantBarracksState;
  if (marker.side === 'dire' && marker.type === 'barracks') return states.direBarracksState;
  if (marker.side === 'radiant') return states.radiantTowerState;
  return states.direTowerState;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function markerId(marker) {
  return `${marker.type}-${marker.side}-${marker.bit}-${marker.label}`;
}

function loadSavedPositions() {
  if (typeof window === 'undefined') return {};

  try {
    return JSON.parse(window.localStorage.getItem(MARKER_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePositions(positions) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(MARKER_STORAGE_KEY, JSON.stringify(positions));
}

function StructureMarker({ marker, states, draggable, dragging, onPointerDown }) {
  const alive = bitActive(getStateForMarker(marker, states), marker.bit);
  const radiant = marker.side === 'radiant';
  const barracks = marker.type === 'barracks';

  return (
    <span
      title={`${marker.label}: ${alive ? 'standing' : 'destroyed'}`}
      style={{
        ...markerStyle,
        ...(barracks ? barracksMarkerStyle : towerMarkerStyle),
        ...(draggable ? draggableMarkerStyle : {}),
        ...(dragging ? draggingMarkerStyle : {}),
        left: `${marker.x}%`,
        top: `${marker.y}%`,
        background: alive ? (radiant ? '#42e6a4' : '#ff6b6b') : '#241719',
        borderColor: alive ? (radiant ? '#c4ffe4' : '#ffd1d1') : '#75545a',
        boxShadow: alive
          ? `0 0 10px ${radiant ? 'rgba(66, 230, 164, 0.8)' : 'rgba(255, 107, 107, 0.8)'}`
          : 'none',
        opacity: alive ? 1 : 0.55,
      }}
      onPointerDown={draggable ? (event) => onPointerDown(event, marker.id) : undefined}
    />
  );
}

function PlayerMarker({ player }) {
  const position = playerPositionToPercent(player);
  if (!position) return null;

  const radiant = Number(player.team) === 0;
  const heroId = Number(player.hero_id);
  const hasHero = Number.isFinite(heroId) && heroId > 0;

  return (
    <span
      style={{
        ...playerMarkerStyle,
        left: `${position.x}%`,
        top: `${position.y}%`,
        borderColor: radiant ? '#0f6b48' : '#7b2222',
      }}
    >
      {hasHero ? (
        <img
          src={`/heroes/icons/${heroId}.png`}
          alt=""
          style={playerHeroIconStyle}
          onError={(event) => {
            event.currentTarget.style.display = 'none';
          }}
        />
      ) : (
        <span style={{ ...playerFallbackDotStyle, background: radiant ? '#9dffd2' : '#ff9a9a' }} />
      )}
    </span>
  );
}

export default function DotaMapState({
  radiantTowerState,
  direTowerState,
  radiantBarracksState,
  direBarracksState,
  players = [],
}) {
  const mapWrapRef = useRef(null);
  const [savedPositions, setSavedPositions] = useState(loadSavedPositions);
  const [draggingMarkerId, setDraggingMarkerId] = useState(null);
  const showDebugGrid =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('mapDebug') === '1';
  const states = {
    radiantTowerState,
    direTowerState,
    radiantBarracksState,
    direBarracksState,
  };
  const baseMarkers = useMemo(() => mapStructures.map((marker) => ({ ...marker, id: markerId(marker) })), []);
  const markers = useMemo(() => baseMarkers.map((marker) => ({
    ...marker,
    ...(savedPositions[marker.id] || {}),
  })), [baseMarkers, savedPositions]);
  const exportText = useMemo(() => JSON.stringify(
    markers.map(({ id, side, type, bit, label, x, y }) => ({ id, side, type, bit, label, x, y })),
    null,
    2
  ), [markers]);

  function updateMarkerPosition(event, markerIdToUpdate) {
    const rect = mapWrapRef.current?.getBoundingClientRect();
    if (!rect) return;

    const nextPosition = {
      x: Number(clamp(((event.clientX - rect.left) / rect.width) * 100, 0, 100).toFixed(1)),
      y: Number(clamp(((event.clientY - rect.top) / rect.height) * 100, 0, 100).toFixed(1)),
    };

    setSavedPositions((current) => {
      const next = {
        ...current,
        [markerIdToUpdate]: nextPosition,
      };
      savePositions(next);
      return next;
    });
  }

  function handlePointerDown(event, markerIdToDrag) {
    event.preventDefault();
    event.stopPropagation();
    setDraggingMarkerId(markerIdToDrag);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    updateMarkerPosition(event, markerIdToDrag);
  }

  function handlePointerMove(event) {
    if (!draggingMarkerId) return;
    updateMarkerPosition(event, draggingMarkerId);
  }

  function stopDragging() {
    setDraggingMarkerId(null);
  }

  function resetSavedPositions() {
    setSavedPositions({});
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(MARKER_STORAGE_KEY);
    }
  }

  return (
    <div style={panelStyle}>
      <div
        ref={mapWrapRef}
        data-map-wrap
        style={mapWrapStyle}
        onPointerMove={showDebugGrid ? handlePointerMove : undefined}
        onPointerUp={showDebugGrid ? stopDragging : undefined}
        onPointerCancel={showDebugGrid ? stopDragging : undefined}
        onPointerLeave={showDebugGrid ? stopDragging : undefined}
      >
        <img src={MINIMAP_SRC} alt="Dota 2 minimap — patch 7.42" style={mapImageStyle} />
        <div style={overlayStyle}>
          {showDebugGrid && <CoordinateGrid />}
          {markers.map((marker) => (
            <StructureMarker
              key={`${marker.side}-${marker.type}-${marker.bit}-${marker.label}`}
              marker={marker}
              states={states}
              draggable={showDebugGrid}
              dragging={draggingMarkerId === marker.id}
              onPointerDown={handlePointerDown}
            />
          ))}
          {players.map((player) => (
            <PlayerMarker
              key={`${player.team}-${player.account_id}-${player.player_slot}`}
              player={player}
            />
          ))}
        </div>
      </div>
      {showDebugGrid && (
        <div style={debugPanelStyle}>
          <div style={debugHeaderStyle}>
            <strong>Map Marker Editor</strong>
            <button type="button" onClick={resetSavedPositions} style={debugButtonStyle}>
              Reset local positions
            </button>
          </div>
          <div style={debugHintStyle}>
            Drag markers to tune coordinates. Positions save in this browser automatically.
            Copy this export when it looks right.
          </div>
          <textarea readOnly value={exportText} style={debugTextareaStyle} />
        </div>
      )}
    </div>
  );
}

function CoordinateGrid() {
  const ticks = Array.from({ length: 9 }, (_, index) => (index + 1) * 10);

  return (
    <>
      {ticks.map((tick) => (
        <span key={`x-${tick}`} style={{ ...gridLineStyle, left: `${tick}%`, top: 0, bottom: 0 }} />
      ))}
      {ticks.map((tick) => (
        <span key={`y-${tick}`} style={{ ...gridLineStyle, top: `${tick}%`, left: 0, right: 0 }} />
      ))}
      {ticks.map((tick) => (
        <span key={`label-x-${tick}`} style={{ ...gridLabelStyle, left: `${tick}%`, top: 4 }}>
          {tick}
        </span>
      ))}
      {ticks.map((tick) => (
        <span key={`label-y-${tick}`} style={{ ...gridLabelStyle, left: 4, top: `${tick}%` }}>
          {tick}
        </span>
      ))}
    </>
  );
}

const panelStyle = {
  display: 'grid',
  justifyItems: 'center',
  gap: '10px',
};

const mapWrapStyle = {
  position: 'relative',
  width: 'min(100%, 520px)',
  aspectRatio: '1 / 1',
  borderRadius: '14px',
  overflow: 'hidden',
  border: '1px solid rgba(255, 255, 255, 0.14)',
  boxShadow: '0 18px 45px rgba(0, 0, 0, 0.35)',
  background: '#111',
};

const mapImageStyle = {
  width: '100%',
  height: '100%',
  objectFit: 'cover',
  display: 'block',
};

const overlayStyle = {
  position: 'absolute',
  inset: 0,
};

const gridLineStyle = {
  position: 'absolute',
  borderLeft: '1px solid rgba(255, 255, 255, 0.2)',
  borderTop: '1px solid rgba(255, 255, 255, 0.2)',
  pointerEvents: 'none',
};

const gridLabelStyle = {
  position: 'absolute',
  transform: 'translate(-50%, -50%)',
  padding: '1px 3px',
  borderRadius: '3px',
  background: 'rgba(0, 0, 0, 0.65)',
  color: '#fff',
  fontSize: '10px',
  fontWeight: 800,
  pointerEvents: 'none',
};

const markerStyle = {
  position: 'absolute',
  transform: 'translate(-50%, -50%)',
  border: '2px solid',
  transition: 'opacity 160ms ease, transform 160ms ease',
  touchAction: 'none',
  userSelect: 'none',
};

const draggableMarkerStyle = {
  cursor: 'grab',
};

const draggingMarkerStyle = {
  cursor: 'grabbing',
  transform: 'translate(-50%, -50%) scale(1.35)',
  zIndex: 2,
};

const towerMarkerStyle = {
  width: '12px',
  height: '12px',
  borderRadius: '999px',
};

const barracksMarkerStyle = {
  width: '10px',
  height: '10px',
  borderRadius: '3px',
};

const playerMarkerStyle = {
  position: 'absolute',
  width: '18px',
  height: '18px',
  borderRadius: '999px',
  border: '2px solid',
  transform: 'translate(-50%, -50%)',
  boxShadow: '0 0 8px rgba(0, 0, 0, 0.9)',
  zIndex: 3,
  pointerEvents: 'none',
  overflow: 'hidden',
  background: '#111',
  display: 'grid',
  placeItems: 'center',
};

const playerHeroIconStyle = {
  width: '100%',
  height: '100%',
  objectFit: 'cover',
  display: 'block',
};

const playerFallbackDotStyle = {
  width: '8px',
  height: '8px',
  borderRadius: '999px',
};

const debugPanelStyle = {
  width: 'min(100%, 620px)',
  border: '1px solid rgba(255, 255, 255, 0.16)',
  borderRadius: '10px',
  padding: '10px',
  background: 'rgba(0, 0, 0, 0.28)',
};

const debugHeaderStyle = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '10px',
  marginBottom: '6px',
};

const debugHintStyle = {
  color: 'var(--muted-text, #9aa0b4)',
  fontSize: '0.82rem',
  marginBottom: '8px',
};

const debugButtonStyle = {
  padding: '4px 8px',
  borderRadius: '6px',
  border: '1px solid rgba(255, 255, 255, 0.25)',
  background: 'rgba(255, 255, 255, 0.08)',
  color: 'inherit',
  cursor: 'pointer',
};

const debugTextareaStyle = {
  width: '100%',
  minHeight: '180px',
  boxSizing: 'border-box',
  borderRadius: '8px',
  border: '1px solid rgba(255, 255, 255, 0.16)',
  background: 'rgba(0, 0, 0, 0.35)',
  color: '#e6e6e6',
  fontFamily: 'monospace',
  fontSize: '0.78rem',
  padding: '8px',
  resize: 'vertical',
};
