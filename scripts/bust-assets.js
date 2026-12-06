'use strict';
const fs = require('fs');
const path = require('path');
const V = require('../package.json').version;
const dir = path.join(__dirname, '..', 'public');
// 与页面资源同步，绕过浏览器缓存的旧缩略图错误响应。
const commonPath = path.join(dir, 'js', 'common.js');
const common = fs.readFileSync(commonPath, 'utf8');
if (!/^var THUMB_V = '[^']*';$/m.test(common)) throw new Error('缺少缩略图版本常量 THUMB_V');
fs.writeFileSync(commonPath, common.replace(/^var THUMB_V = '[^']*';$/m, `var THUMB_V = '${V}';`));
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
let n = 0;
for (const f of files) {
  const p = path.join(dir, f);
  let s = fs.readFileSync(p, 'utf8');
  const before = s;
  s = s.replace(/href="\/css\/(app|login)\.css(?:\?v=[^"]*)?"/g, `href="/css/$1.css?v=${V}"`);
  s = s.replace(/src="\/js\/([a-zA-Z0-9_/.-]+\.js)(?:\?v=[^"]*)?"/g, `src="/js/$1?v=${V}"`);
  if (s !== before) { fs.writeFileSync(p, s); n++; }
}
console.log('更新页面数:', n, '| 版本:', V);
