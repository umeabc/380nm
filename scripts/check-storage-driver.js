'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

function checkStorageDriver({ root = path.join(__dirname, '..'), env = process.env } = {}) {
  const file = path.join(root, '.env');
  const values = { ...(fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {}), ...env };
  const driver = values.STORAGE_DRIVER || 'local';
  if (!['local', 'r2', 'imgstore'].includes(driver)) throw new Error(`不支持的存储驱动 STORAGE_DRIVER：${driver}`);
  const implementation = path.join(root, 'src', 'storage', `${driver}.js`);
  if (!fs.existsSync(implementation) || !fs.statSync(implementation).isFile()) {
    throw new Error(`存储驱动实现不存在：src/storage/${driver}.js，请勿部署`);
  }
  if (driver === 'imgstore') {
    const missing = ['IMGSTORE_BASE_URL', 'IMGSTORE_API_KEY', 'IMGSTORE_PUBLIC_BASE'].filter(k => !String(values[k] || '').trim());
    if (missing.length) throw new Error(`imgstore 配置不完整，缺少：${missing.join('、')}`);
  }
  return driver;
}
if (require.main === module) {
  try { console.log(`存储驱动检查通过：${checkStorageDriver()}`); }
  catch (error) { console.error(`存储驱动检查失败：${error.message}`); process.exitCode = 1; }
}
module.exports = { checkStorageDriver };
