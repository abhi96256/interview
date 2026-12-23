/* Tiny, safe markdown -> HTML (no dependencies). */
(function () {
  'use strict';

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  }

  function inline(s) {
    let out = escapeHtml(s);
    out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    return out;
  }

  function mdToHtml(src) {
    const lines = String(src || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let list = null;
    let i = 0;

    const closeList = () => {
      if (list) {
        out.push('</' + list + '>');
        list = null;
      }
    };

    while (i < lines.length) {
      const line = lines[i];

      if (/^```/.test(line)) {
        closeList();
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        i++;
        out.push('<pre><code>' + escapeHtml(buf.join('\n')) + '</code></pre>');
        continue;
      }

      if (!line.trim()) {
        closeList();
        i++;
        continue;
      }

      const heading = line.match(/^#{1,4}\s+(.*)$/);
      if (heading) {
        closeList();
        out.push('<h4>' + inline(heading[1]) + '</h4>');
        i++;
        continue;
      }

      const bullet = line.match(/^\s*[-*\u2022]\s+(.*)$/);
      if (bullet) {
        if (list !== 'ul') {
          closeList();
          out.push('<ul>');
          list = 'ul';
        }
        out.push('<li>' + inline(bullet[1]) + '</li>');
        i++;
        continue;
      }

      const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (numbered) {
        if (list !== 'ol') {
          closeList();
          out.push('<ol>');
          list = 'ol';
        }
        out.push('<li>' + inline(numbered[1]) + '</li>');
        i++;
        continue;
      }

      closeList();
      out.push('<p>' + inline(line) + '</p>');
      i++;
    }

    closeList();
    return out.join('');
  }

  window.mdToHtml = mdToHtml;
  window.escapeHtml = escapeHtml;
})();
