import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {normalizeMutePhone,listMutedPhones,listMuteRows,saveHinaMute} from '../lib/hina-mutes.js';

test('number mute is independent of leads and can be reversed',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE hina_mutes (phone TEXT PRIMARY KEY,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
 const c={execute:async ({sql,args=[]})=>/^(SELECT|PRAGMA)/i.test(sql)?{rows:db.prepare(sql).all(...args)}:{rowsAffected:db.prepare(sql).run(...args).changes}};
 assert.equal(normalizeMutePhone('0812 3456 7890'),'6281234567890');
 assert.equal(normalizeMutePhone('+62 812-3456-7890'),'6281234567890');
 assert.equal(normalizeMutePhone('0221234567'),null);
 await saveHinaMute(c,'6281234567890',true);
 await saveHinaMute(c,'6281234567890',true);
 assert.deepEqual(await listMutedPhones(c),['6281234567890']);
 assert.equal((await listMuteRows(c))[0].phone,'6281234567890');
 await saveHinaMute(c,'6281234567890',false);
 assert.deepEqual(await listMutedPhones(c),[]);
 db.close();
});
