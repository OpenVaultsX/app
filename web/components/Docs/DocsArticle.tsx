import React from 'react';
import GithubSlugger from 'github-slugger';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { Link } from '@/i18n/routing';
import { HINT_MARK, resolveLink } from '@/lib/docs/book';
import { SOURCES } from '@/lib/contracts/generated/sources';
import SourceLink from '@/ui/SourceLink/SourceLink';

import styles from './Docs.module.scss';

const textOf = (node: React.ReactNode): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : Array.isArray(node)
      ? node.map(textOf).join('')
      : React.isValidElement<{ children?: React.ReactNode }>(node)
        ? textOf(node.props.children)
        : '';

/** The `[!style] ` mark off the first text node of a hint's first paragraph. */
const stripMark = (node: React.ReactNode): React.ReactNode => {
  if (typeof node === 'string') return node.replace(HINT_MARK, '');
  if (Array.isArray(node)) return node.map((item, i) => (i === 0 ? stripMark(item) : item));
  return node;
};

type Props = { markdown: string; file: string };

/**
 * One docs page rendered from its Markdown. Headings get the ids the page's contents list links to; links between
 * pages become site links; names from the contracts in `code` show their file and line on hover.
 *
 * The input is the repository's Markdown read at build time (lib/docs/book.ts) and nothing else: raw HTML in it is
 * shown as text, not rendered (no rehype-raw), so no on-chain, indexer or user text may ever be passed here.
 */
const DocsArticle: React.FC<Props> = ({ markdown, file }) => {
  // On a contract's reference page, bare function names belong to that contract.
  const owner = file.match(/^reference\/contracts\/(\w+)\.md$/)?.[1];
  const slugger = new GithubSlugger();
  const heading = (Tag: 'h1' | 'h2' | 'h3') => {
    const Heading = ({ children }: { children?: React.ReactNode }) => (
      <Tag id={slugger.slug(textOf(children))}>{children}</Tag>
    );
    Heading.displayName = Tag;
    return Heading;
  };

  const components: Components = {
    h1: heading('h1'),
    h2: heading('h2'),
    h3: heading('h3'),
    a: ({ href = '', children }) => {
      const to = resolveLink(file, href);
      if (to.startsWith('/')) return <Link href={to}>{children}</Link>;
      if (to.startsWith('#')) return <a href={to}>{children}</a>;
      return (
        <a
          href={to}
          target="_blank"
          rel="noreferrer"
        >
          {children}
        </a>
      );
    },
    code: ({ className, children }) => {
      const text = textOf(children);
      if (className?.startsWith('language-') || text.includes('\n'))
        return <code className={className}>{children}</code>;
      const name = text.replace(/\(.*$/, '');
      const symbol = [owner && `${owner}.${name}`, name].find((key) => key && SOURCES[key]);
      return symbol ? <SourceLink symbol={symbol}>{text}</SourceLink> : <code>{children}</code>;
    },
    table: ({ children }) => (
      <div className={styles.tableWrap}>
        <table>{children}</table>
      </div>
    ),
    // A blockquote opening with `[!style]` is a GitBook hint (lib/docs/book.ts hintsToBlockquotes).
    blockquote: ({ children }) => {
      const items = React.Children.toArray(children);
      const first = items.find((item) => React.isValidElement(item));
      const mark = first ? textOf(first).match(HINT_MARK) : null;
      if (!mark) return <blockquote>{children}</blockquote>;
      const rest = items.map((item) =>
        item === first && React.isValidElement<{ children?: React.ReactNode }>(item)
          ? React.cloneElement(item, {}, stripMark(item.props.children))
          : item,
      );
      return <div className={`hint hint-${mark[1]}`}>{rest}</div>;
    },
  };

  return (
    <div className={styles.prose}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={components}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
};

export default DocsArticle;
