import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {ensurePublicScoutingSchema,publicSyncLookbackDays,recordPublicSync} from '../config/publicScouting.js';

const start=new Date('2026-12-01T12:00:00Z'),days=n=>new Date(start.getTime()+n*86400000);
function fixture(legacy=false){
  const db=new Database(':memory:');
  db.exec('CREATE TABLE PublicMatchPlayer(PlayerId INTEGER,DateCreated TEXT,HeroId INTEGER)');
  if(legacy)db.exec(`CREATE TABLE PublicPlayerSync(PlayerId INTEGER PRIMARY KEY,LastAttemptAt TEXT NOT NULL,LastSuccessAt TEXT,ErrorCode TEXT);
    INSERT INTO PublicPlayerSync VALUES(1,'2026-11-30T12:00:00.000Z','2026-11-30T12:00:00.000Z',NULL)`);
  ensurePublicScoutingSchema(db);return db;
}

test('old sync records migrate without losing success history and receive a full six-month backfill',()=>{
  const db=fixture(true);try{
    assert.equal(db.prepare('SELECT LastSuccessAt FROM PublicPlayerSync WHERE PlayerId=1').get().LastSuccessAt,'2026-11-30T12:00:00.000Z');
    assert.equal(publicSyncLookbackDays(db,1,start),180);
    assert.equal(publicSyncLookbackDays(db,2,start),180,'New players also need the full window');
    recordPublicSync(db,1,true,null,{lookbackDays:90,now:start});
    assert.equal(publicSyncLookbackDays(db,1,days(1)),180,'A prior 90-day success does not claim six-month coverage');
    ensurePublicScoutingSchema(db);
    assert.equal(db.prepare('SELECT HistoryLookbackDays FROM PublicPlayerSync WHERE PlayerId=1').get().HistoryLookbackDays,90);
  }finally{db.close();}
});

test('successful full backfill enables light daily catch-up, with overlap and weekly historical rescans',()=>{
  const db=fixture();try{
    recordPublicSync(db,1,true,null,{lookbackDays:180,now:start});
    assert.equal(publicSyncLookbackDays(db,1,days(1)),2);
    recordPublicSync(db,1,true,null,{lookbackDays:2,now:days(1)});
    assert.equal(publicSyncLookbackDays(db,1,days(5)),5,'A missed run catches up from the last success, not just yesterday');
    recordPublicSync(db,1,true,null,{lookbackDays:5,now:days(5)});
    const state=db.prepare('SELECT * FROM PublicPlayerSync WHERE PlayerId=1').get();
    assert.equal(state.HistoryLookbackDays,180);
    assert.equal(state.HistoryRefreshedAt,start.toISOString(),'Incremental successes do not claim a full rescan');
    assert.equal(publicSyncLookbackDays(db,1,days(7)),180,'Periodic rescan picks up newly public older matches');
    recordPublicSync(db,1,true,null,{lookbackDays:180,now:days(7)});
    assert.equal(publicSyncLookbackDays(db,1,days(8)),2);
  }finally{db.close();}
});

test('failed or partial scans never advance verified success or historical coverage',()=>{
  const db=fixture();try{
    recordPublicSync(db,1,false,'FETCH_FAILED',{lookbackDays:180,now:start});
    assert.equal(publicSyncLookbackDays(db,1,days(1)),180);
    assert.equal(db.prepare('SELECT HistoryLookbackDays FROM PublicPlayerSync WHERE PlayerId=1').get().HistoryLookbackDays,0);
    recordPublicSync(db,1,true,null,{lookbackDays:180,now:start});
    const before=db.prepare('SELECT * FROM PublicPlayerSync WHERE PlayerId=1').get();
    recordPublicSync(db,1,false,'FETCH_FAILED',{lookbackDays:180,now:days(2)});
    const after=db.prepare('SELECT * FROM PublicPlayerSync WHERE PlayerId=1').get();
    assert.equal(after.LastSuccessAt,before.LastSuccessAt);assert.equal(after.HistoryRefreshedAt,before.HistoryRefreshedAt);
    assert.equal(after.ErrorCode,'FETCH_FAILED');
    assert.equal(publicSyncLookbackDays(db,1,days(3)),4);
  }finally{db.close();}
});

test('invalid or future sync times cannot suppress a necessary historical refresh',()=>{
  const db=fixture();try{
    recordPublicSync(db,1,true,null,{lookbackDays:180,now:days(1)});
    assert.equal(publicSyncLookbackDays(db,1,start),180);
    db.exec("UPDATE PublicPlayerSync SET LastSuccessAt='invalid'");
    assert.equal(publicSyncLookbackDays(db,1,days(2)),180);
  }finally{db.close();}
});
