// Render markdown sederhana dengan escape HTML lebih dulu (aman untuk teks dari model).
export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const inline = (t) =>
  esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

export function md(src) {
  const parts = String(src).split(/```[^\n]*\n?/);
  let html = '';
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      html += `<pre><code>${esc(part.replace(/\n$/, ''))}</code></pre>`;
      return;
    }
    let list = null;
    const closeList = () => {
      if (list) html += `</${list}>`;
      list = null;
    };
    for (const line of part.split('\n')) {
      let m;
      if ((m = line.match(/^(#{1,4})\s+(.*)/))) {
        closeList();
        html += `<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`;
      } else if ((m = line.match(/^\s*[-*]\s+(.*)/))) {
        if (list !== 'ul') {
          closeList();
          html += '<ul>';
          list = 'ul';
        }
        html += `<li>${inline(m[1])}</li>`;
      } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) {
        if (list !== 'ol') {
          closeList();
          html += '<ol>';
          list = 'ol';
        }
        html += `<li>${inline(m[1])}</li>`;
      } else if (line.trim()) {
        closeList();
        html += `<p>${inline(line)}</p>`;
      } else {
        closeList();
      }
    }
    closeList();
  });
  return html;
}
