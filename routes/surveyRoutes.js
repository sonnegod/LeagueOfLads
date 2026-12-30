import express from 'express';
import {randomBytes} from 'node:crypto';
import {requestAccountId} from './utility/requestAccountId.js';

const guestCookie = 'survey_guest';
function voter(req) {
  const accountId = requestAccountId(req);
  const guestId = req.get('Cookie')?.match(/(?:^|;\s*)survey_guest=([a-f0-9]{48})(?:;|$)/)?.[1];
  return {accountId,displayName:accountId ? req.user.displayName : null,guestId};
}

const endpoint = handler => (req,res,next) => {
  res.set('Cache-Control','private, no-store');
  try {return handler(req,res);}
  catch (error) {
    if (error.status) return res.status(error.status).json({error:error.message});
    return next(error);
  }
};

export function createSurveyRoutes({store,now=()=>new Date()}) {
  const publicRoutes = express.Router(), adminRoutes = express.Router();
  publicRoutes.get('/:surveyId',endpoint((req,res) => {
    const identity = voter(req);
    const survey = store.view(req.params.surveyId,identity,now());
    if (survey.status === 'open' && !survey.requireSignIn && !identity.accountId && !identity.guestId) {
      res.cookie(guestCookie,randomBytes(24).toString('hex'),{path:`/api/surveys/${survey.id}`,httpOnly:true,
        sameSite:'lax',secure:req.secure,expires:new Date(survey.closesAt)});
    }
    return res.json({survey,signedIn:Boolean(identity.accountId)});
  }));
  publicRoutes.post('/:surveyId/responses',endpoint((req,res) => {
    store.submit(req.params.surveyId,voter(req),req.body||{},now());
    return res.status(201).json({submitted:true});
  }));

  adminRoutes.get('/',endpoint((_req,res)=>res.json({surveys:store.list(now())})));
  adminRoutes.get('/players',endpoint((_req,res)=>res.json(store.candidates())));
  adminRoutes.post('/',endpoint((req,res)=>res.status(201).json({survey:store.create(req.body||{},now())})));
  adminRoutes.get('/:surveyId',endpoint((req,res)=>res.json({survey:store.detail(req.params.surveyId,now())})));
  adminRoutes.patch('/:surveyId/players',endpoint((req,res)=>{
    return res.json({survey:store.updatePlayers(req.params.surveyId,req.body||{},now())});
  }));
  adminRoutes.delete('/:surveyId',endpoint((req,res)=>res.json(store.deleteOpenSurvey(req.params.surveyId,now()))));
  adminRoutes.get('/:surveyId/responses',endpoint((req,res)=>{
    const {before} = req.query;
    if (before !== undefined && (!/^\d+$/.test(String(before)) || !Number.isSafeInteger(Number(before)) || Number(before) < 1)) {
      return res.status(400).json({error:'Invalid response page.'});
    }
    return res.json(store.results(req.params.surveyId,before===undefined?null:Number(before),now()));
  }));
  return {publicRoutes,adminRoutes};
}
