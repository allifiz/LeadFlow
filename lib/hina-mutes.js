import {phoneNumber,mobileNumber} from './core.js';

export function normalizeMutePhone(input){
 const phone=phoneNumber(input);
 return mobileNumber(phone)?phone:null;
}
export async function listMutedPhones(c){
 return (await c.execute({sql:'SELECT phone FROM hina_mutes ORDER BY phone',args:[]})).rows.map(x=>x.phone);
}
export async function listMuteRows(c){
 return (await c.execute({sql:'SELECT phone,created_at FROM hina_mutes ORDER BY created_at DESC,phone',args:[]})).rows;
}
export async function saveHinaMute(c,phone,enabled){
 await c.execute({sql:enabled?'INSERT OR IGNORE INTO hina_mutes(phone) VALUES (?)':'DELETE FROM hina_mutes WHERE phone=?',args:[phone]});
}
