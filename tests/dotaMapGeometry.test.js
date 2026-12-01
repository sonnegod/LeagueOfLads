import test from 'node:test';
import assert from 'node:assert/strict';
import {mapStructures,playerPositionToPercent,worldPositionToPercent} from '../client/src/utils/dotaMapGeometry.js';

test('live map projects Valve overview bounds with north at the top and shared player/building coordinates',()=>{
  assert.deepEqual(worldPositionToPercent(-9472,9472),{x:0,y:0});
  assert.deepEqual(worldPositionToPercent(9472,-9472),{x:100,y:100});
  assert.deepEqual(worldPositionToPercent(0,0),{x:50,y:50});
  assert.deepEqual(worldPositionToPercent(-20000,20000),{x:0,y:0});
  // Mid towers moved in 7.42. Players standing at those world positions must
  // align with the corresponding structure instead of a separately scaled map.
  for(const [side,bit,x,y] of [['radiant',3,-1234,-1232],['radiant',4,-3008,-2744],['dire',3,832,848],['dire',4,2704,2272]]){
    const tower=mapStructures.find(marker=>marker.type==='tower'&&marker.side===side&&marker.bit===bit);
    const player=playerPositionToPercent({position_x:x,position_y:y});
    assert.equal(tower.x,player.x);assert.equal(tower.y,player.y);
    assert.ok(side==='radiant'?player.x<50&&player.y>50:player.x>50&&player.y<50);
  }
});

test('unavailable player positions stay hidden rather than appearing in the center of a lane',()=>{
  for(const [x,y] of [[undefined,500],[500,null],['',500],[0,0],['0','0'],[NaN,500],[500,Infinity]]){
    assert.equal(playerPositionToPercent({position_x:x,position_y:y}),null);
  }
  assert.ok(playerPositionToPercent({position_x:0,position_y:500}),'A legitimate zero coordinate remains visible');
  assert.deepEqual(playerPositionToPercent({position_x:'832',position_y:'848'}),worldPositionToPercent(832,848));
});

test('all tower and barracks masks retain unique bit positions for both teams',()=>{
  assert.equal(mapStructures.length,34);
  for(const side of ['radiant','dire'])for(const [type,count] of [['tower',11],['barracks',6]]){
    const markers=mapStructures.filter(marker=>marker.type===type&&marker.side===side);
    assert.deepEqual(markers.map(marker=>marker.bit),Array.from({length:count},(_,i)=>i));
    assert.equal(new Set(markers.map(marker=>marker.label)).size,count);
    assert.ok(markers.every(marker=>marker.x>0&&marker.x<100&&marker.y>0&&marker.y<100));
  }
});
