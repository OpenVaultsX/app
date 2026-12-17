import React from 'react';

import { contractsRepoUrl } from '@/lib/config/network';

const TAG = /<issues>(.*?)<\/issues>/;

/**
 * A raw message string with an `<issues>…</issues>` span linked to the repository's issue tracker. Used where copy
 * comes from `t.raw` arrays (legal pages, the terms dialog), so the link lives in messages.json next to the text.
 */
const IssuesText: React.FC<{ text: string }> = ({ text }) => {
  const match = TAG.exec(text);
  if (!match) return <>{text}</>;
  const [whole, label] = match;
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + whole.length);
  return (
    <>
      {before}
      {contractsRepoUrl ? (
        <a
          href={`${contractsRepoUrl}/issues`}
          target="_blank"
          rel="noreferrer"
        >
          {label}
        </a>
      ) : (
        label
      )}
      {after}
    </>
  );
};

export default IssuesText;
