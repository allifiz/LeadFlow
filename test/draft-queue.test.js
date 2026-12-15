import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {claimDraftJob,completeDraftJob,enqueueDraft} from '../lib/draft-queue.js';

function setup(){
 const db=new DatabaseSync(':memory:');
 db.exec(`
  CREATE TABLE leads (id INTEGER PRIMARY KEY,name TEXT,category TEXT,priority INTEGER DEFAULT 50,status TEXT DEFAULT 'new',blocked_at TEXT,deleted_at TEXT);
  CREATE TABLE lead_drafts (lead_id INTEGER PRIMARY KEY,message TEXT,model TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE draft_jobs (lead_id INTEGER PRIMARY KEY,attempts INTEGER DEFAULT 0,state TEXT DEFAULT 'pending',next_at INTEGER DEFAULT 0,last_error TEXT,updated_at INTEGER DEFAULT 0,claim_token TEXT,regenerate INTEGER DEFAULT 0);
  CREATE TABLE draft_worker_lock (id INTEGER PRIMARY KEY,token TEXT,expires_at INTEGER);
  INSERT INTO leads(id,name,category,priority) VALUES (1,'Sekolah A','sekolah',90),(2,'Hotel B','hotel',10);
 `);
 const c={execute:async ({sql,args=[]})=>/^(SELECT|PRAGMA)/i.test(sql)?{rows:db.prepare(sql).all(...args)}:{rowsAffected:db.prepare(sql).run(...args).changes}};
 return {db,c};
}
const compose=(lead,body)=>'Halo tim '+lead.name+'. '+body;

test('worker claims highest priority lead and completes draft',async()=>{
 const {db,c}=setup();
 const claimed=await claimDraftJob(c);
 assert.equal(claimed.lead.id,1);
 assert.ok(claimed.claimToken);
 const done=await completeDraftJob(c,{leadId:1,claimToken:claimed.claimToken,content:'Kami menawarkan website sekolah.',model:'cbai/glm-5.2'},compose);
 assert.equal(done.state,'ready');
 assert.match(done.draft,/Sekolah A/);
 const stale=await completeDraftJob(c,{leadId:1,claimToken:claimed.claimToken,content:'lagi',model:'cbai/glm-5.2'},compose);
 assert.equal(stale.state,'stale');
 db.close();
});

test('failed job retries with sanitized error, then regenerate requeues ready draft',async()=>{
 const {db,c}=setup();
 const first=await claimDraftJob(c);
 const failed=await completeDraftJob(c,{leadId:first.lead.id,claimToken:first.claimToken,error:'9Router HTTP 502 secret-provider-detail'},compose);
 assert.equal(failed.state,'retry');
 const row=db.prepare('SELECT last_error,state FROM draft_jobs WHERE lead_id=1').get();
 assert.equal(row.last_error,'9Router HTTP 502');
 // Make the retry due and finish it.
 db.prepare('UPDATE draft_jobs SET next_at=0 WHERE lead_id=1').run();
 const second=await claimDraftJob(c);
 assert.equal(second.lead.id,1);
 await completeDraftJob(c,{leadId:1,claimToken:second.claimToken,content:'Draft baru.',model:'cbai/glm-5.2'},compose);
 // Manual regenerate makes a ready draft claimable again.
 await enqueueDraft(c,1);
 const third=await claimDraftJob(c);
 assert.equal(third.lead.id,1);
 db.close();
});
