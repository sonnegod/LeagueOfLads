import './PastChampionsPanel.css';

export default function PastRosterPicker({ title, players, playerIds, disabled, onMove, children }) {
  const selected = new Set(playerIds);
  return <fieldset className="championship-roster-picker" disabled={disabled}>
    <legend>{title}</legend>
    {children}
    <div className="championship-roster-lists">
      {[false, true].map(active => {
        const group = players.filter(player => selected.has(player.PlayerId) === active);
        return <section key={String(active)} aria-label={active ? 'Active players' : 'Available players'}>
          <h3>{active ? `Active players (${playerIds.length}/5)` : `Available players (${group.length})`}</h3>
          <ul>{group.map(player => <li key={player.PlayerId}>
            <button type="button" disabled={!active && playerIds.length >= 5}
              aria-label={`${active ? 'Remove' : 'Add'} ${player.PlayerName} (${player.PlayerId}) ${active ? 'from' : 'to'} active players`}
              onClick={() => onMove(player.PlayerId, !active)}>
              {active && <span aria-hidden="true">←</span>}
              <span className="championship-roster-player"><strong>{player.PlayerName}</strong>
                <small>{player.PlayerId} · {player.Games} {player.Games === 1 ? 'game' : 'games'}</small>
                {!!player.otherTeams?.length && <small>Also on {player.otherTeams.join(', ')}</small>}
              </span>
              {!active && <span aria-hidden="true">→</span>}
            </button>
          </li>)}</ul>
          {!group.length && <p className="past-champions-note">{active ? 'Move players here from the left.' : 'No other players.'}</p>}
        </section>;
      })}
    </div>
    <p role="status" className="past-champions-note">{playerIds.length}/5 selected.
      {playerIds.length !== 5 && ' Select five players to save.'}</p>
  </fieldset>;
}
