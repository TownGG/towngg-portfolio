import assert from 'node:assert/strict';
import worker from './admin-upload-worker.js';

const objects = new Map();
const savedParts = new Map();
const bucket = {
  async put(key, value) { objects.set(key, typeof value === 'string' ? value : new Uint8Array(value)); },
  async get(key) { const value = objects.get(key); return value === undefined ? null : { json: async () => JSON.parse(value) }; },
  async head(key) { return objects.has(key) ? {} : null; },
  async delete(key) { objects.delete(key); },
  async list() { return { objects: [...objects.keys()].filter(key => key.startsWith('tasks/')).map(key => ({ key })), truncated: false }; },
  async createMultipartUpload(key) { return { uploadId: 'test-upload' }; },
  resumeMultipartUpload(key, uploadId) { return {
    async uploadPart(number, bytes) { savedParts.set(number, new Uint8Array(bytes)); return { partNumber: number, etag: 'etag-1' }; },
    async complete() { objects.set(key, savedParts.get(1)); },
    async abort() {}
  }; }
};
const env = { ADMIN_UPLOAD_SECRET: 'test-admin', GITHUB_TOKEN: 'git-token', PPT_FILES: bucket };
const post = async (action, payload, headers = {}) => {
  const req = new Request(`https://towngg.com/api/admin/ppt-${action}`, {
    method: 'POST', headers: { 'X-Admin-Key': 'test-admin', ...headers, ...(payload instanceof Uint8Array ? {} : { 'Content-Type': 'application/json' }) },
    body: payload instanceof Uint8Array ? payload : JSON.stringify(payload)
  });
  const response = await worker.fetch(req, env);
  return { status: response.status, body: await response.json() };
};

const init = await post('init', { name: 'test.pptx', size: 10, draft: true });
assert.equal(init.status, 200);
const { id, uploadId } = init.body;
let task = JSON.parse(objects.get(`tasks/${id}.json`));
assert.equal(task.draft, true);
assert.equal(task.prompt, '');
assert.equal(task.status, 'uploading');

const part = await post('part', new Uint8Array(10), { 'X-Ppt-Id': id, 'X-Ppt-Upload-Id': uploadId, 'X-Ppt-Part': '1' });
assert.equal(part.status, 200);
const complete = await post('complete', { id, uploadId, parts: [{ partNumber: 1, etag: 'etag-1' }] });
assert.equal(complete.body.status, 'ready');
task = JSON.parse(objects.get(`tasks/${id}.json`));
assert.equal(task.draft, true);
assert.equal(task.status, 'ready');

const list = await post('list', {});
assert.equal(list.body.tasks.length, 0, 'drafts should not appear in normal task list');
const tooShort = await post('submit', { id, prompt: 'a' });
assert.notEqual(tooShort.status, 200);
assert.equal(JSON.parse(objects.get(`tasks/${id}.json`)).draft, true);

const discard = await post('discard', { id });
assert.equal(discard.status, 200);
assert.equal(objects.has(`tasks/${id}.json`), false);
console.log('Draft upload staging lifecycle: PASS');
