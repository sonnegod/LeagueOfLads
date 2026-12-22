import express from 'express';
import {readPlayoffBracket,savePlayoffBracket,playoffSeriesCandidates} from '../config/playoffBracketAdmin.js';
import {bracketChallengeStatus,closeBracketChallenge,ensureBracketChallengeSchema,publishBracketChallenge,readBracketChallenge,saveBracketChallengeEntry} from '../config/bracketChallengeStore.js';
import {requestAccountId} from './utility/requestAccountId.js';
import {correctSeason22Crossover} from '../config/playoffCrossover.js';

// Admin paths are mounted after the existing checkAdmin middleware.
export function createPlayoffRouter({db,activeLeague,publicLeague=activeLeague,audit=()=>{}}) {
  const router=express.Router();
  ensureBracketChallengeSchema(db);
  correctSeason22Crossover(db,audit);
  const endpoint=run=>(req,res)=>{try{return run(req,res);}catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    console.error('Playoff request failed:',error.code||error.name);return res.status(500).json({error:'Unable to update or load the playoff bracket.'});
  }};
  router.get('/admin/playoffBracket',endpoint((req,res)=>{
    res.set('Cache-Control','private, no-store');const leagueId=activeLeague();
    if(!leagueId)return res.status(409).json({error:'Select an active league before setting up playoffs.'});
    const official=readPlayoffBracket(db,leagueId);
    return res.json({...official,challenge:bracketChallengeStatus(db,leagueId,official)});
  }));
  router.get('/getCurrentBracket',endpoint((req,res)=>{
    res.set('Cache-Control','no-store');const leagueId=req.query.leagueId==null?publicLeague():Number(req.query.leagueId);
    if(req.query.leagueId!=null&&(!Number.isSafeInteger(leagueId)||leagueId<=0))return res.status(400).json({error:'Invalid league.'});
    if(!leagueId)return res.json({playoffBracket:null,matchDetails:{}});
    const {playoffBracket,matchDetails}=readPlayoffBracket(db,leagueId);return res.json({playoffBracket,matchDetails});
  }));
  router.get('/admin/playoffBracket/series',endpoint((req,res)=>{
    res.set('Cache-Control','private, no-store');const leagueId=activeLeague();
    if(!leagueId)return res.status(409).json({error:'Select an active league.'});
    return res.json({series:playoffSeriesCandidates(db,leagueId,req.query)});
  }));
  router.post('/admin/saveBracket',endpoint((req,res)=>{
    const leagueId=activeLeague();if(!leagueId)return res.status(409).json({error:'Select an active league.'});
    const official=savePlayoffBracket(db,leagueId,req.body||{},audit);
    return res.json({...official,challenge:bracketChallengeStatus(db,leagueId,official)});
  }));
  function identifier(value) {
    const id=Number(value);
    if(typeof value!=='string'||!/^\d+$/.test(value)||!Number.isSafeInteger(id)||id<=0)
      throw Object.assign(new Error('Invalid league or entry.'),{status:400});
    return id;
  }
  router.get('/playoffChallenge/:leagueId',endpoint((req,res)=>{
    res.set('Cache-Control','private, no-store');
    const entryId=req.query.entryId==null?null:identifier(req.query.entryId);
    return res.json(readBracketChallenge(db,identifier(req.params.leagueId),requestAccountId(req),entryId));
  }));
  router.put('/playoffChallenge/:leagueId/entry',endpoint((req,res)=>{
    res.set('Cache-Control','private, no-store');
    const playerId=requestAccountId(req);
    if(!playerId)return res.status(401).json({error:'Sign in with Steam to save your bracket.'});
    return res.json(saveBracketChallengeEntry(db,identifier(req.params.leagueId),playerId,req.user.displayName,req.body||{}));
  }));
  router.post('/admin/playoffChallenge',endpoint((req,res)=>{
    const leagueId=activeLeague();
    if(!leagueId||Number(req.body?.leagueId)!==Number(leagueId))return res.status(409).json({error:'Reload the editor for the active league.'});
    return res.json(publishBracketChallenge(db,leagueId,req.body,audit));
  }));
  router.post('/admin/playoffChallenge/close',endpoint((req,res)=>{
    const leagueId=activeLeague();
    if(!leagueId||Number(req.body?.leagueId)!==Number(leagueId))return res.status(409).json({error:'Reload the editor for the active league.'});
    return res.json(closeBracketChallenge(db,leagueId,audit));
  }));
  return router;
}
