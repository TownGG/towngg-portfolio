import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = await mkdtemp(join(tmpdir(), 'ppt-receipt-test-'));
const client = fileURLToPath(new URL('../tools/ppt-agent-client.mjs', import.meta.url));
const file = join(dir, 'result.pptx');
const mock = join(dir, 'mock.mjs');
const id = 'PPT-20261208-000000000001';
try {
  await writeFile(file, Buffer.from('PKabcd'));
  await writeFile(mock, `
    import assert from 'node:assert/strict';
    const uploadId = 'a'.repeat(137) + 'Vv-_';
    globalThis.fetch = async (_url, {headers, body}) => {
      const action = headers['X-Ppt-Agent-Action'];
      const reply = data => Response.json({success:true, ...data});
      if (process.env.RESUME) assert.equal(action, 'result-complete');
      if (action === 'result-init') return reply({uploadId, chunkSize:4});
      if (action === 'result-part') {
        assert.equal(headers['X-Ppt-Upload-Id'], uploadId);
        const partNumber = Number(headers['X-Ppt-Part']);
        return reply({partNumber, etag:'Ab' + partNumber});
      }
      assert.deepEqual(JSON.parse(body), {uploadId, parts:[{partNumber:1,etag:'Ab1'},{partNumber:2,etag:'Ab2'}]});
      return process.env.RESUME ? reply({id:process.env.PPT_TASK_ID,status:'completed'}) : new Response(null,{status:503});
    };
  `);
  const run = (extra, env) => spawnSync(process.execPath, ['--import', mock, client, 'upload', file, ...extra],
    {encoding:'utf8', env:{...process.env, PPT_TASK_ID:id, PPT_AGENT_TOKEN:'test-only', ...env}});
  const first = run([], {});
  assert.equal(first.status, 1);
  assert.match(first.stderr, /503/);
  const receipt = first.stdout.match(/Upload receipt: (.+)/)[1].trim();
  assert.ok(!(await readFile(receipt, 'utf8')).includes('test-only'));
  const resumed = run([receipt], {RESUME:'1'});
  assert.equal(resumed.status, 0, resumed.stderr);
  await writeFile(file, 'PKabce');
  assert.match(run([receipt], {RESUME:'1'}).stderr, /does not match/);
} finally {
  await rm(dir, {recursive:true, force:true});
}
