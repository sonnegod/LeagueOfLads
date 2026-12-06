// src/components/tiebreakers/TieBreakerTable.jsx
import React, { useEffect, useState } from "react";
import { Link } from 'react-router-dom';
import './CurrentLeaderboardTable.css';
import '../styles/qualification.css';

const qualificationKey = [
  ['upper', 'UB', 'Upper bracket'],
  ['lower', 'LB', 'Lower bracket'],
  ['eliminated', 'ELIM', 'Eliminated'],
];

export default function TieBreakerTable({ teams, leagueId, recordedMatches=null }) {
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);

  // ------------------------------------------------------
  // Load all tiebreaker matches
  // ------------------------------------------------------
  useEffect(() => {
    if(recordedMatches!==null)return;
    const controller=new AbortController();
    async function load() {
      try {
        const url = leagueId
          ? `/api/tiebreakerMatches?leagueId=${leagueId}`
          : "/api/tiebreakerMatches";
        const res = await fetch(url,{signal:controller.signal});
        const data = await res.json();

        if(!controller.signal.aborted)setMatches(data || []);
      } catch (err) {
        if(!controller.signal.aborted)console.error("TieBreaker match load error:", err);
      } finally {
        if(!controller.signal.aborted)setLoading(false);
      }
    }
    load();
    return()=>controller.abort();
  }, [leagueId,recordedMatches]);

  if (loading&&recordedMatches===null) return <p>Loading tiebreaker data...</p>;
  if (!teams || teams.length === 0) return <p>No tiebreaker teams available.</p>;
  const outcomes = new Set(teams.map(team => team.Qualification));
  const legend = qualificationKey.filter(([kind]) => outcomes.has(kind));

  // ------------------------------------------------------
  // Build H2H map
  // ------------------------------------------------------
  const h2hMap = {};
  for (const m of recordedMatches??matches) {
    const k1 = `${m.TeamA}-${m.TeamB}`;
    const k2 = `${m.TeamB}-${m.TeamA}`;

    h2hMap[k1] = m;
    h2hMap[k2] = {
      TeamA: m.TeamB,
      TeamB: m.TeamA,
      WinsA: m.WinsB,
      WinsB: m.WinsA
    };
  }

  return (
    <div className="tiebreaker-pool-tables" style={wrapper}>
      {/* LEFT SIDE — Standings */}
      <section className="leaderboard-group-card tiebreaker-standings-card" aria-label="Tiebreaker standings">

        <table className="leaderboard-standings">
          <thead>
            <tr>
              <th scope="col">Team</th>
              <th scope="col" title="Series wins">Wins</th>
              <th scope="col" title="Series losses">Losses</th>
              <th scope="col">Neustadtl</th>
            </tr>
          </thead>

          <tbody>
            {teams.map((t) => {
              const kind = ['upper', 'lower', 'eliminated'].includes(t.Qualification) ? t.Qualification : null;
              return <tr key={t.TeamId} className={kind ? `leaderboard-qualification-${kind} qualification-${kind}` : undefined}>
                <th scope="row"><Link to={`/team/${t.TeamId}`}>{t.TeamName}</Link></th>
                <td>{t.SeriesWins ?? '—'}</td><td>{t.SeriesLosses ?? '—'}</td><td>{t.Neustadtl ?? '—'}</td>
              </tr>
            })}
          </tbody>
        </table>
        {legend.length > 0 && <ul className="leaderboard-qualification-key tiebreaker-qualification-key" aria-label="Tiebreaker qualification color key">
          {legend.map(([kind, label, description]) => <li key={kind} className={`qualification-${kind}`}>
            <span className="leaderboard-qualification-swatch" aria-hidden="true" />
            <abbr title={description}>{label}</abbr>
          </li>)}
        </ul>}
      </section>

      {/* RIGHT SIDE — Matrix */}
      <div style={right}>

        <table className="leaderboard-h2h-table" style={tableStyle} aria-label="Tiebreaker head-to-head results">
          <thead>
            <tr>
              <th style={thSmall}></th>
              {teams.map((t) => (
                <th key={t.TeamId} style={thSmall}>
                  {t.TeamName}
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {teams.map((row) => (
              <tr key={row.TeamId}>
                <th style={thSmall}>{row.TeamName}</th>

                {teams.map((col) => {
                  if (row.TeamId === col.TeamId)
                    return (
                      <td
                        key={col.TeamId}
                        className="leaderboard-h2h-diagonal" style={tdSmall}
                      >
                        —
                      </td>
                    );

                  const key = `${row.TeamId}-${col.TeamId}`;
                  const result = h2hMap[key];

                  const winsRow = result?.WinsA || 0;
                  const winsCol = result?.WinsB || 0;
                  const resultClass = winsRow > winsCol ? 'leaderboard-h2h-win'
                    : winsRow < winsCol ? 'leaderboard-h2h-loss'
                    : winsRow > 0 ? 'leaderboard-h2h-tie' : 'leaderboard-h2h-unplayed';

                  return (
                    <td key={col.TeamId} className={resultClass} style={tdSmall}>
                      {winsRow}–{winsCol}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------------- Styles ---------------------- */

const wrapper = {
  display: "grid",
  gridTemplateColumns: "0.5fr 1fr",
  gap: "24px",
  marginTop: "1rem",
};

const right = {};

const tableStyle = {
  width: "100%",
  borderCollapse: "collapse",
  tableLayout: "fixed", // ⭐ forces equal column sizes
};

const thSmall = {
  border: "1px solid var(--border, #334155)",
  padding: "6px",
  fontSize: "11px",      // ⭐ matches matrix header to name font size
  textAlign: "center",
  wordBreak: "keep-all",
  whiteSpace: "normal",
};

const tdSmall = {
  border: "1px solid var(--border, #334155)",
  padding: "6px",
  fontSize: "11px",
  textAlign: "center",
};
