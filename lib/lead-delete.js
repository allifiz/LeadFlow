export async function deleteNewLeads(c,ids){
 const placeholders=ids.map(()=>'?').join(',');
 const result=await c.execute({sql:`UPDATE leads SET deleted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id IN (${placeholders}) AND status='new' AND deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM attempts WHERE attempts.lead_id=leads.id)`,args:ids});
 return result.rowsAffected;
}
