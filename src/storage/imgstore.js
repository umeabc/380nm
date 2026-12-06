/**
 * imgstore 存储驱动：把原图存到远端 imgstore（自建轻量图片服务，HTTPS 直读）。
 *
 * 与 r2 驱动接口完全一致：put / get / delete / usage / statForThumbnail / readForThumbnail。
 * imgstore 的路径规则是 /files/<prefix>/<name>，host 侧落盘为 <数据目录>/<prefix>/<name>，
 * 因此把 prefix 固定为 uploads，key 仍沿用本地驱动的 `<YYYYMM>/<ts>-<rand><ext>` 形式，
 * 最终 URL 形如 https://<imgstore>/files/uploads/202612/xxx.jpg。
 *
 * 环境变量：
 *   IMGSTORE_BASE_URL   写 API 地址，如 https://mfpic.basmc.org
 *   IMGSTORE_API_KEY    写操作密钥（PUT/DELETE/LIST/STATS 的 X-Api-Key）
 *   IMGSTORE_PUBLIC_BASE 读地址前缀，需以 / 结尾，如 https://mfpic.basmc.org/files/uploads/
 *   IMGSTORE_PREFIX     imgstore 侧前缀，默认 uploads
 */
const path = require('path');
const crypto = require('crypto');
const { validateKey } = require('../thumb-config');

const EXT_BY_TYPE = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/bmp': '.bmp'
};

class ImgstoreStorage {
  constructor(cfg) {
    this.cfg = cfg;
    this.name = 'imgstore';
    this.baseUrl = String(cfg.baseUrl || '').replace(/\/+$/, '');
    this.apiKey = cfg.apiKey || '';
    this.publicBase = (cfg.publicBase || '').replace(/\/*$/, '/');
    this.prefix = (cfg.prefix || 'uploads').replace(/^\/+|\/+$/g, '');
  }

  static async create(cfg = {}) {
    const missing = ['baseUrl', 'apiKey', 'publicBase'].filter((k) => !String(cfg[k] || '').trim());
    if (missing.length) {
      throw new Error('imgstore 配置不完整，缺少: ' + missing.join(', ') + '（环境变量 IMGSTORE_*）');
    }
    // 禁止查询串、片段及凭据，避免路径拼接错误。
    for (const field of ['baseUrl', 'publicBase']) {
      let url;
      try { url = new URL(cfg[field]); } catch { throw new Error(`imgstore ${field} 地址无效`); }
      if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
        throw new Error(`imgstore ${field} 必须是无查询串、片段及凭据的 HTTP(S) 地址`);
      }
    }
    const storage = new ImgstoreStorage(cfg);
    validateKey(storage.prefix);
    return storage;
  }

  /** imgstore 侧完整对象路径：uploads/<key> */
  _objectKey(key) {
    validateKey(key);
    return this._encode(`${this.prefix}/${key}`);
  }

  /** 编码后拼到 URL 上（key 允许带 /，逐段编码保留分隔符） */
  _encode(key) {
    return key.split('/').map(encodeURIComponent).join('/');
  }

  /** 公网直读地址（存进 db 的 url 字段） */
  publicUrl(key) {
    validateKey(key);
    return this.publicBase + this._encode(key);
  }

  async put(buffer, originalName = '', contentType = '') {
    let ext = path.extname(originalName || '').toLowerCase();
    if (!ext && EXT_BY_TYPE[contentType]) ext = EXT_BY_TYPE[contentType];
    if (!ext) ext = '.bin';
    const now = new Date();
    const dir = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
    const key = `${dir}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;

    const res = await fetch(`${this.baseUrl}/put/${this._objectKey(key)}`, {
      method: 'PUT',
      headers: { 'X-Api-Key': this.apiKey, 'Content-Type': contentType || 'application/octet-stream' },
      body: buffer,
      signal: AbortSignal.timeout(120000)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`imgstore PUT 失败: ${res.status} ${String(text).slice(0, 200)}`);
    }
    await res.body?.cancel();
    return { key, url: this.publicUrl(key) };
  }

  async get(key) {
    const res = await fetch(`${this.baseUrl}/files/${this._objectKey(key)}`, {
      signal: AbortSignal.timeout(60000)
    });
    if (res.status === 404) {
      await res.body?.cancel();
      throw Object.assign(new Error('源不存在'), { code: 'ENOENT' });
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`imgstore GET 失败: ${res.status}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType: res.headers.get('content-type') || 'application/octet-stream' };
  }

  async delete(key) {
    const res = await fetch(`${this.baseUrl}/delete/${this._objectKey(key)}`, {
      method: 'DELETE',
      headers: { 'X-Api-Key': this.apiKey },
      signal: AbortSignal.timeout(30000)
    });
    await res.body?.cancel();
    if (!res.ok && res.status !== 404) {
      throw new Error(`imgstore DELETE 失败: ${res.status}`);
    }
  }

  /** 存储用量：imgstore /stats 返回文件数、占用与数据盘容量 */
  async usage() {
    const res = await fetch(`${this.baseUrl}/stats`, {
      headers: { 'X-Api-Key': this.apiKey },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`imgstore STATS 失败: ${res.status}`);
    }
    const s = await res.json();
    return {
      driver: 'imgstore',
      usedBytes: Number(s.bytes || 0),
      totalBytes: Number(s.total || 0),
      freeBytes: Number(s.free || 0),
      objectCount: Number(s.files || 0)
    };
  }

  async statForThumbnail(key, { signal } = {}) {
    require('../thumb-config').validateKey(key);
    const own = AbortSignal.timeout(15000);
    const res = await fetch(`${this.baseUrl}/files/${this._objectKey(key)}`, {
      method: 'HEAD',
      signal: signal ? AbortSignal.any([signal, own]) : own
    });
    if (res.status === 404) {
      await res.body?.cancel();
      throw Object.assign(new Error('源不存在'), { code: 'ENOENT' });
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`imgstore HEAD 失败: ${res.status}`);
    }
    const size = Number(res.headers.get('content-length') || 0);
    const etag = res.headers.get('etag') || '';
    const lastModified = res.headers.get('last-modified') || '';
    return { size, etag, contentType: res.headers.get('content-type') || '', version: JSON.stringify([etag, lastModified, size]) };
  }

  async readForThumbnail(key, { signal, ifMatch, maxBytes } = {}) {
    require('../thumb-config').validateKey(key);
    const own = AbortSignal.timeout(30000);
    const res = await fetch(`${this.baseUrl}/files/${this._objectKey(key)}`, {
      headers: ifMatch ? { 'If-Match': ifMatch } : {},
      signal: signal ? AbortSignal.any([signal, own]) : own
    });
    if (res.status === 412) {
      await res.body?.cancel();
      throw Object.assign(new Error('源图已变化'), { code: 'SOURCE_CHANGED' });
    }
    if (res.status === 404) {
      await res.body?.cancel();
      throw Object.assign(new Error('源不存在'), { code: 'ENOENT' });
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`imgstore GET 失败: ${res.status}`);
    }
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) {
      await res.body?.cancel();
      throw Object.assign(new Error('源图超限'), { code: 'TOO_LARGE' });
    }
    // 分块限流，缺失或伪造 Content-Length 时也及时停止读取。
    const chunks = []; let size = 0;
    if (res.body) for await (const chunk of res.body) {
      size += chunk.length;
      if (size > maxBytes) throw Object.assign(new Error('源图超限'), { code: 'TOO_LARGE' });
      chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    return { buffer, contentType: res.headers.get('content-type') || 'application/octet-stream', version: res.headers.get('etag') || '' };
  }
}

module.exports = { ImgstoreStorage };
