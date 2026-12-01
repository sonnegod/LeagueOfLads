// Valve client build 27041011 (7.42a): resource/overviews/dota.txt defines
// pos_x=-9472, pos_y=9472, scale=18.5 on the logical 1024px overview.
// Building origins come from maps/dota/entities/default_ents.vents_c,
// rounded to the nearest world unit. All markers use this same projection.
const WORLD_EXTENT=9472;
const clamp=value=>Math.max(0,Math.min(100,value));

export function worldPositionToPercent(x,y) {
  if(x==null||y==null||x===''||y==='')return null;
  const worldX=Number(x),worldY=Number(y);
  if(!Number.isFinite(worldX)||!Number.isFinite(worldY))return null;
  return {x:clamp((worldX+WORLD_EXTENT)/(WORLD_EXTENT*2)*100),
    y:clamp((WORLD_EXTENT-worldY)/(WORLD_EXTENT*2)*100)};
}

export function playerPositionToPercent(player) {
  // Steam uses a zero pair when a position is unavailable.
  if(Number(player.position_x)===0&&Number(player.position_y)===0)return null;
  return worldPositionToPercent(player.position_x,player.position_y);
}

const towers=[
  ['radiant',0,'Top T1',-6336,1856],
  ['radiant',1,'Top T2',-6501,-872],
  ['radiant',2,'Top T3',-6592,-3408],
  ['radiant',3,'Mid T1',-1234,-1232],
  ['radiant',4,'Mid T2',-3008,-2744],
  ['radiant',5,'Mid T3',-4640,-4144],
  ['radiant',6,'Bot T1',4860,-6379],
  ['radiant',7,'Bot T2',-360,-6256],
  ['radiant',8,'Bot T3',-3952,-6112],
  ['radiant',9,'Ancient Tower 1',-5712,-4864],
  ['radiant',10,'Ancient Tower 2',-5392,-5192],
  ['dire',0,'Top T1',-5275,6036],
  ['dire',1,'Top T2',-128,6016],
  ['dire',2,'Top T3',3552,5776],
  ['dire',3,'Mid T1',832,848],
  ['dire',4,'Mid T2',2704,2272],
  ['dire',5,'Mid T3',4272,3759],
  ['dire',6,'Bot T1',6269,-2240],
  ['dire',7,'Bot T2',6400,384],
  ['dire',8,'Bot T3',6336,3032],
  ['dire',9,'Ancient Tower 1',4944,4776],
  ['dire',10,'Ancient Tower 2',5280,4432],
];
const barracks=[
  ['radiant',0,'Top Melee Barracks',-6336,-3758],
  ['radiant',1,'Top Ranged Barracks',-6844,-3759],
  ['radiant',2,'Mid Melee Barracks',-4672,-4552],
  ['radiant',3,'Mid Ranged Barracks',-5060,-4199],
  ['radiant',4,'Bot Melee Barracks',-4280,-6360],
  ['radiant',5,'Bot Ranged Barracks',-4279,-5853],
  ['dire',0,'Top Melee Barracks',3898,5496],
  ['dire',1,'Top Ranged Barracks',3894,6025],
  ['dire',2,'Mid Melee Barracks',4702,3824],
  ['dire',3,'Mid Ranged Barracks',4336,4183],
  ['dire',4,'Bot Melee Barracks',6592,3392],
  ['dire',5,'Bot Ranged Barracks',6064,3376],
];
export const mapStructures=[...towers.map(row=>['tower',...row]),...barracks.map(row=>['barracks',...row])]
  .map(([type,side,bit,name,x,y])=>({type,side,bit,label:`${side==='radiant'?'Radiant':'Dire'} ${name}`,
    ...worldPositionToPercent(x,y)}));
