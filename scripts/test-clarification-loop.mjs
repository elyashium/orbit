import assert from 'node:assert/strict';
const base='http://127.0.0.1:8787/api';
const api=async(path,body,method=body?'POST':'GET')=>{const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const d=await r.json();assert.ok(r.ok,d.error);return d;};
const idle=async(id)=>{for(let start=Date.now();Date.now()-start<180000;){const c=await api(`/campaigns/${id}`);if(!c.busy)return c;await new Promise(r=>setTimeout(r,1000));}throw Error('Timed out');};
const brand=(await api('/brands')).find(b=>b.status==='ready');assert.ok(brand,'Compile a brand first');
const created=[];
try {
 for(const brief of ['Something for next month, maybe social.', 'We have not decided which product to promote or whether this is for existing customers or new prospects. Those choices are still open; do not reuse an earlier campaign as the decision. We can only run one campaign.']){
 let c=await api('/campaigns',{brandId:brand.id,brief});created.push(c.id);c=await idle(c.id);
 console.log('BRIEF',brief,'STATE',c.state);
 const qs=c.messages.findLast(m=>m.card?.type==='questions')?.card.questions;
 assert.equal(c.state,'clarifying');assert.ok(qs?.length);assert.equal(c.plans.length,0);assert.equal(c.assets.length,0);
 for(const q of qs){assert.ok(q.options.length>=2);assert.ok(q.options.includes(q.recommended));console.log('QUESTION',q.question,'RECOMMENDED',q.recommended);}
 const count=c.messages.filter(m=>m.card?.type==='questions').length;
 await api(`/campaigns/${c.id}/messages`,{text:'Use your recommendations. Do not write yet.'});c=await idle(c.id);
 assert.equal(c.state,'planned');assert.ok(c.plans.length);assert.equal(c.assets.length,0);assert.equal(c.messages.filter(m=>m.card?.type==='questions').length,count);
 console.log('PASS: question -> recommendation -> plan; no writing, no repeated question round');
 }
 let c=await api('/campaigns',{brandId:brand.id,brief:'What is the exact wording we can use about FedRAMP?'});created.push(c.id);c=await idle(c.id);
 assert.equal(c.state,'intake');assert.equal(c.plans.length,0);assert.equal(c.assets.length,0);assert.ok(!c.messages.some(m=>m.card?.type==='questions'));
 console.log('PASS: brand question stays a lookup, not a campaign clarification');
} finally {for(const id of created)await api(`/campaigns/${id}`,undefined,'DELETE');}
