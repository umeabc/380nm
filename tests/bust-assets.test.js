const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('bust-assets 自动同步缩略图和页面版本且重复执行不变', () => {
  const root = path.join(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '380nm-bust-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.mkdirSync(path.join(dir, 'public', 'js'), { recursive: true });
    fs.copyFileSync(path.join(root, 'scripts', 'bust-assets.js'), path.join(dir, 'scripts', 'bust-assets.js'));
    fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
    const commonPath = path.join(dir, 'public', 'js', 'common.js');
    fs.writeFileSync(commonPath, fs.readFileSync(path.join(root, 'public', 'js', 'common.js'), 'utf8').replace(/^var THUMB_V = '[^']*';$/m, "var THUMB_V = 'old';"));
    const htmlPath = path.join(dir, 'public', 'index.html');
    fs.writeFileSync(htmlPath, '<script src="/js/common.js?v=old"></script><link href="/css/app.css?v=old">');
    const run = () => execFileSync(process.execPath, [path.join(dir, 'scripts', 'bust-assets.js')]);
    run();
    const common = fs.readFileSync(commonPath, 'utf8');
    const version = require('../package.json').version;
    assert.equal(common.match(/^var THUMB_V = '([^']*)';$/m)[1], version);
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.ok(html.includes('/js/common.js?v=' + version));
    assert.ok(html.includes('/css/app.css?v=' + version));
    run();
    assert.equal(fs.readFileSync(commonPath, 'utf8'), common);
    assert.equal(fs.readFileSync(htmlPath, 'utf8'), html);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
