import {randomUUID} from 'node:crypto';
const query=(c,sql,args=[])=>c.execute({sql,args});
// Draft generation runs on the Hina worker (which reaches 9Router over a
// private tunnel), so LeadFlow only needs the shared Hina gateway token.
// The legacy direct AI_* env configuration is still accepted for the old
// synchronous path.
export const aiConfigured=()=>String(process.env.HINA_GATEWAY_TOKEN||'').length>=32||(!!process.env.AI_BASE_URL&&!!process.env.AI_API_KEY&&!!process.env.AI_MODEL);
export async function withDraftLock(c,work){
 const token=randomUUID(),now=Date.now(), expires=now+90000;
 const r=await query(c,"INSERT INTO draft_worker_lock(id,token,expires_at) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE draft_worker_lock.expires_at<=?",[token,expires,now]);
 if(!r.rowsAffected)return null;
 try{return await work();}
 finally{await query(c,"DELETE FROM draft_worker_lock WHERE id=1 AND token=?",[token]).catch(()=>{});}
}
export async function runDraftQueue(c,generate){
 if(!aiConfigured())return {state:'unconfigured'};
 const result=await withDraftLock(c,async()=>{
  const now=Date.now();
  // Previous worker expired without recording the result. Never exceed three attempts.
  await query(c,"UPDATE draft_jobs SET state=CASE WHEN attempts>=3 THEN 'failed' ELSE 'pending' END,last_error='Worker sebelumnya terhenti',next_at=?,updated_at=? WHERE state='generating'",[now,now]);
  const lead=(await query(c,"SELECT l.* FROM leads l LEFT JOIN lead_drafts d ON d.lead_id=l.id LEFT JOIN draft_jobs j ON j.lead_id=l.id WHERE l.status='new' AND l.blocked_at IS NULL AND l.deleted_at IS NULL AND d.lead_id IS NULL AND COALESCE(j.attempts,0)<3 AND COALESCE(j.next_at,0)<=? ORDER BY l.priority DESC,l.id ASC LIMIT 1",[now])).rows[0];
  if(!lead)return {state:'idle'};
  await query(c,"INSERT INTO draft_jobs(lead_id,attempts,state,next_at,updated_at) VALUES (?,1,'generating',0,?) ON CONFLICT(lead_id) DO UPDATE SET attempts=draft_jobs.attempts+1,state='generating',updated_at=excluded.updated_at,last_error=NULL",[lead.id,now]);
  try{
   const response=await generate(c,lead,{});
   if(response.ok){
    await query(c,"UPDATE draft_jobs SET state='ready',last_error=NULL,updated_at=? WHERE lead_id=?",[Date.now(),lead.id]);
    return {state:'ready'};
   }
   const body=await response.json();
   throw Error(typeof body.error==='string'?body.error:'AI generation failed');
  }catch(e){
   const job=(await query(c,"SELECT attempts FROM draft_jobs WHERE lead_id=?",[lead.id])).rows[0];
   const attempts=Number(job.attempts),state=attempts>=3?'failed':'pending';
   // Only our own sanitized error strings; do not save arbitrary provider data.
   const safe=String(e.message||'').match(/^(9Router HTTP \d{3}|9Router timeout|9Router tidak mengembalikan|Output AI terpotong|Output AI terlalu panjang|Output AI mengandung perkenalan tambahan|AI gagal pada tahap|Gagal menyimpan draft|ENV AI belum lengkap|Lead diblokir)/)?.[0]||'AI generation failed';
   const next=Date.now()+Math.min(30,attempts*10)*60000;
   await query(c,"UPDATE draft_jobs SET state=?,last_error=?,next_at=?,updated_at=? WHERE lead_id=?",[state,safe,next,Date.now(),lead.id]);
   return {state:state==='failed'?'failed':'retry',attempts};
  }
 });
 return result||{state:'busy'};
}

const SAFE_ERROR=/^(9Router HTTP \d{3}|9Router timeout|9Router tidak mengembalikan|Output AI terpotong|Output AI terlalu panjang|Output AI mengandung perkenalan tambahan|AI gagal pada tahap|Gagal menyimpan draft|ENV AI belum lengkap|Lead diblokir|Worker Hina)/;
export const sanitizeDraftError=(message)=>String(message||'').match(SAFE_ERROR)?.[0]||'AI generation failed';

// Queue a (re)generation for one lead. The Hina worker polls and claims it.
export async function enqueueDraft(c,leadId){
 const now=Date.now();
 const job=(await query(c,"SELECT state,updated_at FROM draft_jobs WHERE lead_id=?",[leadId])).rows[0];
 if(job?.state==='generating'&&now-Number(job.updated_at)<120000)return {state:'generating'};
 await query(c,"INSERT INTO draft_jobs(lead_id,attempts,state,next_at,updated_at,regenerate,claim_token) VALUES (?,0,'pending',?,?,1,NULL) ON CONFLICT(lead_id) DO UPDATE SET attempts=0,state='pending',next_at=excluded.next_at,updated_at=excluded.updated_at,regenerate=1,claim_token=NULL,last_error=NULL",[leadId,now,now]);
 return {state:'pending'};
}

// Claim the next draft job for the Hina worker. Returns the lead plus a
// claim token that must be presented when completing the job.
export async function claimDraftJob(c){
 const result=await withDraftLock(c,async()=>{
  const now=Date.now();
  const lead=(await query(c,"SELECT l.*,COALESCE(j.regenerate,0) AS regenerate FROM leads l LEFT JOIN lead_drafts d ON d.lead_id=l.id LEFT JOIN draft_jobs j ON j.lead_id=l.id WHERE l.status='new' AND l.blocked_at IS NULL AND l.deleted_at IS NULL AND (d.lead_id IS NULL OR COALESCE(j.regenerate,0)=1) AND COALESCE(j.attempts,0)<3 AND COALESCE(j.next_at,0)<=? AND (COALESCE(j.state,'pending')<>'generating' OR COALESCE(j.updated_at,0)<=?) ORDER BY COALESCE(j.regenerate,0) DESC,l.priority DESC,l.id ASC LIMIT 1",[now,now-120000])).rows[0];
  if(!lead)return null;
  const claimToken=randomUUID();
  await query(c,"INSERT INTO draft_jobs(lead_id,attempts,state,next_at,updated_at,claim_token) VALUES (?,1,'generating',0,?,?) ON CONFLICT(lead_id) DO UPDATE SET attempts=draft_jobs.attempts+1,state='generating',updated_at=excluded.updated_at,claim_token=excluded.claim_token,last_error=NULL",[lead.id,now,claimToken]);
  return {lead,claimToken};
 });
 return result||null;
}

// Record the Hina worker's result. `compose` turns the raw AI body into the
// final message (or returns null when the output is unusable).
export async function completeDraftJob(c,{leadId,claimToken,content,model,error},compose){
 const job=(await query(c,"SELECT attempts,state,claim_token FROM draft_jobs WHERE lead_id=?",[leadId])).rows[0];
 if(!job||job.state!=='generating'||!claimToken||job.claim_token!==claimToken)return {state:'stale'};
 const lead=(await query(c,"SELECT * FROM leads WHERE id=? AND deleted_at IS NULL",[leadId])).rows[0];
 const fail=async(message)=>{
  const attempts=Number(job.attempts),state=attempts>=3?'failed':'pending';
  const next=Date.now()+Math.min(30,attempts*10)*60000;
  await query(c,"UPDATE draft_jobs SET state=?,last_error=?,next_at=?,updated_at=?,claim_token=NULL WHERE lead_id=?",[state,sanitizeDraftError(message),next,Date.now(),leadId]);
  return {state:state==='failed'?'failed':'retry',attempts};
 };
 if(error)return fail(error);
 if(!lead||lead.status==='blocked')return fail('Lead diblokir');
 const generatedBody=String(content||'').trim();
 if(!generatedBody)return fail('9Router tidak mengembalikan isi pesan final');
 const message=compose(lead,generatedBody);
 if(!message)return fail('Output AI mengandung perkenalan tambahan');
 if(message.length>2000)return fail('Output AI terlalu panjang');
 const safeModel=/^[A-Za-z0-9._\/:-]{1,80}$/.test(String(model||''))?String(model):'cbai/glm-5.2';
 await query(c,"INSERT INTO lead_drafts(lead_id,message,model) VALUES (?,?,?) ON CONFLICT(lead_id) DO UPDATE SET message=excluded.message,model=excluded.model,updated_at=CURRENT_TIMESTAMP",[leadId,message,safeModel]);
 await query(c,"UPDATE draft_jobs SET state='ready',last_error=NULL,updated_at=?,regenerate=0,claim_token=NULL WHERE lead_id=?",[Date.now(),leadId]);
 return {state:'ready',draft:message,model:safeModel};
}
