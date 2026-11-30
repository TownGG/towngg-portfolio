import assert from 'node:assert/strict';
import worker from './admin-upload-worker.js';

function zipStored(files) {
  const locals = [], directory = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const filename = Buffer.from(name), bytes = Buffer.from(content);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);header.writeUInt16LE(20, 4);
    header.writeUInt32LE(bytes.length, 18);header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(filename.length, 26);
    locals.push(header, filename, bytes);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);central.writeUInt16LE(20, 4);central.writeUInt16LE(20, 6);
    central.writeUInt32LE(bytes.length, 20);central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28);central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += header.length + filename.length + bytes.length;
  }
  const center = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(center.length, 12);end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, center, end]);
}

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const deck = zipStored({
  'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>',
  'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
  'ppt/slides/slide1.xml': '<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:pic><a:blip r:embed="rId5"/></p:pic></p:sld>',
  'ppt/slides/_rels/slide1.xml.rels': '<Relationships><Relationship Id="rId5" Target="../media/image1.png"/></Relationships>',
  'ppt/media/image1.png': png
});
const id = 'PPT-20261130-ABCDEF123456', token = 'preview-safe-token';
const objects = new Map([
  ['tasks/' + id + '.json', Buffer.from(JSON.stringify({id, status:'completed', totalPages:1, downloadToken:token, downloadExpiresAt:Date.now()+600000}))],
  ['results/' + id + '.pptx', deck]
]);
const bucket = {
  async get(key) {
    const value = objects.get(key);
    return value ? {
      size:value.byteLength, body:new Blob([value]).stream(),
      json:async()=>JSON.parse(value.toString()),
      arrayBuffer:async()=>value.buffer.slice(value.byteOffset,value.byteOffset+value.byteLength)
    } : null;
  },
  async put(key,bytes) {objects.set(key,Buffer.from(bytes));}
};
let conversions = 0;
const images = {
  input() {return {
    transform(config) {assert.equal(config.width,480);return this;},
    output(config) {assert.equal(config.format,'image/webp');return this;},
    async response() {conversions++;return new Response(new Uint8Array([82,73,70,70,1,2,3,4,87,69,66,80]));}
  };}
};
const env = {ADMIN_UPLOAD_SECRET:'admin',GITHUB_TOKEN:'git-token',PPT_FILES:bucket,IMAGES:images};
const endpoint = 'https://towngg.com/api/admin/ppt-slide?id='+id+'&page=1&token='+token;

const health = await worker.fetch(new Request('https://towngg.com/api/admin/ppt-health',{method:'POST',headers:{'X-Admin-Key':'admin'}}),env);
assert.equal((await health.json()).gallerySupported,true);
const first = await worker.fetch(new Request(endpoint),env);
assert.equal(first.status,200);
assert.equal(first.headers.get('Content-Type'),'image/webp');
assert.equal((await first.arrayBuffer()).byteLength,12);
assert.equal(conversions,1);
const second = await worker.fetch(new Request(endpoint),env);
assert.equal(second.status,200);
assert.equal(conversions,1,'R2 preview cache should avoid a repeated image transformation');
const full = await worker.fetch(new Request(endpoint+'&full=1'),env);
assert.equal(full.status,200);
assert.deepEqual(Buffer.from(await full.arrayBuffer()),png);
assert.equal(full.headers.get('Content-Type'),'image/png');
const forbidden = await worker.fetch(new Request(endpoint.replace(token,'wrong-token')),env);
assert.equal(forbidden.status,403);
console.log('PPT on-demand lightweight gallery: PASS');
