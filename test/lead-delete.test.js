import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {deleteNewLeads} from '../lib/lead-delete.js';

test('bulk deletion hides only untouched leads while preserving deduplication keys',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE leads(id INTEGER PRIMARY KEY,name_key TEXT UNIQUE,status TEXT,deleted_at TEXT,updated_at TEXT); CREATE TABLE attempts(lead_id INTEGER); INSERT INTO leads(id,name_key,status) VALUES (1,'a','new'),(2,'b','manual'),(3,'c','new'); INSERT INTO attempts VALUES(3)");
 const c={execute:async({sql,args})=>({rowsAffected:db.prepare(sql).run(...args).changes})};
 assert.equal(await deleteNewLeads(c,[1,2,3]),1);
 assert.equal(await deleteNewLeads(c,[1]),0);
 assert.equal(db.prepare('SELECT deleted_at IS NOT NULL AS hidden FROM leads WHERE id=1').get().hidden,1);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads WHERE deleted_at IS NULL').get().n,2);
 assert.throws(()=>db.prepare("INSERT INTO leads(name_key,status) VALUES ('a','new')").run(),/UNIQUE/);
 db.close();
});
