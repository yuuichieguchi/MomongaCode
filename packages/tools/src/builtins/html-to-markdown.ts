const BLOCKED_TAG = /<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi;
const COMMENT = /<!--[\s\S]*?-->/g;
const PRE_BLOCK = /<pre\b[^>]*>([\s\S]*?)<\/pre>/gi;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '--',
  hellip: '...',
  copy: '(c)',
  reg: '(R)',
  trade: '(TM)',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
};

const safeCodePoint = (code: number): string | undefined => {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return undefined;
  if (code >= 0xd800 && code <= 0xdfff) return undefined;
  return String.fromCodePoint(code);
};

export const decodeHtmlEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z0-9]+);/gi, (match, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) return safeCodePoint(Number.parseInt(lower.slice(2), 16)) ?? match;
    if (lower.startsWith('#')) return safeCodePoint(Number.parseInt(lower.slice(1), 10)) ?? match;
    return NAMED_ENTITIES[lower] ?? match;
  });

const stripInnerTags = (html: string): string => decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

const resolveLinkUrl = (rawHref: string, baseUrl: string | undefined): string | undefined => {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (decoded === '' || decoded.startsWith('#')) return undefined;
  const lower = decoded.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:')) return undefined;
  if (baseUrl === undefined) return decoded;
  try {
    const resolved = new URL(decoded, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    return resolved.href;
  } catch {
    return decoded;
  }
};

const extractAttribute = (attrs: string, name: string): string | undefined => {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`]+))', 'i');
  const match = pattern.exec(attrs);
  if (match === null) return undefined;
  return match[1] ?? match[2] ?? match[3];
};

const formatInlineCode = (raw: string): string => {
  const clean = decodeHtmlEntities(raw.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
  if (clean === '') return '';
  return clean.includes('`') ? `\`\` ${clean} \`\`` : `\`${clean}\``;
};

const formatPreCode = (inner: string): string => {
  const langMatch = /^<code\b([^>]*)>([\s\S]*?)<\/code>$/i.exec(inner.trim());
  const rawBody = langMatch === null ? inner : langMatch[2]!;
  const classAttr = langMatch === null ? undefined : extractAttribute(langMatch[1]!, 'class');
  const langToken = classAttr === undefined ? undefined : /\blanguage-([a-z0-9_+-]+)\b/i.exec(classAttr)?.[1];
  const code = decodeHtmlEntities(rawBody.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+|\n+$/g, '');
  const fence = code.includes('```') ? '~~~~' : '```';
  return `${fence}${langToken ?? ''}\n${code}\n${fence}`;
};

const convertList = (listHtml: string, ordered: boolean): string => {
  let index = 1;
  const items: string[] = [];
  const itemPattern = /<li\b[^>]*>([\s\S]*?)(?:<\/li>|(?=<li\b)|$)/gi;
  for (const match of listHtml.matchAll(itemPattern)) {
    const body = match[1]!.replace(/\s+/g, ' ').trim();
    if (body === '') continue;
    const prefix = ordered ? `${index}. ` : '- ';
    items.push(`${prefix}${body}`);
    index += 1;
  }
  return items.length === 0 ? '' : `\n\n${items.join('\n')}\n\n`;
};

const convertTable = (tableHtml: string): string => {
  const rows: { cells: string[]; hasHeader: boolean }[] = [];
  for (const rowMatch of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowBody = rowMatch[1]!;
    const cells: string[] = [];
    let hasHeader = false;
    for (const cellMatch of rowBody.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
      if (cellMatch[1]!.toLowerCase() === 'th') hasHeader = true;
      cells.push(cellMatch[2]!.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'));
    }
    if (cells.length > 0) rows.push({ cells, hasHeader });
  }
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((row) => row.cells.length));
  const paddedLine = (cells: readonly string[]): string =>
    `| ${Array.from({ length: width }, (_, idx) => cells[idx] ?? '').join(' | ')} |`;
  const lines = [paddedLine(rows[0]!.cells)];
  if (rows[0]!.hasHeader || /<thead\b/i.test(tableHtml)) {
    lines.push(`| ${Array.from({ length: width }, () => '---').join(' | ')} |`);
  }
  for (let i = 1; i < rows.length; i += 1) lines.push(paddedLine(rows[i]!.cells));
  return `\n\n${lines.join('\n')}\n\n`;
};

const sanitizeVisibleHtml = (html: string): string =>
  html.replace(COMMENT, '').replace(BLOCKED_TAG, '');

const BLOCK_OPEN_CLOSE = /<\/?(?:p|div|section|article|main|header|footer|aside|nav|figure|figcaption|dl|dt|dd|address)\b[^>]*>/gi;

export const htmlToMarkdown = (html: string, baseUrl?: string): string => {
  const preTokens: string[] = [];
  let text = sanitizeVisibleHtml(html).replace(PRE_BLOCK, (_match, inner: string) => {
    const token = `\u0000PRE_BLOCK_${preTokens.length}\u0000`;
    preTokens.push(formatPreCode(inner));
    return `\n\n${token}\n\n`;
  });

  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_match, inner: string) => formatInlineCode(inner));
  text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attrs: string, inner: string) => {
    const hrefAttr = extractAttribute(attrs, 'href');
    const resolved = hrefAttr === undefined ? undefined : resolveLinkUrl(hrefAttr, baseUrl);
    const label = inner.replace(/\s+/g, ' ').trim();
    if (resolved === undefined) return label;
    return label === '' ? resolved : `[${label}](${resolved})`;
  });
  text = text.replace(/<img\b([^>]*)>/gi, (_match, attrs: string) => {
    const alt = decodeHtmlEntities(extractAttribute(attrs, 'alt') ?? '').trim();
    const srcAttr = extractAttribute(attrs, 'src');
    const resolved = srcAttr === undefined ? undefined : resolveLinkUrl(srcAttr, baseUrl);
    if (resolved !== undefined) return `![${alt}](${resolved})`;
    return alt === '' ? '' : alt;
  });

  text = text.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level: string, inner: string) => {
    const heading = stripInnerTags(inner);
    return heading === '' ? '\n\n' : `\n\n${'#'.repeat(Number(level))} ${heading}\n\n`;
  });
  text = text.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag: string, inner: string) => {
    const body = inner.trim();
    return body === '' ? '' : `**${body}**`;
  });
  text = text.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag: string, inner: string) => {
    const body = inner.trim();
    return body === '' ? '' : `*${body}*`;
  });
  text = text.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_match, inner: string) => {
    const cleaned = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    return cleaned === '' ? '' : `\n\n> ${cleaned}\n\n`;
  });
  text = text.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_match, inner: string) => convertTable(inner));
  text = text.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_match, inner: string) => convertList(inner, true));
  text = text.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_match, inner: string) => convertList(inner, false));
  text = text.replace(/<li\b[^>]*>([\s\S]*?)(?:<\/li>|(?=<li\b)|$)/gi, (_match, inner: string) => {
    const body = inner.replace(/\s+/g, ' ').trim();
    return body === '' ? '' : `\n- ${body}\n`;
  });
  text = text.replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n');
  text = text.replace(/<br\b[^>]*\/?>/gi, '\n');
  text = text.replace(BLOCK_OPEN_CLOSE, '\n\n');
  text = text.replace(/<[^>]+>/g, '');
  text = decodeHtmlEntities(text);

  text = text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  for (let i = 0; i < preTokens.length; i += 1) {
    text = text.replace(`\u0000PRE_BLOCK_${i}\u0000`, preTokens[i]!);
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
};

export const htmlToText = (html: string): string => {
  const preTokens: string[] = [];
  let text = sanitizeVisibleHtml(html).replace(PRE_BLOCK, (_match, inner: string) => {
    const token = `\u0000PRE_TEXT_${preTokens.length}\u0000`;
    const body = decodeHtmlEntities(inner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
      .replace(/\r\n?/g, '\n')
      .replace(/^\n+|\n+$/g, '');
    preTokens.push(body);
    return `\n\n${token}\n\n`;
  });

  text = text
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<tr\b[^>]*>/gi, '\n')
    .replace(/<(?:th|td)\b[^>]*>/gi, ' ')
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/?(?:h[1-6]|p|div|section|article|main|header|footer|aside|nav|blockquote|ul|ol|table|figure|figcaption)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  for (let i = 0; i < preTokens.length; i += 1) {
    text = text.replace(`\u0000PRE_TEXT_${i}\u0000`, preTokens[i]!);
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
};
