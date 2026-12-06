import express from 'express';
import {createQualificationSnapshot,readQualificationStage,readQualificationMatches,readTiebreakerOverrides,startQualificationStage,qualificationPreview,finalizeQualificationStage} from '../config/tiebreakerStage.js';

// Mounted behind the existing admin authentication and refresh middleware.
// Legacy seasons keep their existing stage controls.
export function createQualificationStageRouter({db,getActiveLeague,getRules,getGroups,getLastMatch,getUnlinkedCount=()=>0,audit=()=>{}}) {
  const router=express.Router();
  const fail=message=>{throw Object.assign(Error(message),{status:409});};
  function context(req) {
    const league=getActiveLeague();if(!league)fail('No active league');
    if(req.body?.leagueId!=null&&req.body.leagueId!==league.LeagueId)fail('The active league changed. Reload the league controls.');
    if(req.query?.leagueId!=null&&Number(req.query.leagueId)!==league.LeagueId)fail('The active league changed. Reload the league controls.');
    const saved=readQualificationStage(db,league.LeagueId);
    const snapshot=saved?.snapshot||createQualificationSnapshot(getGroups(league.LeagueId),getRules(league.LeagueId)||{});
    const boundary=db.prepare('SELECT * FROM LeagueStageBoundaries WHERE LeagueId=?').get(league.LeagueId);
    return {leagueId:league.LeagueId,saved,snapshot,boundary};
  }
  const matches=({leagueId,boundary})=>readQualificationMatches(db,leagueId,boundary);
  const editable=state=>!!state.saved&&!state.saved.results&&state.boundary?.GroupEndMatchId!=null
    &&state.boundary?.TieBreakerEndMatchId==null&&state.snapshot?.pools.length>0;
  const matrices=state=>qualificationPreview(state.snapshot,matches(state),{},readTiebreakerOverrides(db,state.leagueId)).pools.map(pool=>({
    poolId:pool.id,name:pool.name,leagueId:state.leagueId,bestOf:pool.bestOf,teams:pool.teams,
    standings:pool.teams.map(team=>({TeamId:team.TeamId,Wins:team.SeriesWins,Losses:team.SeriesLosses,Score:team.Neustadtl})),
    pairs:pool.headToHead.map(pair=>pair.TeamA<pair.TeamB?pair:{TeamA:pair.TeamB,TeamB:pair.TeamA,
      WinsA:pair.WinsB,WinsB:pair.WinsA,ActualWinsA:pair.ActualWinsB,ActualWinsB:pair.ActualWinsA,Overridden:pair.Overridden}),
  }));
  const route=handler=>(req,res,next)=>{
    try {handler(req,res,next);}catch(error){res.status(error.status||500).json({success:false,error:error.status?error.message:'Unable to update the tiebreaker stage'});}
  };
  router.use(['/playoffBracket','/saveBracket'],route((req,_res,next)=>{
    if(!getActiveLeague())return next();
    const state=context(req);
    if(state.snapshot?.pools.length&&!state.saved?.results&&state.boundary?.TieBreakerEndMatchId==null)
      fail('Finish tiebreakers and save their qualification results before setting up the playoff bracket.');
    next();
  }));
  router.get('/tiebreakerResults',route((req,res)=>{
    const state=context(req);
    res.set('Cache-Control','private, no-store');
    if(!state.snapshot?.pools.length)return res.json({enabled:false,ready:true});
    if(!state.boundary?.GroupEndMatchId)fail('Start tiebreakers before reviewing their results.');
    res.json({...qualificationPreview(state.snapshot,matches(state),{},readTiebreakerOverrides(db,state.leagueId)),finalized:!!state.saved?.results});
  }));
  router.get('/tiebreakerMatrices',route((req,res)=>{
    res.set('Cache-Control','private, no-store');
    if(!getActiveLeague())return res.json({enabled:false,pools:[]});
    const state=context(req),enabled=editable(state);
    res.json({enabled,leagueId:state.leagueId,pools:enabled?matrices(state):[]});
  }));
  router.post('/tiebreakerResult',route((req,res)=>{
    const result=db.transaction(()=>{
      const state=context(req);
      if(!editable(state))fail('Tiebreaker results can only be edited during the active tiebreaker stage.');
      const {poolId,teamA,teamB,winsA,winsB,clear=false}=req.body||{};
      const pool=state.snapshot.pools.find(pool=>pool.id===poolId);
      if(!pool)fail('Tiebreaker pool not found.');
      const members=new Set(pool.teams.map(team=>team.TeamId));
      if(![teamA,teamB].every(id=>Number.isSafeInteger(id)&&id>0&&members.has(id))||teamA===teamB)
        fail('Both teams must be different entrants in this tiebreaker pool.');
      if(typeof clear!=='boolean')fail('Invalid reset option.');
      const target=(pool.bestOf+1)/2;
      if(!clear&&(![winsA,winsB].every(score=>Number.isSafeInteger(score)&&score>=0&&score<=target)
        ||winsA+winsB>pool.bestOf))fail(`Enter a valid BO${pool.bestOf} score.`);
      const low=Math.min(teamA,teamB),high=Math.max(teamA,teamB);
      if(clear)db.prepare('DELETE FROM TiebreakerResultOverrides WHERE LeagueId=? AND PoolId=? AND TeamA=? AND TeamB=?')
        .run(state.leagueId,poolId,low,high);
      else db.prepare(`INSERT INTO TiebreakerResultOverrides(LeagueId,PoolId,TeamA,TeamB,WinsA,WinsB,UpdatedAtUtc)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(LeagueId,PoolId,TeamA,TeamB) DO UPDATE SET
        WinsA=excluded.WinsA,WinsB=excluded.WinsB,UpdatedAtUtc=excluded.UpdatedAtUtc`)
        .run(state.leagueId,poolId,low,high,teamA===low?winsA:winsB,teamA===low?winsB:winsA,new Date().toISOString());
      audit('Tiebreaker Result Edit',`League ${state.leagueId}, pool ${poolId}: ${low} vs ${high} ${clear?'restored from games':`${teamA}:${winsA}, ${teamB}:${winsB}`}`);
      return {success:true,matrix:matrices(state).find(matrix=>matrix.poolId===poolId)};
    })();
    res.json(result);
  }));
  router.post('/activateTiebreakers',route((req,res,next)=>{
    if(!context(req).snapshot?.pools.length)return next();
    const result=db.transaction(()=>{
      const state=context(req);
      if(state.boundary)fail('Group stage already closed');
      if(getUnlinkedCount(state.leagueId))fail('All team names must have linked Team IDs before starting tiebreakers.');
      const last=getLastMatch();if(!last?.MatchId)fail('No matches found');
      startQualificationStage(db,state.leagueId,state.snapshot);
      db.prepare('INSERT INTO LeagueStageBoundaries(LeagueId,GroupEndMatchId,TieBreakerEndMatchId) VALUES(?,?,NULL)').run(state.leagueId,last.MatchId);
      audit('Tiebreakers Started',`Saved ${state.snapshot.pools.length} tiebreaker pools and their entrants for league ${state.leagueId}`);
      return {success:true,created:true};
    })();
    res.json(result);
  }));
  router.post('/activatePlayoffs',route((req,res,next)=>{
    if(!context(req).snapshot?.pools.length)return next();
    const result=db.transaction(()=>{
      const state=context(req);
      if(!state.boundary?.GroupEndMatchId)fail('Start and complete the configured tiebreakers before starting playoffs.');
      if(state.boundary.TieBreakerEndMatchId!=null)fail('Playoffs have already started');
      const last=getLastMatch();if(!last?.MatchId)fail('No matches found');
      const results=finalizeQualificationStage(db,state.leagueId,state.snapshot,matches(state),{
        revision:req.body?.qualificationRevision,orders:req.body?.poolOrders??{},
      });
      db.prepare('UPDATE LeagueStageBoundaries SET TieBreakerEndMatchId=? WHERE LeagueId=?').run(last.MatchId,state.leagueId);
      audit('Tiebreakers Finalized',`Saved final tiebreaker placements and playoff seeds for league ${state.leagueId}`);
      return {success:true,qualifiers:results.teams.filter(team=>team.Qualification!=='eliminated').length};
    })();
    res.json(result);
  }));
  return router;
}
