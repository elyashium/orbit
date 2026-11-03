// Exercise restart recovery without restarting the dev server or touching persisted campaigns.
import assert from 'node:assert/strict';
import { recoverInterrupted } from '../server/agent.js';
import { store } from '../server/store.js';
import type { Campaign } from '../shared/types.js';

const fixture = (id: string, messages: unknown[]) => ({ id, state: 'intake', assets: [], messages }) as unknown as Campaign;
const running = fixture('running-step', [{ role: 'assistant', text: 'Looking that up', card: { type: 'steps', steps: [{ label: 'Searching the web', status: 'running' }, { label: 'Read brand', status: 'done' }] } }]);
const unanswered = fixture('unanswered', [{ role: 'user', text: 'Plan a campaign' }]);
const completed = fixture('completed', [{ role: 'assistant', text: 'Done', card: { type: 'steps', steps: [{ label: 'Read brand', status: 'done' }] } }]);
const saved: string[] = [];
const originalCampaigns = store.campaigns;
const originalSave = store.saveCampaign;
try {
  store.campaigns = () => [running, unanswered, completed];
  store.saveCampaign = (c) => { saved.push(c.id); };
  recoverInterrupted();
  const card = running.messages[0].card;
  assert.equal(card?.type, 'steps');
  if (card?.type !== 'steps') throw new Error('Expected steps');
  assert.equal(card.steps[0].status, 'failed');
  assert.equal(card.steps[1].status, 'done');
  assert.match(running.messages.at(-1)!.text, /interrupted/);
  assert.match(unanswered.messages.at(-1)!.text, /interrupted/);
  assert.equal(completed.messages.length, 1);
  assert.deepEqual(saved, ['running-step', 'unanswered']);
  recoverInterrupted();
  assert.equal(running.messages.length, 2, 'Recovery must not duplicate notices');
  assert.equal(unanswered.messages.length, 2);
  assert.equal(saved.length, 2, 'Second recovery must not rewrite recovered campaigns');
  console.log('PASS: running steps, unanswered user, completed steps, persistence, idempotency');
} finally {
  store.campaigns = originalCampaigns;
  store.saveCampaign = originalSave;
}
