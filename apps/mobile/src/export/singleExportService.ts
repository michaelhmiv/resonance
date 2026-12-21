/**
 * Single-entry, single-day, or Binder-page export helpers (#48):
 *   - Markdown (.md)
 *   - Calm cream-paper PDF (.pdf via `expo-print`)
 *   - Quote Image Card (.png from SVG `toDataURL`)
 */

import * as FileSystem from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'resonance-entry';
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBodyToHtml(bodyText: string): string {
  return bodyText
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '<div class="gap"></div>';
      const cb = /^([ \t]*(?:[-*•]\s+)?)\[([ xX])\]\s+(.*)$/.exec(line);
      if (cb) {
        const checked = cb[2].toLowerCase() === 'x';
        const box = checked ? '☑' : '☐';
        return `<p class="line${checked ? ' checked' : ''}"><span class="box">${box}</span> ${escapeHtml(cb[3])}</p>`;
      }
      if (line.startsWith('> ')) {
        return `<blockquote>${escapeHtml(line.slice(2))}</blockquote>`;
      }
      return `<p class="line">${escapeHtml(line)}</p>`;
    })
    .join('\n');
}

export async function exportEntryAsMarkdown(params: {
  title: string;
  dateLabel?: string;
  bodyText: string;
  filenameSlug?: string;
}): Promise<void> {
  const cacheDir = FileSystem.cacheDirectory ?? '';
  const slug = sanitizeSlug(params.filenameSlug ?? params.title);
  const path = `${cacheDir}${slug}.md`;
  const lines = [`# ${params.title}`];
  if (params.dateLabel) {
    lines.push('', `*${params.dateLabel}*`);
  }
  lines.push('', params.bodyText.trim(), '');
  await FileSystem.writeAsStringAsync(path, lines.join('\n'), {
    encoding: FileSystem.EncodingType.UTF8,
  });
  await Sharing.shareAsync(path, {
    mimeType: 'text/markdown',
    dialogTitle: params.title,
  });
}

export async function exportEntryAsPdf(params: {
  title: string;
  subtitle?: string;
  bodyText: string;
}): Promise<void> {
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    @page { margin: 48px 54px; }
    body {
      background: #FAF7F0;
      color: #2C2722;
      font-family: Georgia, "Times New Roman", serif;
      line-height: 1.65;
      margin: 0;
      padding: 24px 0;
    }
    h1 {
      font-size: 26px;
      font-weight: 600;
      margin: 0 0 6px 0;
      letter-spacing: 0.2px;
    }
    .subtitle {
      font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
      font-size: 12px;
      color: #7D7366;
      letter-spacing: 0.4px;
      margin-bottom: 24px;
      padding-bottom: 14px;
      border-bottom: 1px solid #E5DDD0;
    }
    .line {
      font-size: 15.5px;
      margin: 0 0 8px 0;
    }
    .checked {
      color: #8A8073;
      text-decoration: line-through;
    }
    .box {
      color: #8B7355;
      margin-right: 4px;
    }
    blockquote {
      margin: 10px 0;
      padding: 2px 0 2px 14px;
      border-left: 2.5px solid #B6A38A;
      font-style: italic;
      color: #544B40;
    }
    .gap { height: 10px; }
    .footer {
      margin-top: 36px;
      font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
      font-size: 10.5px;
      color: #9A8F80;
      letter-spacing: 0.8px;
      text-transform: uppercase;
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(params.title)}</h1>
  ${params.subtitle ? `<div class="subtitle">${escapeHtml(params.subtitle)}</div>` : ''}
  ${formatBodyToHtml(params.bodyText)}
  <div class="footer">Resonance</div>
</body>
</html>`;

  const { uri } = await Print.printToFileAsync({ html });
  await Sharing.shareAsync(uri, {
    mimeType: 'application/pdf',
    dialogTitle: params.title,
  });
}

export async function shareQuoteCardPng(
  base64Png: string,
  filenameSlug: string
): Promise<void> {
  const cacheDir = FileSystem.cacheDirectory ?? '';
  const slug = sanitizeSlug(filenameSlug);
  const path = `${cacheDir}${slug}-card.png`;
  const clean = base64Png.replace(/^data:image\/png;base64,/, '');
  await FileSystem.writeAsStringAsync(path, clean, {
    encoding: FileSystem.EncodingType.Base64,
  });
  await Sharing.shareAsync(path, {
    mimeType: 'image/png',
    dialogTitle: 'Share Quote Card',
  });
}
