import {escapeMarkdown} from 'discord.js';
import {initializeRosterReplacementRequests} from '../config/rosterReplacementRequests.js';

const RETRY_MS=5*60_000;
const text=value=>escapeMarkdown(String(value).replace(/\s+/g,' ').trim()).slice(0,900);
const mmr=value=>Number(value).toLocaleString('en-US');

export function createRosterRequestNotifier({db,client,channelId}) {
  if(!channelId)return async()=>0;
  initializeRosterReplacementRequests(db);
  const eligible=`r.Status='pending' AND r.DiscordMessageId IS NULL
    AND (r.DiscordRetryAtUtc IS NULL OR r.DiscordRetryAtUtc<=?)
    AND EXISTS (SELECT 1 FROM LeagueSeasons s JOIN SeasonTeams t ON t.SeasonId=s.SeasonId
      WHERE s.SeasonId=r.SeasonId AND s.Status='active' AND t.TeamSubmissionId=r.TeamKey)`;
  const count=db.prepare(`SELECT 1 FROM RosterReplacementRequests r WHERE ${eligible} LIMIT 1`);
  const next=db.prepare(`SELECT r.* FROM RosterReplacementRequests r WHERE ${eligible} ORDER BY r.RequestId LIMIT 1`);
  const claim=db.transaction(now=>{
    const row=next.get(now.toISOString());
    if(row)db.prepare('UPDATE RosterReplacementRequests SET DiscordRetryAtUtc=? WHERE RequestId=?')
      .run(new Date(now.getTime()+RETRY_MS).toISOString(),row.RequestId);
    return row;
  });
  const sent=db.prepare('UPDATE RosterReplacementRequests SET DiscordMessageId=?,DiscordRetryAtUtc=NULL WHERE RequestId=?');

  return async()=>{
    if(!count.get(new Date().toISOString()))return 0;
    const channel=await client.channels.fetch(channelId);
    if(!channel?.isSendable?.())throw Object.assign(Error('Roster request channel is unavailable'),{code:'DISCORD_ROSTER_CHANNEL_UNAVAILABLE'});
    let delivered=0;
    for(let i=0;i<10;i++) {
      const row=claim.immediate(new Date());
      if(!row)break;
      const message=await channel.send({
        nonce:`rr-${row.RequestId}-${Date.parse(row.CreatedAtUtc).toString(36)}`,
        enforceNonce:true,
        allowedMentions:{parse:[]},
        embeds:[{
          title:`Open roster replacement request #${row.RequestId}`,
          color:0x60a5fa,
          fields:[
            {name:'Team',value:text(row.TeamName)},
            {name:'Outgoing player',value:`${text(row.OutgoingName)} (${row.OutgoingId})${row.OutgoingMMR==null?'':`\n${mmr(row.OutgoingMMR)} recorded MMR`}`,inline:true},
            {name:'Proposed replacement',value:`${text(row.IncomingName)} (${row.IncomingId})${row.IncomingMMR==null?'':`\n${mmr(row.IncomingMMR)} reported MMR`}`,inline:true},
          ],
          footer:{text:'Review in Admin Portal → League → Editor → Roster Changes'},
        }],
      });
      sent.run(message.id,row.RequestId);
      delivered++;
    }
    return delivered;
  };
}
