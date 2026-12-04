import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, htmlToText } from '../../src/builtins/html-to-markdown.ts';

describe('htmlToMarkdown', () => {
  it('converts headings, paragraphs, emphasis, links, lists, blockquotes, and tables', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Ignored Head Title</title>
          <style>body { color: red; }</style>
          <script>window.evil = true;</script>
        </head>
        <body>
          <!-- secret comment -->
          <h1>Guide &amp; Reference</h1>
          <p>Read the <strong>full</strong> <em>spec</em> using <a href="/docs/api">API Docs</a>.</p>
          <p>Ignore <a href="javascript:alert(1)">bad link</a>.</p>
          <blockquote>Important note here.</blockquote>
          <ul>
            <li>First item</li>
            <li>Second item with <code>npm test</code></li>
          </ul>
          <ol>
            <li>Step one</li>
            <li>Step two</li>
          </ol>
          <table>
            <thead><tr><th>Name</th><th>Type</th></tr></thead>
            <tbody><tr><td>url</td><td>string</td></tr></tbody>
          </table>
        </body>
      </html>
    `;

    const md = htmlToMarkdown(html, 'https://example.com/start');
    expect(md).not.toContain('window.evil');
    expect(md).not.toContain('color: red');
    expect(md).not.toContain('secret comment');
    expect(md).not.toContain('javascript:');
    expect(md).toContain('# Guide & Reference');
    expect(md).toContain('**full**');
    expect(md).toContain('*spec*');
    expect(md).toContain('[API Docs](https://example.com/docs/api)');
    expect(md).toContain('Ignore bad link.');
    expect(md).toContain('> Important note here.');
    expect(md).toContain('- First item\n- Second item with `npm test`');
    expect(md).toContain('1. Step one\n2. Step two');
    expect(md).toContain('| Name | Type |\n| --- | --- |\n| url | string |');
  });

  it('preserves whitespace inside fenced pre/code blocks and decodes entities', () => {
    const html = '<pre><code class="language-ts">const x = 1 &lt; 2;\n  return x;\n</code></pre>';
    expect(htmlToMarkdown(html)).toBe('```ts\nconst x = 1 < 2;\n  return x;\n```');
  });
});

describe('htmlToText', () => {
  it('strips markup, scripts, and comments into clean plain text', () => {
    const html = '<h1>Title</h1><script>evil()</script><p>Hello &amp; welcome<br/>Line 2</p>';
    expect(htmlToText(html)).toBe('Title\n\nHello & welcome\nLine 2');
  });
});
