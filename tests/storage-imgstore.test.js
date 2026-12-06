'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ImgstoreStorage } = require('../src/storage/imgstore');
const { createStorage } = require('../src/storage');
const { checkStorageDriver } = require('../scripts/check-storage-driver');
const cfg = { baseUrl: 'https://images.invalid/', apiKey: '测试密钥', publicBase: 'https://cdn.invalid/files/uploads', prefix: 'uploads' };

// 所有 HTTP 都使用 fetch 桩；意外请求也不会访问外网。
function stub(t, handler) {
  const calls = [];
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, ...options });
    assert.ok(options.signal instanceof AbortSignal);
    return handler ? handler(url, options) : new Response('abc', { headers: { 'content-type': 'image/png', 'content-length': '3', etag: '"v1"' } });
  };
  return calls;
}

test('工厂选择 local、r2、imgstore，配置传入对应实现', async t => {
  stub(t, () => assert.fail('选型不应请求网络'));
  const { LocalStorage } = require('../src/storage/local');
  const { R2Storage } = require('../src/storage/r2');
  t.mock.method(LocalStorage.prototype, 'init', async () => {});
  const token = {};
  t.mock.method(R2Storage, 'create', async value => { assert.equal(value, token); return new R2Storage(value, {}); });
  assert.ok(await createStorage({ storage: { driver: 'local', localDir: os.tmpdir() } }) instanceof LocalStorage);
  assert.ok(await createStorage({ storage: { driver: 'r2', r2: token } }) instanceof R2Storage);
  assert.ok(await createStorage({ storage: { driver: 'imgstore', imgstore: cfg } }) instanceof ImgstoreStorage);
});

test('PUT 保持月份 key、公网 URL、鉴权及请求体', async t => {
  const calls = stub(t);
  const storage = await ImgstoreStorage.create(cfg);
  const body = Buffer.from('abc');
  const result = await storage.put(body, '测试.PNG', 'image/png');
  assert.match(result.key, /^\d{6}\/\d+-[a-f0-9]{8}\.png$/);
  assert.equal(result.url, cfg.publicBase + '/' + result.key);
  assert.equal(calls[0].url, 'https://images.invalid/put/uploads/' + result.key);
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].headers['X-Api-Key'], cfg.apiKey);
  assert.equal(calls[0].body, body);
  assert.equal(calls[0].headers['Content-Type'], 'image/png');
});

test('GET、HEAD、缩略读取、DELETE 与 STATS 的路径及返回结构', async t => {
  const calls = stub(t, url => url.endsWith('/stats') ? Response.json({ bytes: 3, total: 10, free: 7, files: 1 }) : new Response('abc', { headers: { 'content-type': 'image/png', 'content-length': '3', etag: '"v1"' } }));
  const storage = await ImgstoreStorage.create(cfg);
  assert.deepEqual(await storage.get('202612/图 片.png'), { buffer: Buffer.from('abc'), contentType: 'image/png' });
  const stat = await storage.statForThumbnail('202612/a.png');
  assert.equal(stat.size, 3); assert.equal(stat.etag, '"v1"');
  const result = await storage.readForThumbnail('202612/a.png', { ifMatch: stat.etag, maxBytes: 3 });
  assert.equal(result.buffer.toString(), 'abc'); assert.equal(result.version, '"v1"');
  await storage.delete('202612/a.png');
  assert.deepEqual(await storage.usage(), { driver: 'imgstore', usedBytes: 3, totalBytes: 10, freeBytes: 7, objectCount: 1 });
  assert.deepEqual(calls.map(c => c.method || 'GET'), ['GET', 'HEAD', 'GET', 'DELETE', 'GET']);
  assert.equal(calls[0].url, 'https://images.invalid/files/uploads/202612/%E5%9B%BE%20%E7%89%87.png');
  assert.equal(calls[1].url, 'https://images.invalid/files/uploads/202612/a.png');
  assert.equal(calls[2].headers['If-Match'], '"v1"');
  assert.equal(calls[3].url, 'https://images.invalid/delete/uploads/202612/a.png');
  assert.equal(calls[3].headers['X-Api-Key'], cfg.apiKey);
  assert.equal(calls[4].url, 'https://images.invalid/stats');
});

test('非法 key 和配置在请求前拒绝', async t => {
  stub(t, () => assert.fail('非法输入不应发请求'));
  const storage = await ImgstoreStorage.create(cfg);
  for (const key of ['../a', '/a', 'a/../b', 'a\\b', 'a%2fb', 'a?b', 'a#b', '']) {
    for (const method of ['get', 'delete', 'statForThumbnail', 'readForThumbnail']) await assert.rejects(storage[method](key), { code: 'BAD_KEY' });
    assert.throws(() => storage.publicUrl(key), { code: 'BAD_KEY' });
  }
  await assert.rejects(ImgstoreStorage.create(), /配置不完整/);
  for (const baseUrl of ['ftp://example.com', 'https://example.com/?a=1', 'https://example.com/#x', 'https://user:pass@example.com', '坏地址']) await assert.rejects(ImgstoreStorage.create({ ...cfg, baseUrl }));
  await assert.rejects(ImgstoreStorage.create({ ...cfg, prefix: '../uploads' }), { code: 'BAD_KEY' });
});

test('404 读取映射 ENOENT，删除保持幂等', async t => {
  stub(t, () => new Response('', { status: 404 }));
  const storage = await ImgstoreStorage.create(cfg);
  for (const method of ['get', 'statForThumbnail', 'readForThumbnail']) await assert.rejects(storage[method]('a.png'), { code: 'ENOENT' });
  await storage.delete('a.png');
});

test('服务错误与网络错误传递', async t => {
  stub(t, () => new Response('服务错误', { status: 500 }));
  const storage = await ImgstoreStorage.create(cfg);
  for (const method of ['get', 'delete', 'statForThumbnail', 'readForThumbnail', 'usage']) await assert.rejects(storage[method]('a.png'), /500/);
  await assert.rejects(storage.put(Buffer.from('abc')), /500/);
  globalThis.fetch = async () => { throw new Error('网络中断'); };
  await assert.rejects(storage.get('a.png'), /网络中断/);
});

test('缩略图预检及流式大小限制', async t => {
  const storage = await ImgstoreStorage.create(cfg);
  stub(t, () => new Response('abcd', { headers: { 'content-length': '4' } }));
  await assert.rejects(storage.readForThumbnail('a.png', { maxBytes: 3 }), { code: 'TOO_LARGE' });
  globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('ab')); controller.enqueue(Buffer.from('cd')); controller.close(); } }));
  await assert.rejects(storage.readForThumbnail('a.png', { maxBytes: 3 }), { code: 'TOO_LARGE' });
});

test('条件读取失败通知缩略图重试，外部中止信号传入', async t => {
  stub(t, () => new Response('', { status: 412 }));
  const storage = await ImgstoreStorage.create(cfg);
  await assert.rejects(storage.readForThumbnail('a.png', { ifMatch: '"old"' }), { code: 'SOURCE_CHANGED' });
  globalThis.fetch = async (_url, options) => { options.signal.throwIfAborted(); assert.fail('应已中止'); };
  const signal = AbortSignal.abort(new Error('用户中止'));
  for (const method of ['statForThumbnail', 'readForThumbnail']) await assert.rejects(storage[method]('a.png', { signal }), /用户中止/);
});

test('部署检查 CLI 对未知驱动及缺失变量非零退出', () => {
  const script = path.resolve(__dirname, '../scripts/check-storage-driver.js');
  for (const driver of ['unknown', '../local', 'imgstore']) {
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, STORAGE_DRIVER: driver, IMGSTORE_BASE_URL: '', IMGSTORE_API_KEY: '', IMGSTORE_PUBLIC_BASE: '' } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /存储驱动检查失败/);
    if (driver === 'imgstore') for (const name of ['IMGSTORE_BASE_URL', 'IMGSTORE_API_KEY', 'IMGSTORE_PUBLIC_BASE']) assert.ok(result.stderr.includes(name));
  }
});

test('部署检查读取 .env、进程优先、检测实现缺失', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imgstore-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src/storage'), { recursive: true });
  fs.writeFileSync(path.join(root, '.env'), 'STORAGE_DRIVER=imgstore\nIMGSTORE_BASE_URL="https://images.invalid"\nIMGSTORE_API_KEY="测试值"\nIMGSTORE_PUBLIC_BASE=https://cdn.invalid/files/uploads/\n');
  assert.throws(() => checkStorageDriver({ root, env: {} }), /实现不存在/);
  for (const driver of ['local', 'r2', 'imgstore']) fs.writeFileSync(path.join(root, `src/storage/${driver}.js`), '');
  assert.equal(checkStorageDriver({ root, env: {} }), 'imgstore');
  for (const driver of ['local', 'r2', 'imgstore', '']) assert.equal(checkStorageDriver({ root, env: { STORAGE_DRIVER: driver } }), driver || 'local');
  assert.throws(() => checkStorageDriver({ root, env: { IMGSTORE_API_KEY: ' ' } }), /IMGSTORE_API_KEY/);
});
