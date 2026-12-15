import React from 'react';
import GithubSlugger from 'github-slugger';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import remarkGfm from 'remark-gfm';

import { Link } from '@/i18n/routing';
import { resolveLink } from '@/lib/docs/book';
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

type Props = { markdown: string; file: string };

/**
 * One docs page rendered from its Markdown. Headings get the ids the page's contents list links to; links between
 * pages become site links; names from the contracts in `code` show their file and line on hover.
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
  };

  return (
    <div className={styles.prose}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw]}
        components={components}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
};

export default DocsArticle;
