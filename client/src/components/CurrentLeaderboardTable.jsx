import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import useMatchResultsRevision from '../hooks/useMatchResultsRevision';
import {normalizeLeagueRules} from '../../../config/leagueRules.js';
import TiebreakerInfo from './TiebreakerInfo';
import LeagueTeamRosterPreview from './LeagueTeamRosterPreview';
import { useReport } from './PerformanceUI';
import {qualificationStyle} from '../utils/qualificationStyle';
import '../styles/qualification.css';
import './CurrentLeaderboardTable.css';

const qualificationKey=[
  ['upper','UB','Upper bracket'],
  ['tiebreaker-upper','UB Tiebreaker','Upper bracket tiebreaker'],
  ['lower','LB','Lower bracket'],
  ['tiebreaker-lower','LB Tiebreaker','Lower bracket tiebreaker'],
  ['eliminated','ELIM','Eliminated'],
];

export default function CurrentLeagueSeries({ leagueId }) {
  const resultsRevision=useMatchResultsRevision();
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [rostersRequested, setRostersRequested] = useState(false);
  const rosterReport = useReport(rostersRequested && leagueId ? `/api/leagues/${leagueId}/teamRosters` : null);
  const rosters = new Map((rosterReport.data?.groups || []).flatMap(group => group.teams).map(team => [teamKey(team), team]));
  const [selectedGroupId, setSelectedGroupId] = useState(null);
  const [matrixPhase, setMatrixPhase] = useState('closed');
  const [selectedCardSize, setSelectedCardSize] = useState(null);
  const cardNodes = useRef(new Map());
  const movingCard = useRef(null);
  const cardAnimation = useRef(null);
  const closeTimer = useRef(null);
  const motionLayer = useRef(null);
  const motionClones = useRef([]);
  const originalCards = useRef(new Map());
  const keyNode = useRef(null);
  const originalKey = useRef(null);
  const keyMotion = useRef(null);
  const keyStart = useRef(null);

  useEffect(() => () => {
    clearTimeout(closeTimer.current);
    cardAnimation.current?.cancel();
    clearMotionClones(motionClones);
    clearKeyMotion(keyMotion);
  }, []);

  useEffect(() => {
    async function fetchMatches() {
      try {
        const url = leagueId
          ? `/api/currentLeaderboard?leagueId=${leagueId}`
          : '/api/currentLeaderboard';
        const res = await fetch(url);
        const data = await res.json();
        setGroups(data || []);
      } catch (err) {
        console.error(err);
        setGroups([]);
      } finally {
        setLoading(false);
      }
    }
    fetchMatches();
  }, [leagueId,resultsRevision]);

  const selectedGroup = groups.find(group => group.GroupId === selectedGroupId) || groups[0];
  const showMatrix = matrixPhase === 'open' && selectedGroup?.GroupId === selectedGroupId;

  useLayoutEffect(() => {
    if(matrixPhase==='closed')clearKeyMotion(keyMotion);
    if(matrixPhase==='open'&&keyStart.current&&keyNode.current&&selectedCardSize){
      const start=keyStart.current;keyStart.current=null;
      const workspace=keyNode.current.closest('.leaderboard-workspace');
      const card=cardNodes.current.get(selectedGroupId);
      if(workspace&&card&&motionLayer.current){
        const target=compactKeyTarget(card,selectedCardSize.width,workspace,motionLayer.current);
        animateKey(keyNode.current,target,motionLayer.current,workspace,workspace.getBoundingClientRect(),keyMotion,start,true);
      }
    }
    const previous = movingCard.current;
    movingCard.current = null;
    if (!previous || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const card = cardNodes.current.get(previous.groupId);
    if (!card) return;

    const next = card.getBoundingClientRect();
    const deltaX = previous.left - next.left;
    const deltaY = previous.top - next.top;
    if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) return;

    cardAnimation.current?.cancel();
    cardAnimation.current = card.animate(
      [
        { transform: `translate(${deltaX}px, ${deltaY}px)` },
        { transform: 'translate(0, 0)' }
      ],
      { duration: 820, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'backwards' }
    );
  }, [matrixPhase, selectedGroupId,selectedCardSize]);

  function toggleMatrix(groupId, event) {
    const workspace = event.currentTarget.closest('.leaderboard-workspace');
    const workspaceRect = workspace?.getBoundingClientRect();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const keyFrom=!reduceMotion&&keyNode.current&&workspaceRect
      ?captureKeyLayout(keyMotion.current?.frame||keyNode.current,workspaceRect):null;
    clearKeyMotion(keyMotion);

    if (selectedGroupId === groupId && matrixPhase === 'open') {
      cardAnimation.current?.cancel();
      clearMotionClones(motionClones);

      const selectedCard = cardNodes.current.get(groupId);
      const selectedRect = selectedCard?.getBoundingClientRect();
      const originalRect = originalCards.current.get(groupId);
      if (!reduceMotion && selectedCard && selectedRect && originalRect && workspaceRect) {
        if(keyNode.current&&originalKey.current&&motionLayer.current){
          animateKey(keyNode.current,originalKey.current,motionLayer.current,workspace,workspaceRect,keyMotion,keyFrom);
        }
        const targetLeft = workspaceRect.left + originalRect.left;
        const targetTop = workspaceRect.top + originalRect.top;
        cardAnimation.current = selectedCard.animate(
          [
            { transform: 'translate(0, 0)' },
            { transform: `translate(${targetLeft - selectedRect.left}px, ${targetTop - selectedRect.top}px)` }
          ],
          { duration: 820, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' }
        );

        for (const [otherGroupId, destination] of originalCards.current) {
          if (otherGroupId === groupId) continue;
          const otherCard = cardNodes.current.get(otherGroupId);
          if (!otherCard || !motionLayer.current) continue;

          const clone = createMotionClone(otherCard, destination, motionLayer.current);
          const deltaX = selectedRect.left - (workspaceRect.left + destination.left);
          const deltaY = selectedRect.top - (workspaceRect.top + destination.top);
          const animation = clone.animate(
            [
              { transform: `translate(${deltaX}px, ${deltaY}px) scale(.78)`, opacity: 0 },
              { transform: 'translate(0, 0) scale(1)', opacity: 1 }
            ],
            { duration: 820, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' }
          );
          motionClones.current.push({ clone, animation });
        }
      }

      movingCard.current = null;
      setMatrixPhase('closing');
      clearTimeout(closeTimer.current);
      closeTimer.current = setTimeout(() => {
        const card = cardNodes.current.get(groupId);
        if (card) {
          const { left, top } = card.getBoundingClientRect();
          movingCard.current = { groupId, left, top };
        }
        cardAnimation.current?.cancel();
        cardAnimation.current = null;
        clearMotionClones(motionClones);
        setMatrixPhase('closed');
      }, reduceMotion ? 0 : 840);
    } else {
      keyStart.current=keyFrom;
      clearTimeout(closeTimer.current);
      clearMotionClones(motionClones);
      cardAnimation.current?.cancel();
      cardAnimation.current = null;
      if (selectedGroupId === groupId && matrixPhase === 'closing') {
        setMatrixPhase('open');
        return;
      }

      const card = event.currentTarget.closest('.leaderboard-group-card');
      if (card) {
        const { left, top, width, height } = card.getBoundingClientRect();
        movingCard.current = { groupId, left, top };
        setSelectedCardSize({ width, height });
      }
      if (workspaceRect) {
        if(keyNode.current){
          const rect=keyNode.current.getBoundingClientRect();
          originalKey.current={left:rect.left-workspaceRect.left,top:rect.top-workspaceRect.top,
            width:rect.width,workspaceHeight:workspaceRect.height};
        }
        originalCards.current = new Map(
          [...cardNodes.current].map(([id, node]) => {
            const rect = node.getBoundingClientRect();
            return [id, {
              left: rect.left - workspaceRect.left,
              top: rect.top - workspaceRect.top,
              width: rect.width,
              height: rect.height
            }];
          })
        );

        if (!reduceMotion && motionLayer.current) {
          for (const [otherGroupId, position] of originalCards.current) {
            if (otherGroupId === groupId) continue;
            const otherCard = cardNodes.current.get(otherGroupId);
            if (!otherCard) continue;

            const clone = createMotionClone(otherCard, position, motionLayer.current);
            const animation = clone.animate(
              [
                { transform: 'translate(0, 0) scale(1)', opacity: 1 },
                { transform: `translate(${-position.left}px, ${-position.top}px) scale(.78)`, opacity: 0 }
              ],
              { duration: 820, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' }
            );
            motionClones.current.push({ clone, animation });
            animation.onfinish = () => {
              clone.remove();
              motionClones.current = motionClones.current.filter(item => item.clone !== clone);
            };
          }
        }
      }
      setSelectedGroupId(groupId);
      setMatrixPhase('open');
    }
  }

  return (
    <div className={`leaderboard-workspace${showMatrix ? ' is-expanded' : ''}${matrixPhase === 'closing' ? ' is-closing' : ''}`}>
      <div className="leaderboard-group-column" style={selectedCardSize?{'--leaderboard-card-start-width':`${selectedCardSize.width}px`}:undefined}>
      <div className="leaderboard-groups">
        {loading && <div className="leaderboard-loading">Loading leaderboard...</div>}
        {groups.map(group => {
          const isSelected = matrixPhase !== 'closed' && selectedGroupId === group.GroupId;
          const pools=normalizeLeagueRules(group.rules||{}).QualificationPlan?.tiebreakers||[];

          return (
            <section
              key={group.GroupId}
              ref={node => {
                if (node) cardNodes.current.set(group.GroupId, node);
                else cardNodes.current.delete(group.GroupId);
              }}
              className={`leaderboard-group-card${isSelected ? ' is-selected' : ''}`}
              style={isSelected && selectedCardSize
                ? {
                    '--leaderboard-card-start-width': `${selectedCardSize.width}px`,
                    '--leaderboard-card-start-height': `${selectedCardSize.height}px`
                  }
                : undefined}
            >
              <div className="leaderboard-group-heading">
                <div>
                  <span className="leaderboard-group-eyebrow">Group standings</span>
                  <h3>{group.GroupName || `Group ${group.GroupId}`}</h3>
                </div>
                <div className="leaderboard-heading-actions">
                  <span className="leaderboard-team-count">{group.groupTeams.length} teams</span>
                  <button
                    type="button"
                    className="leaderboard-matrix-toggle"
                    aria-expanded={showMatrix && isSelected}
                    aria-controls="leaderboard-active-matrix"
                    onClick={event => toggleMatrix(group.GroupId, event)}
                  >
                    {showMatrix && isSelected ? 'Hide H2H Matrix' : 'Show H2H Matrix'}
                  </button>
                </div>
              </div>

              <table className="leaderboard-standings">
                  <thead>
                    <tr>
                      <th scope="col">Team</th>
                      <th scope="col" title="Wins" aria-label="Wins">{isSelected ? 'W' : 'Wins'}</th>
                      <th scope="col" title="Losses" aria-label="Losses">{isSelected ? 'L' : 'Losses'}</th>
                      <th scope="col" title="Neustadtl" aria-label="Neustadtl">{isSelected ? 'N' : 'Neustadtl'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.groupTeams.map(team => {
                      const pool=pools.find(pool=>pool.id===team.TiebreakerId);
                      const kind=qualificationStyle(team.Qualification,pool);
                      return (
                      <tr
                        key={teamKey(team)}
                        className={team.Qualification
                          ? `leaderboard-qualification-${kind} qualification-${kind}`
                          : undefined}
                      >
                        <th scope="row">
                          <LeagueTeamRosterPreview team={team} roster={rosters.get(teamKey(team))}
                            report={rosterReport} onRequest={() => setRostersRequested(true)} />
                          {team.TiebreakerName&&<small className="leaderboard-tiebreaker-name"><span>{team.TiebreakerName}</span>
                            {pool&&<TiebreakerInfo pool={pool}/>}</small>}
                        </th>
                        <td>{team.Wins}</td>
                        <td>{team.Losses}</td>
                        <td>{team.Score}</td>
                      </tr>
                    );})}
                  </tbody>
              </table>
            </section>
          );
        })}
      </div>
      {groups.length>0&&<ul ref={keyNode} className="leaderboard-qualification-key" aria-label="Group qualification color key">
        {qualificationKey.map(([kind,label,description])=><li key={kind} className={`qualification-${kind}`}>
          <span className="leaderboard-qualification-swatch" aria-hidden="true"/>
          <abbr title={description}>{label}</abbr>
        </li>)}
      </ul>}
      </div>
      {selectedGroup && (
        <div className="leaderboard-matrix-stage" aria-hidden={!showMatrix}>
          <section key={selectedGroup.GroupId} id="leaderboard-active-matrix" className="leaderboard-h2h-panel">
            <div className="leaderboard-matrix-heading">
              <div>
                <span className="leaderboard-group-eyebrow">{selectedGroup.GroupName || `Group ${selectedGroup.GroupId}`}</span>
                <h4>Head to head</h4>
              </div>
              <span>Columns match row numbers</span>
            </div>
            {buildH2HMatrix(selectedGroup)}
          </section>
        </div>
      )}
      <div ref={motionLayer} className="leaderboard-motion-layer" aria-hidden="true" />
    </div>
  );
}

function clearKeyMotion(ref) {
  if(!ref.current)return;
  const {frame,animations,key,visibility}=ref.current;
  animations.forEach(animation=>animation.cancel());
  frame.remove();
  key.style.visibility=visibility;
  ref.current=null;
}

function captureKeyLayout(key,workspaceRect) {
  return {rect:key.getBoundingClientRect(),workspaceHeight:workspaceRect.height,
    swatches:[...key.querySelectorAll('.leaderboard-qualification-swatch')].map(node=>node.getBoundingClientRect())};
}

function compactKeyTarget(card,startWidth,workspace,layer) {
  const stacked=window.matchMedia('(max-width:950px)').matches;
  const probe=document.createElement('div');
  Object.assign(probe.style,{position:'absolute',visibility:'hidden',width:stacked?'100cqw':'var(--leaderboard-rail-width)',maxWidth:`${startWidth}px`});
  layer.appendChild(probe);const width=probe.getBoundingClientRect().width;probe.remove();
  const clone=card.cloneNode(true);
  Object.assign(clone.style,{position:'absolute',visibility:'hidden',width:`${width}px`,height:'auto',minHeight:'0',transform:'none'});
  layer.appendChild(clone);const height=clone.getBoundingClientRect().height;clone.remove();
  const matrixHeight=workspace.querySelector('.leaderboard-h2h-panel')?.getBoundingClientRect().height||0;
  return {left:0,top:height+14,width,
    workspaceHeight:keyHeight=>stacked?height+14+keyHeight+16+matrixHeight:Math.max(height+14+keyHeight,matrixHeight)};
}

function animateKey(key,target,layer,workspace,workspaceRect,ref,from=null,cleanupOnFinish=false) {
  const start=from?.rect||key.getBoundingClientRect();
  const starts=from?.swatches||[...key.querySelectorAll('.leaderboard-qualification-swatch')].map(node=>node.getBoundingClientRect());
  const frame=document.createElement('div');
  frame.className='leaderboard-key-motion';
  frame.setAttribute('aria-hidden','true');frame.setAttribute('inert','');
  Object.assign(frame.style,{left:`${target.left}px`,top:`${target.top}px`,width:`${target.width}px`});
  const clone=key.cloneNode(true);
  Object.assign(clone.style,{width:`${target.width}px`,margin:'0',border:'0',background:'transparent'});
  frame.appendChild(clone);layer.appendChild(frame);
  const end=frame.getBoundingClientRect();
  const items=[...clone.children];
  const swatches=items.map(item=>item.querySelector('.leaderboard-qualification-swatch').getBoundingClientRect());
  const options={duration:820,easing:'cubic-bezier(.4, 0, .2, 1)',fill:'forwards'};
  const animations=[frame.animate([
    {left:`${start.left-workspaceRect.left}px`,top:`${start.top-workspaceRect.top}px`,width:`${start.width}px`,height:`${start.height}px`},
    {left:`${target.left}px`,top:`${target.top}px`,width:`${target.width}px`,height:`${end.height}px`},
  ],options)];
  // Keep labels at their final width and move each swatch/label pair separately,
  // so the bar can expand without stretching text or repeatedly wrapping it.
  items.forEach((item,index)=>{
    const swatch=swatches[index];
    const x=starts[index].left-start.left-(swatch.left-end.left);
    const y=starts[index].top-start.top-(swatch.top-end.top);
    animations.push(item.animate([{transform:`translate(${x}px,${y}px)`},{transform:'translate(0,0)'}],options));
  });
  const targetHeight=typeof target.workspaceHeight==='function'?target.workspaceHeight(end.height):target.workspaceHeight;
  animations.push(workspace.animate([{height:`${from?.workspaceHeight??workspaceRect.height}px`},{height:`${targetHeight}px`}],options));
  const motion={frame,animations,key,visibility:key.style.visibility};
  ref.current=motion;
  key.style.visibility='hidden';
  if(cleanupOnFinish)animations[0].onfinish=()=>{if(ref.current===motion)clearKeyMotion(ref);};
}

function createMotionClone(card, position, layer) {
  const clone = card.cloneNode(true);
  clone.classList.add('leaderboard-motion-clone');
  clone.setAttribute('aria-hidden', 'true');
  clone.setAttribute('inert', '');
  Object.assign(clone.style, {
    left: `${position.left}px`,
    top: `${position.top}px`,
    width: `${position.width}px`,
    height: `${position.height}px`
  });
  layer.appendChild(clone);
  return clone;
}

function clearMotionClones(clones) {
  clones.current.forEach(({ clone, animation }) => {
    animation.cancel();
    clone.remove();
  });
  clones.current = [];
}

function teamKey(team) {
  return team.EntryId == null ? `team:${team.TeamId}` : `entry:${team.EntryId}`;
}

function buildH2HMatrix(group) {
  const teams = group.groupTeams;
  const h2hMap = {};
  (Array.isArray(group.groupH2H) ? group.groupH2H : []).forEach(row => {
    h2hMap[`${row.TeamA}-${row.TeamB}`] = row;
  });

  return (
    <table
      className={`leaderboard-h2h-table${teams.length >= 10 ? ' is-dense' : ''}`}
      aria-label={`${group.GroupName || `Group ${group.GroupId}`} head to head results`}
    >
      <thead>
        <tr>
          <th scope="col">Team</th>
          {teams.map((team, index) => (
            <th key={teamKey(team)} scope="col" title={team.TeamName} aria-label={`${index + 1}: ${team.TeamName}`}>
              {index + 1}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {teams.map((rowTeam, index) => (
          <tr key={teamKey(rowTeam)}>
            <th scope="row"><span className="leaderboard-matrix-row-number" aria-hidden="true">{index + 1}</span>{rowTeam.TeamName}</th>
            {teams.map(colTeam => {
              if (teamKey(rowTeam) === teamKey(colTeam)) {
                return <td key={teamKey(colTeam)} className="leaderboard-h2h-diagonal" aria-label="Same team">—</td>;
              }

              const match = rowTeam.TeamId != null && colTeam.TeamId != null ? (
                h2hMap[`${rowTeam.TeamId}-${colTeam.TeamId}`] ||
                h2hMap[`${colTeam.TeamId}-${rowTeam.TeamId}`]
              ) : null;

              if (!match) {
                return <td key={teamKey(colTeam)} className="leaderboard-h2h-unplayed">0–0</td>;
              }

              const winsRow = match.TeamA === rowTeam.TeamId ? match.WinsA : match.WinsB;
              const winsCol = match.TeamA === rowTeam.TeamId ? match.WinsB : match.WinsA;
              const resultClass = winsRow > winsCol
                ? 'leaderboard-h2h-win'
                : winsRow < winsCol
                  ? 'leaderboard-h2h-loss'
                  : winsRow > 0
                    ? 'leaderboard-h2h-tie'
                    : 'leaderboard-h2h-unplayed';

              return (
                <td key={teamKey(colTeam)} className={resultClass}>
                  {winsRow}–{winsCol}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
