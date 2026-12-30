import test from 'node:test';
import assert from 'node:assert/strict';
import {createLogoLookup,openLogoCache,parseSteamLogos} from '../config/teamLogos.js';

const id = '18005863110581496289';
const team = {TeamId:10,LeagueId:3,MatchId:77,TeamName:'Alpha',Aliases:'["Old Alpha"]'};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const history = [{match_id:77,match_seq_num:55,radiant_team_id:10,dire_team_id:20}];
const game = `{"result":{"matches":[{"match_id":77,"match_seq_num":55,"leagueid":3,
  "radiant_team_id":10,"dire_team_id":20,"radiant_logo":${id},"dire_logo":1234}]}}`;

function fixture(t) {
  const cache = openLogoCache(':memory:');
  t.after(()=>cache.close());
  return cache;
}

test('season history uses one match lookup for both teams and keeps exact uint64 handles',async t=>{
  const cache = fixture(t);
  cache.remember(3,history);
  let calls = 0;
  const lookup = createLogoLookup(cache,{apiKey:'test',fetchImpl:async url=>{
    calls++;
    assert.match(url.pathname,/GetMatchHistoryBySequenceNum/);
    assert.equal(url.searchParams.get('start_at_match_seq_num'),'55');
    return new Response(game);
  }});
  assert.equal(await lookup(team),id);
  assert.equal(await lookup({...team,TeamId:20}),'1234');
  assert.equal(await lookup({...team,TeamId:30}),null);
  assert.equal(calls,1);
  assert.equal(parseSteamLogos(`{"logo":${id}}`).logo,id);
});

test('season and match identity must agree before using a game logo',async t=>{
  const cache = fixture(t);
  cache.remember(3,history);
  for (const invalid of [game.replace('77','78'),game.replace('55','56'),game.replace('"leagueid":3','"leagueid":4')]) {
    const lookup = createLogoLookup(cache,{apiKey:'test',fetchImpl:async()=>new Response(invalid)});
    assert.equal(await lookup(team),null);
  }
});

test('a changed team name can recover its original logo through season history',async t=>{
  const cache = fixture(t);
  const lookup = createLogoLookup(cache,{apiKey:'test',fetchImpl:async url=>{
    if (url.pathname.includes('GetTeamInfo')) return Response.json({result:{teams:[{name:'Different',logo:999}]}});
    if (url.pathname.includes('GetMatchHistory/')) {
      assert.equal(url.searchParams.get('league_id'),'3');
      return Response.json({result:{matches:history}});
    }
    return new Response(game);
  }});
  assert.equal(await lookup(team),id);
  assert.equal(cache.sequence(3,77),55);
});

test('confirmed historical team names can supply missing handles without another match query',async t=>{
  const cache = fixture(t);
  const lookup = createLogoLookup(cache,{apiKey:'test',fetchImpl:async url=>{
    assert.match(url.pathname,/GetTeamInfoByTeamID/);
    return new Response(`{"result":{"teams":[{"name":"old alpha","logo":${id}}]}}`);
  }});
  assert.equal(await lookup(team),id);
});

test('only validated Steam images replace cached art and unchanged handles skip downloads',async t=>{
  const cache = fixture(t);
  let calls = 0;
  const options = {apiKey:'test',fetchImpl:async url=>{
    calls++;
    if (url.hostname==='api.steampowered.com') {
      assert.equal(url.searchParams.get('ugcid'),id);
      return Response.json({data:{url:`https://cdn.steamusercontent.com/ugc/${id}/file/`,size:png.length}});
    }
    return new Response(png);
  }};
  assert.equal(await cache.refresh(10,id,options),true);
  assert.equal(await cache.refresh(10,id,options),false);
  assert.equal(await cache.refresh(10,'18446744073709551615',options),false);
  assert.equal(await cache.refresh(10,'0',options),false);
  assert.equal(calls,2);
  assert.deepEqual(cache.withLogos([{TeamId:10},{TeamId:11}]),[{TeamId:10,LogoId:id},{TeamId:11,LogoId:null}]);
  assert.equal(cache.get(11,id),undefined);
  assert.equal(cache.get(10,'999'),undefined);
  for (const host of ['example.org','cdn.steamusercontent.com']) {
    const fetchImpl = async url=>url.hostname==='api.steampowered.com'
      ? Response.json({data:{url:`https://${host}/ugc/123/file/`}}) : new Response('invalid');
    await assert.rejects(cache.refresh(10,'123',{apiKey:'test',fetchImpl}),host==='example.org'?/metadata/:/Invalid Steam logo/);
  }
  assert.deepEqual(cache.get(10,id),png);
});
