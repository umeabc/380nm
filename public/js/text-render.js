(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TextRender = factory();
})(typeof window === 'undefined' ? globalThis : window, function () {
  // 作品 PID 与作者 pixivId 独立；旧数据仅从 Pixiv 作品链接推导。
  function pixivPicIdFromUrl(value) {
    try {
      const raw = String(value || '').trim();
      const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw);
      if (!['http:', 'https:'].includes(url.protocol) || !/^(?:www\.)?pixiv\.net$/i.test(url.hostname)) return '';
      // Keep artwork path forms in sync with PIXIV_ARTWORK_RE in src/importers.js.
      return url.pathname.match(/\/(?:artworks|i)\/?(\d+)(?:\/|$)/i)?.[1] || '';
    } catch { return ''; }
  }
  function resolvePixivPicId(variables = {}) {
    if (variables.pixivPicId != null && variables.pixivPicId !== '') return String(variables.pixivPicId);
    if (variables.platform && variables.platform !== 'pixiv') return '';
    const url = variables.sourceUrl || variables.url || '';
    return pixivPicIdFromUrl(url);
  }
  function workPixivPicId(work = {}) {
    return work.platform === 'pixiv' ? String(work.workId || pixivPicIdFromUrl(work.sourceUrl || work.url) || '') : '';
  }
  function resolveOrigAuthor(variables = {}) {
    return variables.origAuthor || Object.entries(variables).find(([key, value]) => key.toLowerCase() === 'origauthor' && value)?.[1] || variables.credit || '';
  }
  function render(content, variables = {}) {
    return String(content).replace(/\{\{\s*([\w$\-\u4e00-\u9fa5]+)\s*\}\}/g, (_, key) => {
      const value = key.toLowerCase() === 'origauthor' ? resolveOrigAuthor(variables) : key === 'pixivPicId' ? resolvePixivPicId(variables) : variables[key];
      return value == null ? '' : String(value);
    });
  }
  const hasOrigAuthor = content => /\{\{\s*origauthor\s*\}\}/i.test(content || '');
  function body(template, variables = {}) {
    const vars = { ...variables };
    if (hasOrigAuthor(template.signatureFormat) || /\{\{\s*pixivPicId\s*\}\}/.test(template.signatureFormat || '')) vars.credit = render(template.signatureFormat, variables);
    return render(template.content || '', vars);
  }
  function hint(template) {
    return hasOrigAuthor(template?.content) || (hasOrigAuthor(template?.signatureFormat) && /\{\{\s*credit\s*\}\}/.test(template?.content || ''))
      ? '' : '此模板未使用 {{origAuthor}}，填写原作者不会显示在正文中。';
  }
  return { pixivPicIdFromUrl, resolvePixivPicId, workPixivPicId, resolveOrigAuthor, render, body, hasOrigAuthor, hint };
});
