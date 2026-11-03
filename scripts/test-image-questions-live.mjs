// Reproduce the user's exact question through the running app, without changing their campaign.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
const api = async (path, body) => {
  const r = await fetch('http://127.0.0.1:8787/api' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await r.json();
  assert.ok(r.ok, data.error);
  return data;
};
const brand = (await api('/brands')).find(b => b.name === 'Wickhold' && b.status === 'ready');
const full = await api(`/brands/${brand.id}`);
let c = await api('/campaigns', { brandId: brand.id, brief: 'which images were flagged wrong and what can we change in them?' });
const start = Date.now();
while (true) {
  c = await api(`/campaigns/${c.id}`);
  if (!c.busy) break;
  assert.ok(Date.now() - start < 180000, 'Question timed out');
  await new Promise(r => setTimeout(r, 1000));
}
const answer = c.messages.filter(m => m.role === 'assistant').map(m => [m.text, ...(m.card?.type === 'guidance' ? m.card.items.map(s => `${s.title}\n${s.detail}\n${s.nextStep}`) : []), ...(m.card?.type === 'guidance' ? m.card.sources : [])].join('\n')).join('\n\n');
console.log(answer);
writeFileSync('.data/test-logs/image-question.json', JSON.stringify({ id: c.id, answer, messages: c.messages }, null, 2));
assert.equal(c.state, 'intake');
assert.equal(c.plans.length, 0);
assert.equal(c.assets.length, 0);
for (const im of full.images.filter(im => im.blocked)) assert.ok(answer.includes(im.file), `Missing blocked file: ${im.file}`);
assert.match(answer, /Brand kit \/ Images/);
const guidance = c.messages.find(m => m.card?.type === 'guidance')?.card;
assert.ok(guidance?.items.length, 'Recommendations should be structured guidance cards');
assert.ok(guidance.items.every(s => s.title && s.detail && s.nextStep), 'Each card needs a finding and actionable next step');
const after = await api(`/brands/${brand.id}`);
assert.deepEqual(after.images, full.images, 'Question must not change image permissions');
console.log(`PASS: every blocked filename listed; kit cited; no plan, assets or image mutations. Campaign ${c.id}`);
