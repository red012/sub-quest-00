#!/usr/bin/env node
// SUB_QUEST 00 static article page generator.
//
// Reads articles/*.md, renders each article as a standalone static HTML
// page at articles/<name>.html (same look as opening the article on the
// site), and regenerates sitemap.xml (top page + every article).
//
// No external dependencies: Node.js standard library only.
//
// Usage:
//   node scripts/build-static.mjs
//     Repo layout assumed: <root>/articles/*.md, output written to
//     <root>/articles/*.html and <root>/sitemap.xml.
//   node scripts/build-static.mjs --input <dir> --output <dir> --sitemap <file>
//     For local verification against a copied set of articles.
//
// Existing index.html / robots.txt / google*.html / assets/ are never
// touched. Only articles/*.html and sitemap.xml are written.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE_BASE = 'https://red012.github.io/sub-quest-00/';
const SITE_NAME = 'SUB_QUEST 00';
const AUTHOR = '管理人';

// ---------------------------------------------------------------- args
const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}
const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..');
const inputDir = argValue('--input') || join(repoRoot, 'articles');
const outputDir = argValue('--output') || inputDir;
const sitemapPath = argValue('--sitemap') || join(repoRoot, 'sitemap.xml');

// ---------------------------------------------------------------- utils
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Resolve an image/link path written in an article (relative to the site
// root, e.g. "assets/thumb-poe2.jpg") to a path usable from articles/*.html.
function resolveAsset(url) {
  if (!url) return url;
  if (/^(https?:)?\/\//i.test(url) || url.startsWith('data:') || url.startsWith('#')) return url;
  if (url.startsWith('/')) return '..' + url;
  const clean = url.replace(/^\.\//, '').replace(/^(\.\.\/)+/, '');
  return '../' + clean;
}
function absoluteUrl(url) {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  return SITE_BASE + url.replace(/^\.\//, '').replace(/^\//, '');
}

// ------------------------------------------------------------ frontmatter
function parseArticle(raw, fileName) {
  let meta = {};
  let body = raw;
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (m) {
    body = raw.slice(m[0].length);
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      let v = kv[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      meta[kv[1]] = v;
    }
  }
  const slug = fileName.replace(/\.md$/i, '');
  return {
    fileName,
    slug,
    title: meta.title || slug,
    date: meta.date || '',
    category: meta.category || '',
    thumbnail: meta.thumbnail || '',
    thumbnailSource: meta.thumbnail_source || '',
    thumbnailSourceUrl: meta.thumbnail_source_url || '',
    body,
    url: SITE_BASE + 'articles/' + encodeURIComponent(slug) + '.html',
    href: encodeURIComponent(slug) + '.html',
  };
}

// Remove the top "要点まとめ" block (heading form or blockquote form).
// The closing "## まとめ" is kept. Mirrors the site renderer's rule.
function stripTopKeyPoints(body) {
  const lines = body.split(/\r?\n/);
  const out = [];
  let removed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!removed && /^##\s*要点まとめ\s*$/.test(line)) {
      removed = true;
      i++;
      while (i < lines.length && !/^#{1,6}\s/.test(lines[i])) i++;
      i--; // step back to the next heading
      continue;
    }
    if (!removed && /^>\s*\*\*要点まとめ\*\*/.test(line)) {
      removed = true;
      while (i < lines.length && /^>/.test(lines[i])) i++;
      i--;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

// ------------------------------------------------------------- inline md
function renderInline(text) {
  // Protect inline HTML tags and code spans from markdown processing.
  const stash = [];
  const keep = (html) => {
    stash.push(html);
    return '\u0001' + (stash.length - 1) + '\u0002';
  };
  let s = text;
  s = s.replace(/`([^`]+)`/g, (_, code) => keep('<code>' + escapeHtml(code) + '</code>'));
  // images ![alt](src)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt, src) =>
    keep('<img src="' + escapeHtml(resolveAsset(src)) + '" alt="' + escapeHtml(alt) + '" loading="lazy">'));
  // links [text](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, url) =>
    keep('<a href="' + escapeHtml(url) + '"' +
      (/^https?:\/\//i.test(url) ? ' target="_blank" rel="noopener"' : '') +
      '>' + renderInline(label) + '</a>'));
  // inline HTML tags pass through (author colours, <br>, spans, ...)
  s = s.replace(/<\/?[A-Za-z][^>]*>/g, (tag) => keep(rewriteHtmlAttrs(tag)));
  s = escapeHtml(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
  // bare URLs
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, pre, url) =>
    pre + '<a href="' + url + '" target="_blank" rel="noopener">' + url + '</a>');
  s = s.replace(/\u0001(\d+)\u0002/g, (_, n) => stash[Number(n)]);
  return s;
}

// Rewrite relative src/href inside author HTML (admin comments etc.)
// so "assets/..." resolves from articles/*.html.
function rewriteHtmlAttrs(html) {
  return html.replace(/\b(src|href)\s*=\s*"([^"]*)"/gi, (m, attr, url) => {
    if (/^(https?:)?\/\//i.test(url) || url.startsWith('data:') || url.startsWith('#')) return m;
    return attr + '="' + resolveAsset(url) + '"';
  });
}

// Split a long multi-sentence paragraph at 。！？ like the site does:
// paragraphs of 30+ chars with 2+ sentences become one <p> per sentence.
// Does not split inside 「」 brackets.
function paragraphHtml(text) {
  const plain = text.replace(/<[^>]+>/g, '');
  const sentences = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    cur += ch;
    if (ch === '「' || ch === '『') depth++;
    if (ch === '」' || ch === '』') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === '。' || ch === '！' || ch === '？')) {
      sentences.push(cur);
      cur = '';
    }
  }
  if (cur.trim()) sentences.push(cur);
  if (plain.length < 30 || sentences.length < 2) {
    return '<p>' + renderInline(text) + '</p>';
  }
  return sentences
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => '<p>' + renderInline(s) + '</p>')
    .join('\n');
}

function plainText(md) {
  return md
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// -------------------------------------------------------------- block md
const HTML_BLOCK_TAGS = /^(div|table|details|figure|aside|section|iframe|ul|ol|blockquote|pre|p|h[1-6])\b/i;

function renderMarkdown(body) {
  const lines = body.split(/\r?\n/);
  const out = [];
  let i = 0;
  const isBlank = (l) => l.trim() === '';

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    // fenced code
    const fence = line.match(/^```(\S*)\s*$/);
    if (fence) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push('<pre><code>' + escapeHtml(buf.join('\n')) + '</code></pre>');
      continue;
    }

    // heading
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push('<h' + level + '>' + renderInline(heading[2].trim()) + '</h' + level + '>');
      i++;
      continue;
    }

    // horizontal rule
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // HTML block (admin comment, HTML table, details, embeds...):
    // passed through as-is, only relative paths are rewritten.
    const htmlStart = line.trim().match(/^<([A-Za-z][A-Za-z0-9]*)\b/);
    if (htmlStart && HTML_BLOCK_TAGS.test(htmlStart[1])) {
      const buf = [];
      while (i < lines.length && !isBlank(lines[i])) buf.push(lines[i++]);
      let html = rewriteHtmlAttrs(buf.join('\n'));
      if (/^<table\b/i.test(html.trim())) {
        html = '<div class="table-wrap">' + html + '</div>';
      }
      out.push(html);
      continue;
    }

    // GFM table
    if (/^\|/.test(line.trim()) && i + 1 < lines.length &&
        /^\|?[\s:|-]+\|?$/.test(lines[i + 1].trim()) && lines[i + 1].includes('-')) {
      const splitRow = (l) =>
        l.trim().replace(/^\||\|$/g, '')
          .replace(/\\\|/g, '\u0003')
          .split('|')
          .map((c) => c.trim().replace(/\u0003/g, '|'));
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i].trim())) rows.push(splitRow(lines[i++]));
      let html = '<div class="table-wrap"><table><thead><tr>' +
        head.map((c) => '<th>' + renderInline(c) + '</th>').join('') +
        '</tr></thead><tbody>';
      for (const row of rows) {
        html += '<tr>' + head.map((_, idx) =>
          '<td>' + renderInline(row[idx] || '') + '</td>').join('') + '</tr>';
      }
      html += '</tbody></table></div>';
      out.push(html);
      continue;
    }

    // blockquote
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push('<blockquote>' + renderMarkdown(buf.join('\n')) + '</blockquote>');
      continue;
    }

    // list (bullet / numbered / todo, one nesting level by indent)
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
      }
      const tag = ordered ? 'ol' : 'ul';
      const lis = items.map((item) => {
        const todo = item.match(/^\[([ xX])\]\s+(.*)$/);
        if (todo) {
          const done = todo[1].toLowerCase() === 'x';
          return '<li class="todo-item' + (done ? ' is-done' : '') +
            '"><span class="todo-box" aria-hidden="true">' + (done ? '✓' : '') +
            '</span><span class="todo-text">' + renderInline(todo[2]) + '</span></li>';
        }
        return '<li>' + renderInline(item) + '</li>';
      });
      out.push('<' + tag + '>' + lis.join('') + '</' + tag + '>');
      continue;
    }

    // single-line YouTube URL -> nocookie embed (same as the site)
    const yt = line.trim().match(
      /^https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{6,})\S*$/);
    if (yt) {
      out.push('<div class="embed-16x9"><iframe src="https://www.youtube-nocookie.com/embed/' +
        yt[1] + '" title="YouTube video" loading="lazy" allowfullscreen ' +
        'allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"></iframe></div>');
      i++;
      continue;
    }

    // paragraph: consecutive lines until a blank line or a block start
    const buf = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]) &&
           !/^(#{1,6})\s/.test(lines[i]) &&
           !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
           !/^>\s?/.test(lines[i]) &&
           !/^\|/.test(lines[i].trim()) &&
           !/^\s*(-{3,}|\*{3,})\s*$/.test(lines[i])) {
      buf.push(lines[i].trim());
      i++;
    }
    const text = buf.join('');
    // a paragraph that is only an image stays a plain figure-like block
    if (/^!\[[^\]]*\]\([^)]+\)$/.test(text)) {
      out.push('<p>' + renderInline(text) + '</p>');
    } else {
      out.push(paragraphHtml(text));
    }
  }
  return out.join('\n');
}

// Steam widget: only for the PoE2 news article, inserted after まとめ
// and before 情報源, same as the site code does.
function addSteamWidget(article, bodyHtml) {
  if (article.fileName !== 'poe2-article.md') return bodyHtml;
  const widget =
    '<h2>Steamでダウンロード（基本プレイ無料）</h2>\n' +
    '<div class="steam-widget"><iframe src="https://store.steampowered.com/widget/2694490/" ' +
    'title="Path of Exile 2 on Steam" loading="lazy" frameborder="0" width="646" height="190"></iframe></div>\n' +
    '<p><a href="https://store.steampowered.com/app/2694490/" target="_blank" rel="noopener">' +
    'Steamストアページで見る</a></p>';
  const marker = bodyHtml.indexOf('<h2>情報源</h2>');
  if (marker >= 0) return bodyHtml.slice(0, marker) + widget + '\n' + bodyHtml.slice(marker);
  return bodyHtml + '\n' + widget;
}

// ------------------------------------------------------------------ CSS
// Mirrors the live site's tokens: achromatic base, red one-point accent,
// Montserrat Black 900 logo, Noto Sans JP elsewhere, neutral-grey dark.
const CSS = `
:root{
  --bg:#f5f5f4; --surface:#ffffff; --surface-2:#eeeeec;
  --ink:#161616; --ink-2:#3d3d3d; --muted:#6b6b6b;
  --line:#dededb; --line-strong:#161616; --accent:#d92323;
  --panel:#161616; --panel-ink:#f5f5f4;
  --header-bg:#ffffff; --header-line:#dededb;
  --sidebar-bg:#FAFAFA; --sidebar-line:#EAEAEA;
  --shadow-sm:3px 3px 0 rgba(22,22,22,.13);
  --radius:12px;
  --sans:"Noto Sans JP",system-ui,-apple-system,"Hiragino Kaku Gothic ProN",sans-serif;
}
@media (prefers-color-scheme:dark){
  :root{
    --bg:#131313; --surface:#1d1d1d; --surface-2:#262626;
    --ink:#f2f2f0; --ink-2:#d8d8d5; --muted:#a3a3a0;
    --line:#333333; --line-strong:#4a4a4a; --accent:#e5484d;
    --panel:#0c0c0c; --header-bg:#0c0c0c; --header-ink:#f5f5f4; --header-2:#1a1a1a; --header-line:#333333;
    --sidebar-bg:#262626; --sidebar-line:#3A3A3A;
    --shadow-sm:3px 3px 0 rgba(0,0,0,.5);
  }
}
html[data-theme="light"]{
  --bg:#f5f5f4; --surface:#ffffff; --surface-2:#eeeeec;
  --ink:#161616; --ink-2:#3d3d3d; --muted:#6b6b6b;
  --line:#dededb; --line-strong:#161616; --accent:#d92323;
  --panel:#161616; --header-bg:#ffffff; --header-ink:#161616; --header-2:#eeeeec; --header-line:#dededb;
  --sidebar-bg:#FAFAFA; --sidebar-line:#EAEAEA;
  --shadow-sm:3px 3px 0 rgba(22,22,22,.13);
}
html[data-theme="dark"]{
  --bg:#131313; --surface:#1d1d1d; --surface-2:#262626;
  --ink:#f2f2f0; --ink-2:#d8d8d5; --muted:#a3a3a0;
  --line:#333333; --line-strong:#4a4a4a; --accent:#e5484d;
  --panel:#0c0c0c; --header-bg:#0c0c0c; --header-ink:#f5f5f4; --header-2:#1a1a1a; --header-line:#333333;
  --sidebar-bg:#262626; --sidebar-line:#3A3A3A;
  --shadow-sm:3px 3px 0 rgba(0,0,0,.5);
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--sans);
  line-height:1.75;font-size:16px;font-weight:400;-webkit-font-smoothing:antialiased;overflow-x:hidden}
a{color:inherit}
button{font:inherit;cursor:pointer}
.wrap{max-width:1080px;margin:0 auto;padding:0 20px}
header{position:sticky;top:0;z-index:30;background:var(--header-bg);border-bottom:1px solid var(--header-line)}
.header-in{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:64px}
.brand{display:flex;align-items:center;gap:12px;text-decoration:none}
.brand-mark{width:40px;height:40px;object-fit:contain}
.brand-mark-dark{display:none}
html[data-theme="dark"] .brand-mark-light{display:none}
html[data-theme="dark"] .brand-mark-dark{display:block}
@media (prefers-color-scheme:dark){
  html:not([data-theme]) .brand-mark-light{display:none}
  html:not([data-theme]) .brand-mark-dark{display:block}
}
.brand-text{display:flex;flex-direction:column;justify-content:center;align-items:flex-start;line-height:1.15}
.brand-name{font-family:"Montserrat","Noto Sans JP",sans-serif;font-weight:900;font-size:19px;letter-spacing:.04em;white-space:nowrap}
.accent-num{color:var(--accent)}
.brand-name .brand-suffix{font-family:var(--sans);font-size:13px;font-weight:700;letter-spacing:.1em;color:var(--muted);white-space:nowrap;margin-left:12px;padding-left:12px;border-left:1.5px solid var(--header-line)}
@media (max-width:640px){.header-in{flex-wrap:wrap;padding-top:8px;padding-bottom:10px;row-gap:2px;min-height:0}.brand{gap:9px;min-width:0;max-width:100%}.brand-mark{width:36px;height:36px}.brand-name{font-size:17px}.brand-name .brand-suffix{font-size:12px;margin-left:9px;padding-left:9px}nav.main{order:3;width:100%;margin-left:0;gap:4px}nav.main a{flex:1 1 0;min-width:0;display:inline-flex;align-items:center;justify-content:center;padding:10px 4px;font-size:13.5px;background:var(--header-2)}nav.main a.is-active{background:var(--header-ink);color:var(--header-bg)}.theme-toggle{margin-left:auto;flex:0 0 auto}}
@media (max-width:430px){.brand{gap:8px}.brand-mark{width:32px;height:32px}.brand-name{font-size:15.5px;letter-spacing:.02em}.brand-name .brand-suffix{font-size:11.5px;letter-spacing:.06em;margin-left:7px;padding-left:7px}}
nav.main{display:flex;align-items:center;gap:18px;flex-shrink:0}
nav.main a{text-decoration:none;font-weight:700;font-size:14.5px;white-space:nowrap;word-break:keep-all;flex-shrink:0}
.theme-toggle{margin:0;padding:0 2px;border:none;border-radius:999px;background:transparent;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
.theme-toggle-track{position:relative;display:block;width:52px;height:28px;flex-shrink:0;border-radius:999px;border:1.5px solid var(--muted);background:var(--header-2);transition:background .18s ease,border-color .18s ease}
.theme-toggle:hover .theme-toggle-track{border-color:var(--header-ink)}
.theme-toggle-knob{position:absolute;top:50%;left:2px;width:22px;height:22px;margin-top:-11px;border-radius:50%;border:1.5px solid var(--muted);background:var(--header-bg);color:var(--header-ink);display:grid;place-items:center;transition:transform .18s ease,background .18s ease,border-color .18s ease,color .18s ease}
.theme-toggle-knob svg{width:12px;height:12px;display:block}
.theme-toggle-knob .icon-moon{display:none}
html[data-theme="dark"] .theme-toggle-track{background:var(--header-ink);border-color:var(--header-ink)}
html[data-theme="dark"] .theme-toggle-knob{transform:translateX(23px);background:var(--header-bg);border-color:var(--header-bg);color:var(--header-ink)}
html[data-theme="dark"] .theme-toggle-knob .icon-sun{display:none}
html[data-theme="dark"] .theme-toggle-knob .icon-moon{display:block}
@media (prefers-color-scheme:dark){
  html:not([data-theme]) .theme-toggle-track{background:var(--header-ink);border-color:var(--header-ink)}
  html:not([data-theme]) .theme-toggle-knob{transform:translateX(23px);background:var(--header-bg);border-color:var(--header-bg);color:var(--header-ink)}
  html:not([data-theme]) .theme-toggle-knob .icon-sun{display:none}
  html:not([data-theme]) .theme-toggle-knob .icon-moon{display:block}
}
main{padding:28px 0 64px}
.blog-layout{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:32px;align-items:start}
@media (max-width:860px){.blog-layout{grid-template-columns:minmax(0,1fr)}}
.back-btn{display:inline-flex;align-items:center;gap:8px;background:var(--surface);
  border:1.5px solid var(--line);border-radius:8px;padding:8px 14px;font-size:13.5px;font-weight:700;color:var(--ink);text-decoration:none}
.back-btn:hover{border-color:var(--ink);box-shadow:var(--shadow-sm)}
.back-btn svg{width:16px;height:16px}
.post-cat{display:inline-block;font-size:12px;font-weight:700;color:var(--muted);
  border:1px solid var(--line);border-radius:999px;padding:2px 10px;background:var(--surface)}
.article-head{margin-top:20px}
.article-head h1{font-size:clamp(24px,3.4vw,32px);font-weight:900;line-height:1.4;margin:12px 0 6px}
.article-date{color:var(--muted);font-weight:300;font-size:13px;margin:0;font-variant-numeric:tabular-nums}
.article-thumb{margin:20px 0 0}
.article-thumb img{width:100%;height:auto;border-radius:var(--radius);display:block}
.article-thumb figcaption{color:var(--muted);font-size:12.5px;font-weight:300;margin-top:8px}
.article-thumb figcaption a{color:var(--muted)}
.article-body{margin-top:18px;font-size:16px;font-weight:400;color:var(--ink-2);
  line-height:1.95;letter-spacing:.02em;overflow-wrap:break-word}
.article-body h1{font-size:26px;font-weight:900;color:var(--ink);line-height:1.4;margin:1.6em 0 .6em}
.article-body h2{font-size:22px;font-weight:900;color:var(--ink);line-height:1.4;
  margin:1.6em 0 .6em;padding-bottom:7px;border-bottom:1.5px solid var(--line)}
.article-body h3{font-size:19px;font-weight:900;color:var(--ink);line-height:1.45;margin:1.6em 0 .55em}
.article-body h4{font-size:16.5px;font-weight:700;color:var(--ink);line-height:1.45;margin:1.5em 0 .5em}
.article-body p{margin:0 0 1.15em}
.article-body a{color:var(--accent);text-decoration:underline;text-underline-offset:3px}
.article-body ul,.article-body ol{margin:0 0 1em;padding-left:1.5em}
.article-body li{margin:.25em 0}
.article-body code{font-family:var(--sans);font-weight:500;font-size:.87em;background:var(--surface-2);padding:2px 6px;border-radius:4px}
.article-body pre{background:var(--panel);color:var(--panel-ink);padding:16px 18px;border-radius:8px;overflow-x:auto;margin:0 0 1em;line-height:1.6}
.article-body pre code{background:transparent;padding:0;color:inherit;font-size:13px}
.article-body blockquote{margin:0 0 1em;padding:2px 0 2px 16px;border-left:3px solid var(--line-strong);color:var(--muted)}
.article-body img{max-width:100%;height:auto;border-radius:8px}
.article-body hr{border:none;border-top:2px solid var(--line);margin:26px 0}
.article-body .table-wrap{margin:0 0 1.1em;overflow-x:auto;border:1.5px solid var(--line);border-radius:8px;background:var(--surface)}
.article-body table{width:100%;border-collapse:collapse;font-size:14.5px;line-height:1.65}
.article-body th,.article-body td{border:1px solid var(--line);padding:9px 12px;text-align:left;vertical-align:top;min-width:3.2em;overflow-wrap:break-word}
.article-body thead th{background:var(--surface-2);font-weight:700;color:var(--ink)}
.article-body .table-wrap:has(> table.sq-table-lineless){border:none;border-radius:0;background:transparent}
.article-body table.sq-table-lineless{border:none}
.article-body table.sq-table-lineless th,.article-body table.sq-table-lineless td{border:none;padding:12px 16px;background:transparent}
.article-body table.sq-table-lineless thead th{background:transparent}
.article-body details{border:1.5px solid var(--line);border-radius:8px;background:var(--surface);padding:2px 16px;margin:0 0 1em}
.article-body summary{cursor:pointer;font-weight:700;color:var(--ink);line-height:1.5;padding:11px 0}
.article-body li.todo-item{list-style:none}
.article-body .todo-box{display:inline-grid;place-items:center;width:18px;height:18px;
  border:1.5px solid var(--muted);border-radius:4px;margin-right:9px;font-size:12px;vertical-align:-3px}
.article-body li.todo-item.is-done .todo-box{background:var(--ink);border-color:var(--ink);color:var(--bg)}
.article-body li.todo-item.is-done .todo-text{color:var(--muted);text-decoration:line-through}
.article-body mark{background:#ffe58a;color:#161616;padding:0 3px;border-radius:3px}
html[data-theme="dark"] .article-body mark{background:#7a6414;color:#fff8d6}
.embed-16x9{position:relative;aspect-ratio:16/9;margin:0 0 1em}
.embed-16x9 iframe{position:absolute;inset:0;width:100%;height:100%;border:0;border-radius:8px}
.steam-widget{margin:0 0 1em;overflow-x:auto}
.steam-widget iframe{border:0;max-width:100%}
.sq-img-dark{display:none}
html[data-theme="dark"] .sq-img-light{display:none}
html[data-theme="dark"] .sq-img-dark{display:block}
@media (prefers-color-scheme:dark){
  html:not([data-theme]) .sq-img-light{display:none}
  html:not([data-theme]) .sq-img-dark{display:block}
}
/* Admin comment (管理者のコメント) in the older bare markup the
   Writer emitted before inline styles: container > img + img +
   div(label, text), with no classes or styles of its own. Without
   these rules the avatar img renders at natural size and crushes
   the text into a ~2-character column. Newer blocks carry full
   inline styles and are left untouched via :not([style]). The
   look matches the top page's .admin-comment bubble. */
.article-body .sq-admin-comment>img{
  width:54px;height:68px;flex:0 0 auto;object-fit:contain;
  background:var(--bg);border:2px solid var(--line-strong);border-radius:12px;
  box-shadow:var(--shadow-sm);padding:4px;transform:rotate(-3deg);
}
.article-body .sq-admin-comment>div:not([style]){
  position:relative;flex:1;min-width:0;
  background:var(--surface);border:2px solid var(--line-strong);border-radius:14px;
  box-shadow:var(--shadow-sm);padding:12px 16px 11px;
}
.article-body .sq-admin-comment>div:not([style])::before{
  content:"";position:absolute;left:-9px;top:22px;width:14px;height:14px;
  background:var(--surface);border-left:2px solid var(--line-strong);
  border-bottom:2px solid var(--line-strong);transform:rotate(45deg);
}
.article-body .sq-admin-comment>div:not([style])>div:first-child{
  display:flex;align-items:center;gap:7px;margin:0 0 4px;
  font-size:12px;font-weight:700;letter-spacing:.09em;color:var(--ink);line-height:1.5;
}
.article-body .sq-admin-comment>div:not([style])>div:first-child::before{
  content:"";width:.55em;height:.55em;background:var(--accent);flex-shrink:0;
}
.article-body .sq-admin-comment>div:not([style])>div:last-child{
  font-size:14.5px;line-height:1.9;color:var(--ink-2);overflow-wrap:break-word;
}
@media (max-width:760px){
  .article-body .sq-admin-comment>img{width:46px;height:58px}
}
.article-actions{border-top:1px solid var(--line);margin-top:32px;padding-top:24px}
.article-actions-row{display:flex;flex-wrap:wrap;gap:12px}
.btn-share{display:inline-flex;align-items:center;justify-content:center;min-height:40px;
  padding:0 16px;border-radius:8px;background:var(--accent);color:#ffffff;
  border:1px solid var(--accent);font-size:14px;font-weight:700;line-height:1.5;text-decoration:none}
.btn-sub-action{display:inline-flex;align-items:center;justify-content:center;min-height:40px;
  padding:0 16px;border-radius:8px;background:var(--surface-2);color:var(--ink);
  border:1px solid var(--line);font-size:14px;font-weight:700;line-height:1.5}
.btn-sub-action[aria-pressed="true"]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.article-actions-note{color:var(--muted);font-size:13px;margin:12px 0 0}
.ad-slot{display:flex;flex-direction:column;align-items:center;gap:2px;margin-top:32px;
  border:1.5px dashed var(--line);border-radius:var(--radius);padding:22px 16px;color:var(--muted)}
.ad-tag{font-size:10px;font-weight:700;letter-spacing:.2em}
.ad-name{font-size:14px;font-weight:700}
.ad-note{font-size:12px;font-weight:300}
.blog-sidebar{background:var(--sidebar-bg);border:1px solid var(--sidebar-line);
  border-radius:var(--radius);padding:16px;display:flex;flex-direction:column;gap:28px}
.blog-sidebar h3{font-size:16px;font-weight:700;line-height:1.5;margin:0 0 10px}
.blog-search label{display:block;font-size:16px;font-weight:700;margin:0 0 10px}
.search-field{display:flex;align-items:center;gap:8px;background:var(--surface);
  border:1px solid var(--line);border-radius:8px;padding:0 12px}
.search-field input{flex:1;min-width:0;border:none;background:none;color:var(--ink);
  font:inherit;font-size:14.5px;padding:10px 0;outline:none}
.latest-list{list-style:none;margin:0;padding:0}
.latest-list li{border-bottom:1px solid var(--line)}
.latest-list a{display:block;padding:10px 6px;text-decoration:none;font-size:14.5px;line-height:1.55;color:var(--ink-2)}
.latest-list a:hover{background:var(--surface-2);color:var(--ink)}
.latest-date{display:block;color:var(--muted);font-weight:300;font-size:12.5px;margin-top:2px}
.side-profile{display:flex;gap:12px;align-items:flex-start}
.side-profile .avatar{width:54px;height:54px;object-fit:contain}
.side-profile-name{font-weight:700;margin:0}
.side-profile-text{color:var(--muted);font-size:13.5px;margin:4px 0 0;line-height:1.6}
.side-ref h3{border-left:3px solid #2f6f9f;padding-left:10px}
html[data-theme="dark"] .side-ref h3{border-left-color:#6ea8cf}
@media (prefers-color-scheme:dark){html:not([data-theme]) .side-ref h3{border-left-color:#6ea8cf}}
.side-list{list-style:none;margin:0;padding:0}
.side-list li{border-bottom:1px solid var(--line)}
.side-list a{display:flex;align-items:center;gap:8px;min-height:46px;padding:11px 6px;
  color:var(--ink-2);font-size:14.5px;line-height:1.55;text-decoration:none}
.side-list a:hover{background:var(--surface-2);color:var(--ink)}
.side-count{font-size:13.5px;color:var(--muted);font-variant-numeric:tabular-nums}
.blog-sidebar .ad-slot{margin-top:0}
footer{border-top:1px solid var(--line);padding:32px 0 40px;margin-top:64px}
.footer-in{display:flex;flex-wrap:wrap;gap:20px;justify-content:space-between;align-items:flex-start}
.footer-brand{display:flex;align-items:center;gap:10px}
.footer-mark{width:32px;height:32px;object-fit:contain}
.footer-name{font-family:"Montserrat",var(--sans);font-weight:900}
.footer-brand p{color:var(--muted);font-size:13px;font-weight:300;margin:0}
footer nav{display:flex;gap:18px}
footer nav a{text-decoration:none;font-weight:700;font-size:14px}
.footer-legal{margin-top:20px;color:var(--muted);font-size:13px}
.footer-legal a{color:var(--muted)}
`;

// --------------------------------------------------------------- sidebar
function sidebarHtml(articles) {
  const latest = articles.slice(0, 3).map((a) =>
    '<li><a href="' + a.href + '"><span>' + escapeHtml(a.title) + '</span>' +
    '<span class="latest-date">' + escapeHtml(a.date) + '</span></a></li>').join('');

  const catCounts = new Map();
  const monthCounts = new Map();
  for (const a of articles) {
    if (a.category) catCounts.set(a.category, (catCounts.get(a.category) || 0) + 1);
    const month = (a.date || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(month)) monthCounts.set(month, (monthCounts.get(month) || 0) + 1);
  }
  const categories = [...catCounts.entries()].map(([name, count]) =>
    '<li><a href="../#blog"><span>' + escapeHtml(name) + '</span>' +
    '<span class="side-count">(' + count + ')</span></a></li>').join('');
  const archive = [...monthCounts.entries()].sort().reverse().map(([month, count]) => {
    const [y, m] = month.split('-');
    return '<li><a href="../#blog"><span>› ' + y + '年' + Number(m) + '月</span>' +
      '<span class="side-count">(' + count + ')</span></a></li>';
  }).join('');

  return `<aside class="blog-sidebar" aria-label="ブログのサイドバー">
  <div class="blog-search">
    <label for="blogSearchInput">記事を検索</label>
    <form class="search-field" action="../" method="get" role="search">
      <input id="blogSearchInput" name="q" type="search" placeholder="記事を検索" autocomplete="off">
    </form>
  </div>
  <div class="blog-latest">
    <h3>最新記事</h3>
    <ul class="latest-list">${latest}</ul>
  </div>
  <div class="side-block" id="profile">
    <h3>プロフィール</h3>
    <div class="side-profile">
      <img class="avatar sq-img-light" src="../assets/figure_service_BLACK.png" alt="管理人のアイコン">
      <img class="avatar sq-img-dark" src="../assets/figure_service.png" alt="" aria-hidden="true">
      <div>
        <p class="side-profile-name">管理人</p>
        <p class="side-profile-text">いろんなゲームをプレイ中。割と飽き性。</p>
      </div>
    </div>
  </div>
  <div class="side-block side-ref">
    <h3>カテゴリー</h3>
    <ul class="side-list">${categories}</ul>
  </div>
  <div class="side-block side-ref">
    <h3>アーカイブ</h3>
    <ul class="side-list">${archive}</ul>
  </div>
  <aside class="ad-slot" aria-label="広告スペース">
    <span class="ad-tag">AD</span>
    <span class="ad-name">広告スペース</span>
    <span class="ad-note">ここに広告が入ります</span>
  </aside>
</aside>`;
}

// ------------------------------------------------------------------ page
function articlePage(article, articles) {
  const bodyMd = stripTopKeyPoints(article.body);
  let bodyHtml = renderMarkdown(bodyMd);
  bodyHtml = addSteamWidget(article, bodyHtml);

  const description = plainText(bodyMd).slice(0, 140);
  const thumbAbs = article.thumbnail ? absoluteUrl(article.thumbnail) : '';
  const shareUrl = 'https://twitter.com/intent/tweet?text=' +
    encodeURIComponent(article.title + ' | ' + SITE_NAME) +
    '&url=' + encodeURIComponent(article.url);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: article.title,
    description,
    datePublished: article.date || undefined,
    inLanguage: 'ja',
    mainEntityOfPage: article.url,
    url: article.url,
    author: { '@type': 'Person', name: AUTHOR },
    publisher: { '@type': 'Organization', name: SITE_NAME, url: SITE_BASE },
  };
  if (thumbAbs) jsonLd.image = thumbAbs;

  const thumbFigure = article.thumbnail
    ? `<figure class="article-thumb">
        <img src="${escapeHtml(resolveAsset(article.thumbnail))}" alt="">
        ${article.thumbnailSource
          ? '<figcaption>出典：' + (article.thumbnailSourceUrl
              ? '<a href="' + escapeHtml(article.thumbnailSourceUrl) +
                '" target="_blank" rel="noopener">' + escapeHtml(article.thumbnailSource) + '</a>'
              : escapeHtml(article.thumbnailSource)) + '</figcaption>'
          : ''}
      </figure>`
    : '';

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(article.title)} | ${SITE_NAME}（サブクエ00）</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="author" content="${AUTHOR}">
<link rel="canonical" href="${article.url}">
<link rel="alternate" hreflang="ja" href="${article.url}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${escapeHtml(article.title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${article.url}">
${thumbAbs ? '<meta property="og:image" content="' + escapeHtml(thumbAbs) + '">' : ''}
<meta name="twitter:card" content="${thumbAbs ? 'summary_large_image' : 'summary'}">
<meta name="twitter:title" content="${escapeHtml(article.title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
${thumbAbs ? '<meta name="twitter:image" content="' + escapeHtml(thumbAbs) + '">' : ''}
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
<script>
  var savedTheme = null;
  try { savedTheme = localStorage.getItem('monolab-theme'); } catch (e) {}
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
</script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@900&family=Noto+Sans+JP:wght@300;400;500;700;900&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>
<header>
  <div class="wrap header-in">
    <a class="brand" href="../">
      <img class="brand-mark brand-mark-light" src="../assets/SQ_LOGO_BLACK.png" alt="">
      <img class="brand-mark brand-mark-dark" src="../assets/SQ_LOGO_WHITE.png" alt="">
      <span class="brand-text">
        <span class="brand-name">SUB_QUEST <span class="accent-num">00</span><span class="brand-suffix">ゲームブログ</span></span>
      </span>
    </a>
    <nav class="main" aria-label="メインナビゲーション">
      <a href="../#blog">ブログ</a>
      <a href="../#profile">プロフィール</a>
      <button class="theme-toggle" id="themeBtn" type="button" role="switch" aria-checked="false" aria-label="ダークモード">
        <span class="theme-toggle-track" aria-hidden="true">
          <span class="theme-toggle-knob">
            <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
            <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
          </span>
        </span>
      </button>
    </nav>
  </div>
</header>
<main>
  <div class="wrap">
    <div class="blog-layout">
      <div class="blog-main">
        <a class="back-btn" href="../#blog">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
          記事一覧に戻る
        </a>
        <article>
          <div class="article-head">
            ${article.category ? '<span class="post-cat">' + escapeHtml(article.category) + '</span>' : ''}
            <h1>${escapeHtml(article.title)}</h1>
            <p class="article-date">${escapeHtml(article.date)}</p>
          </div>
          ${thumbFigure}
          <div class="article-body">
${bodyHtml}
          </div>
        </article>
        <div class="article-actions">
          <div class="article-actions-row">
            <a class="btn-share" href="${shareUrl}" target="_blank" rel="noopener">Xでシェア</a>
            <button class="btn-sub-action" id="bookmarkBtn" type="button" aria-pressed="false">ブックマークする</button>
            <button class="btn-sub-action" id="readerBtn" type="button" aria-pressed="false">読者になる</button>
          </div>
          <p class="article-actions-note">ブックマークと読者になる設定は、このブラウザに保存します。</p>
        </div>
        <aside class="ad-slot" aria-label="広告スペース">
          <span class="ad-tag">AD</span>
          <span class="ad-name">広告スペース</span>
          <span class="ad-note">ここに広告が入ります</span>
        </aside>
      </div>
      ${sidebarHtml(articles)}
    </div>
  </div>
</main>
<footer>
  <div class="wrap footer-in">
    <div class="footer-brand">
      <img class="footer-mark sq-img-light" src="../assets/SQ_LOGO_BLACK.png" alt="">
      <img class="footer-mark sq-img-dark" src="../assets/SQ_LOGO_WHITE.png" alt="">
      <span class="footer-name">SUB_QUEST 00</span>
      <p>© <span id="year">2026</span> SUB_QUEST 00</p>
    </div>
    <nav aria-label="フッターナビゲーション">
      <a href="../#blog">ブログ</a>
      <a href="../#profile">プロフィール</a>
      <a href="../">トップへ戻る ↑</a>
    </nav>
  </div>
  <div class="wrap footer-legal">
    <a href="../">プライバシーポリシー</a>
    <span aria-hidden="true">·</span>
    <a href="../">利用規約</a>
  </div>
</footer>
<script>
(function () {
  var yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  var themeBtn = document.getElementById('themeBtn');
  function syncThemeToggle() {
    var t = document.documentElement.getAttribute('data-theme');
    var dark = t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches);
    themeBtn.setAttribute('aria-checked', dark ? 'true' : 'false');
  }
  syncThemeToggle();
  themeBtn.addEventListener('click', function () {
    var current = document.documentElement.getAttribute('data-theme');
    if (!current) {
      current = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    var next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('monolab-theme', next); } catch (e) {}
    syncThemeToggle();
  });

  function toggleStored(key, btn, onLabel, offLabel) {
    var on = false;
    try { on = localStorage.getItem(key) === '1'; } catch (e) {}
    function paint() {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.textContent = on ? onLabel : offLabel;
    }
    paint();
    btn.addEventListener('click', function () {
      on = !on;
      try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) {}
      paint();
    });
  }
  toggleStored('subquest00-bookmarks:${article.slug}',
    document.getElementById('bookmarkBtn'), 'ブックマーク済み', 'ブックマークする');
  toggleStored('subquest00-reader',
    document.getElementById('readerBtn'), '読者です', '読者になる');
})();
</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------- sitemap
function sitemapXml(articles) {
  const today = articles.length ? articles[0].date : '';
  const urls = [
    '  <url>\n    <loc>' + SITE_BASE + '</loc>' +
      (today ? '\n    <lastmod>' + today + '</lastmod>' : '') +
      '\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>',
  ];
  for (const a of articles) {
    urls.push(
      '  <url>\n    <loc>' + a.url + '</loc>' +
      (a.date ? '\n    <lastmod>' + a.date + '</lastmod>' : '') +
      '\n    <changefreq>monthly</changefreq>\n    <priority>0.8</priority>\n  </url>');
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.join('\n') + '\n</urlset>\n';
}

// ------------------------------------------------------------------- main
const files = readdirSync(inputDir).filter((f) => f.toLowerCase().endsWith('.md'));
const articles = files
  .map((f) => parseArticle(readFileSync(join(inputDir, f), 'utf8'), f))
  .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

mkdirSync(outputDir, { recursive: true });
for (const article of articles) {
  const outPath = join(outputDir, article.slug + '.html');
  writeFileSync(outPath, articlePage(article, articles), 'utf8');
  console.log('generated ' + basename(outPath));
}
mkdirSync(dirname(sitemapPath), { recursive: true });
writeFileSync(sitemapPath, sitemapXml(articles), 'utf8');
console.log('generated ' + basename(sitemapPath) + ' (' + (articles.length + 1) + ' URLs)');
