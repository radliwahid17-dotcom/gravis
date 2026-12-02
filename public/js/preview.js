// Menyusun satu dokumen HTML dari file proyek (CSS dan JS lokal disisipkan inline).
const isLocal = (ref) => ref && !/^([a-z][a-z0-9+.-]*:|\/\/|#|data:)/i.test(ref);
const clean = (ref) => ref.replace(/^\.\//, '').replace(/^\//, '').split(/[?#]/)[0];
const safeScript = (js) => js.replace(/<\/script/gi, '<\\/script');
const safeStyle = (css) => css.replace(/<\/style/gi, '<\\/style');

export function buildPreviewHtml(files, { entry = 'index.html', bridge = '' } = {}) {
  let html = files[entry];
  if (html == null) {
    return `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:2rem;color:#667">Belum ada <code>${entry}</code>. Buat file itu untuk melihat pratinjau.</body>`;
  }
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) return tag;
    const href = (tag.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!isLocal(href) || files[clean(href)] == null) return tag;
    return `<style data-src="${clean(href)}">${safeStyle(files[clean(href)])}</style>`;
  });
  html = html.replace(/<script\b([^>]*)><\/script>/gi, (tag, attrs) => {
    const src = (attrs.match(/src\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!isLocal(src) || files[clean(src)] == null) return tag;
    const rest = attrs.replace(/\s*src\s*=\s*["'][^"']+["']/i, '');
    return `<script${rest} data-src="${clean(src)}">${safeScript(files[clean(src)])}</script>`;
  });
  if (bridge) {
    const tag = `<script>${safeScript(bridge)}</script>`;
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + tag) : tag + html;
  }
  return html;
}
