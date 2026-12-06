'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Text = require('../public/js/text-render');
const { renderBody } = require('../src/render');
const { templateColumns } = require('../src/template-columns');

test('图片 PID：URL 解析限定 Pixiv 域名与作品路径', () => {
  for (const url of ['https://www.pixiv.net/artworks/152763138', 'http://pixiv.net/artworks/152763138/', 'pixiv.net/artworks/152763138', 'www.pixiv.net/artworks/152763138?x=1', 'https://www.pixiv.net/ARTWORKS/152763138#p']) assert.equal(Text.pixivPicIdFromUrl(url), '152763138');
  for (const url of ['', 'invalid', 'https://x.com/a/status/152763138', 'https://pixiv.net.evil.org/artworks/123', 'https://evil.org/pixiv.net/artworks/123', 'https://pixiv.net/users/123', 'https://pixiv.net/artworks/123abc', 'ftp://pixiv.net/artworks/123']) assert.equal(Text.pixivPicIdFromUrl(url), '');
  assert.equal(Text.workPixivPicId({ platform: 'pixiv', workId: '123', pixivId: '42' }), '123');
  assert.equal(Text.workPixivPicId({ platform: 'x', workId: '123' }), '');
  assert.equal(Text.resolvePixivPicId({ platform: 'x', pixivPicId: '123' }), '123');
  assert.equal(Text.resolvePixivPicId({ sourceUrl: 'https://x.com/a/status/123', pixivPicId: '123' }), '123');
  assert.equal(Text.resolvePixivPicId({ url: 'https://pixiv.net/artworks/123', pixivPicId: '456' }), '456');
  assert.equal(Text.pixivPicIdFromUrl('https://www.pixiv.net/en/artworks/152763138'), '152763138');
  assert.equal(Text.resolvePixivPicId({ platform: 'x', url: 'https://pixiv.net/i/123' }), '');
  for (const key of ['url', 'sourceUrl']) {
    assert.equal(Text.workPixivPicId({ platform: 'pixiv', [key]: 'https://www.pixiv.net/i/152763138' }), '152763138');
  }
});

test('图片 PID：/i/ 短链保留显式 PID', () => {
  assert.equal(Text.render('[{{pixivPicId}}]', { url: 'https://www.pixiv.net/i/152763138', pixivPicId: '152763138' }), '[152763138]');
});

test('图片 PID：仅 /i/ 短链推导 PID', () => {
  assert.equal(Text.render('[{{pixivPicId}}]', { url: 'https://www.pixiv.net/i/152763138' }), '[152763138]');
});

test('图片 PID：显式 PID 优先于 X 链接', () => {
  assert.equal(Text.render('[{{pixivPicId}}]', { pixivPicId: '777', url: 'https://x.com/a/status/1' }), '[777]');
});

test('图片 PID：仅 X 链接输出空', () => {
  assert.equal(Text.render('[{{pixivPicId}}]', { url: 'https://x.com/a/status/1' }), '[]');
});

test('图片 PID：旧变量在服务端与草稿预览共享正文渲染并保留作者 ID', () => {
  const tpl = { content: '{{credit}}', signatureFormat: '作者 {{pixivId}} / 图片 {{pixivPicId}}' };
  const variables = { url: 'pixiv.net/artworks/152763138', pixivId: '42', credit: '旧署名' };
  assert.equal(renderBody(tpl, variables), '作者 42 / 图片 152763138');
  assert.equal(Text.body(tpl, variables), renderBody(tpl, variables));
  assert.equal(Text.body(tpl, { ...variables, url: 'https://x.com/a/status/123' }), '作者 42 / 图片 ');
  assert.ok(templateColumns(tpl).some(column => column.key === 'pixivPicId'));
});

test('图片 PID：前端真实 makeCredit 经 vm 调用', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/pages/batch.js'), 'utf8');
  const functionSource = source.slice(source.indexOf('  function makeCredit('), source.indexOf('\n  async function', source.indexOf('  function makeCredit(')));
  const context = vm.createContext({ TextRender: Text });
  vm.runInContext(functionSource + '\nthis.credit = makeCredit;', context);
  const tpl = { category: 'batch', signatureFormat: '{{pixivPicId}} / {{pixivId}}' };
  assert.equal(context.credit({ platform: 'pixiv', workId: '152763138', pixivId: '42' }, tpl), '152763138 / 42');
  assert.equal(context.credit({ platform: 'x', workId: '999' }, tpl), ' / ');
});

test('图片 PID：HTTP 校验及旧批量草稿入队生成正文', async () => {
  const express = require('express');
  const { Store } = require('../src/store');
  const createRoutes = require('../src/routes');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '380nm-pid-'));
  const store = new Store(path.join(dir, 'db.json')); await store.init();
  const user = store.listUsers()[0], token = store.createSession(user.id);
  const app = express(); app.use(express.json()); app.use('/api', createRoutes({ store, storage: {}, bili: {}, scheduler: {} }));
  const server = app.listen(0); await new Promise(resolve => server.once('listening', resolve));
  const req = async (method, endpoint, body) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api' + endpoint, { method, headers: { Cookie: 'sid=' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    const input = { name: '图片PID', category: 'batch', content: '{{credit}}', signatureFormat: 'PID {{pixivPicId}} / 作者 {{pixivId}}', maxImages: 0, variables: [] };
    assert.equal((await req('POST', '/templates', { ...input, signatureFormat: '{{unknown}}' })).status, 400);
    const created = await req('POST', '/templates', input); assert.equal(created.status, 200);
    await store.addAccount({ id: 'pid-account', userId: user.id, name: '测试' });
    const row = { id: 'pid-row', status: 'ready', config: { templateId: created.body.template.id, accountId: 'pid-account' }, url: 'https://pixiv.net/artworks/152763138', variables: { pixivId: '42' }, credit: '过期署名', images: [], selectedImages: [], scheduledAt: new Date(Date.now() + 3600000).toISOString() };
    const saved = await req('PUT', '/batch-draft', { revision: 0, rows: [row], config: {} }); assert.equal(saved.status, 200);
    const queued = await req('POST', '/batch-draft/enqueue', { revision: saved.body.revision, rowIds: [row.id] });
    assert.deepEqual(queued.body.failed, []);
    const job = store.getJob(queued.body.created[0].id);
    assert.equal(job.text, 'PID 152763138 / 作者 42');
    assert.equal(job.variables.pixivPicId, '152763138');
    await store.addDraft({ id: 'old-pid-draft', userId: user.id, templateId: created.body.template.id, templateName: input.name, text: '旧正文', url: row.url, variables: { pixivId: '42' }, images: [], type: '原创', slots: {}, scheduledAt: row.scheduledAt });
    const drafts = await req('GET', '/drafts');
    assert.equal(drafts.body.drafts.find(draft => draft.id === 'old-pid-draft').text, job.text);
    const published = await req('POST', '/drafts/old-pid-draft/publish', {});
    assert.equal(published.status, 200);
    assert.equal(published.body.job.text, job.text);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await store.flushNow(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
