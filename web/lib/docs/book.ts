import fs from 'node:fs';
import path from 'node:path';

import GithubSlugger from 'github-slugger';

/**
 * The docs book: the Markdown in ../gitbook (the same files GitBook syncs), read at build time. SUMMARY.md gives the
 * order and the sections, as in GitBook.
 */
const ROOT = path.resolve(process.cwd(), '../gitbook');

export type BookPage = { title: string; file: string; slug: string[]; depth: number };
export type BookSection = { title: string | null; pages: BookPage[] };
export type Heading = { depth: 2 | 3; text: string; id: string };

/** "using/deposit-and-withdraw.md" → ["using", "deposit-and-withdraw"]; a README is its folder's page. */
export const slugOf = (file: string) =>
  file
    .replace(/\.md$/, '')
    .split('/')
    .filter((part, i, parts) => !(part === 'README' && i === parts.length - 1));

export function readSummary(): BookSection[] {
  const sections: BookSection[] = [{ title: null, pages: [] }];
  for (const line of fs.readFileSync(path.join(ROOT, 'SUMMARY.md'), 'utf8').split('\n')) {
    const heading = line.match(/^##\s+(.+)/);
    if (heading) {
      sections.push({ title: heading[1].trim(), pages: [] });
      continue;
    }
    const item = line.match(/^(\s*)\*\s+\[(.+?)\]\((.+?)\)/);
    if (item) {
      sections[sections.length - 1].pages.push({
        title: item[2],
        file: item[3],
        slug: slugOf(item[3]),
        depth: Math.floor(item[1].length / 2),
      });
    }
  }
  return sections.filter((section) => section.pages.length > 0);
}

export const allPages = () => readSummary().flatMap((section) => section.pages);

export function findPage(slug: string[]) {
  const pages = allPages();
  const index = pages.findIndex((page) => page.slug.join('/') === slug.join('/'));
  return index < 0 ? null : { page: pages[index], prev: pages[index - 1] ?? null, next: pages[index + 1] ?? null };
}

/** The first line of a hint blockquote: `> [!info]`, `> [!warning]`, `> [!danger]` (components/Docs/DocsArticle). */
export const HINT_MARK = /^\[!(\w+)\]\s*/;

/**
 * GitBook's `{% hint style="x" %} … {% endhint %}` as a blockquote whose first line is `[!x]`: Markdown the renderer
 * reads without raw HTML (which it does not accept, AGENT_KEY_REVIEW F6).
 */
export function hintsToBlockquotes(markdown: string): string {
  return markdown.replace(/\{% hint style="(\w+)" %\}\s*([\s\S]*?)\s*\{% endhint %\}/g, (_match, style, body) =>
    [`[!${style}]`, ...body.split('\n')].map((line: string) => `> ${line}`.trimEnd()).join('\n'),
  );
}

/**
 * The page's Markdown, ready for the renderer: the generated-file comment dropped and GitBook's hint blocks turned
 * into marked blockquotes. Only the repository's own Markdown comes through here, never on-chain or user text.
 */
export function readPage(file: string): string {
  return hintsToBlockquotes(fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/<!--[\s\S]*?-->\s*/g, ''));
}

/** The h2 and h3 of a page, with the ids the renderer gives them. */
export function headingsOf(markdown: string): Heading[] {
  const slugger = new GithubSlugger();
  const headings: Heading[] = [];
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced;
    const match = !fenced && line.match(/^(#{1,3})\s+(.+)/);
    if (!match) continue;
    const text = match[2].replace(/[`*_]/g, '').trim();
    const id = slugger.slug(text);
    if (match[1].length > 1) headings.push({ depth: match[1].length as 2 | 3, text, id });
  }
  return headings;
}

/** A link written in a page ("../security/risks.md#x") as a site path ("/docs/security/risks#x"). */
export function resolveLink(fromFile: string, href: string): string {
  if (/^[a-z]+:|^#|^\//.test(href)) return href;
  const [target, hash] = href.split('#');
  if (!target.endsWith('.md')) return href;
  const file = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), target));
  return `/docs/${slugOf(file).join('/')}`.replace(/\/$/, '') + (hash ? `#${hash}` : '');
}
