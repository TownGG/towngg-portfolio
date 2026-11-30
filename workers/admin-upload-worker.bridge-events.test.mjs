import assert from 'node:assert/strict';
import worker from './admin-upload-worker.js';

const taskId = 'PPT-20261130-ABCDEF123456';
const store = new Map([
  ['tasks/' + taskId + '.json', JSON.stringify({
    id: taskId,
    name: 'timing-test.pptx',
    size: 123,
    createdAt: '2026-11-30T11:36:24.554Z',
    status: 'email_sent'
  })]
]);

const bucket = {
  async get(key) {
    if (!store.has(key)) return null;
    const value = store.get(key);
    return { async json() { return JSON.parse(value); } };
  },
  async put(key, value) {
    store.set(key, typeof value === 'string' ? value : Buffer.from(value).toString('utf8'));
  }
};

const env = {
  PPT_FILES: bucket,
  ADMIN_UPLOAD_SECRET: 'admin-secret',
  PPT_BRIDGE_EVENTS_SECRET: 'bridge-secret'
};

const endpoint = 'https://towngg.com/api/admin/ppt-bridge-events';
const events = [
  { event: 'dsh_discovered', ts: '2026-11-30T11:36:25.367Z', durationMs: 0, ok: true },
  { event: 'dsh_session_created', ts: '2026-11-30T11:37:18.761Z', durationMs: 53394, ok: true, sessionUrl: 'https://chatgpt.com/g/g-test/c/session-test' },
  { event: 'dsh_g_sent', ts: '2026-11-30T11:37:18.811Z', durationMs: 53444, ok: true }
];

async function post(token, body = { taskId, events }) {
  return worker.fetch(new Request(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Ppt-Bridge-Token': token },
    body: JSON.stringify(body)
  }), env);
}

const unauthorized = await post('wrong');
assert.equal(unauthorized.status, 401);

const first = await post('bridge-secret');
assert.equal(first.status, 200);
const firstBody = await first.json();
assert.equal(firstBody.success, true);
assert.equal(firstBody.accepted, 3);
assert.equal(firstBody.total, 3);

const saved = JSON.parse(store.get('tasks/' + taskId + '.json'));
assert.deepEqual(saved.bridgeEvents.map(item => item.event), ['dsh_discovered', 'dsh_session_created', 'dsh_g_sent']);
assert.equal(saved.timings.length, 3);
assert.equal(saved.timings[1].sessionUrl, events[1].sessionUrl);
assert.equal(saved.timings[2].durationMs, 53444);

const duplicate = await post('bridge-secret');
assert.equal(duplicate.status, 200);
const duplicateBody = await duplicate.json();
assert.equal(duplicateBody.accepted, 0);
assert.equal(duplicateBody.total, 3);
assert.equal(JSON.parse(store.get('tasks/' + taskId + '.json')).timings.length, 3);

const query = await worker.fetch(new Request(endpoint + '?taskId=' + encodeURIComponent(taskId), {
  method: 'GET',
  headers: { 'X-Admin-Key': 'admin-secret' }
}), env);
assert.equal(query.status, 200);
const queryBody = await query.json();
assert.equal(queryBody.events.length, 3);
assert.equal(queryBody.events[1].event, 'dsh_session_created');

const invalidEvent = await post('bridge-secret', {
  taskId,
  events: [{ event: 'unexpected_event', ts: '2026-11-30T11:40:00.000Z' }]
});
assert.equal(invalidEvent.status, 400);

const invalidUrl = await post('bridge-secret', {
  taskId,
  events: [{ event: 'dsh_session_created', ts: '2026-11-30T11:40:00.000Z', sessionUrl: 'https://example.com/not-allowed' }]
});
assert.equal(invalidUrl.status, 400);

console.log('PPT bridge event sync tests: PASS');
