import { Fragment, type ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/design-system/tokens.stylex';

export interface SafeTextRendererProps {
  markdown: string;
}

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    color: tokens.textPrimary,
    fontSize: '13px',
    lineHeight: 1.55,
    fontFamily: tokens.fontSans,
    wordBreak: 'break-word',
  },
  h1: {
    margin: 0,
    fontSize: '16px',
    fontWeight: 700,
    color: tokens.textPrimary,
  },
  h2: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
  },
  h3: {
    margin: 0,
    fontSize: '13px',
    fontWeight: 700,
    color: tokens.textSecondary,
  },
  paragraph: {
    margin: 0,
    color: tokens.textSecondary,
  },
  list: {
    margin: 0,
    paddingLeft: '18px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    color: tokens.textSecondary,
  },
  code: {
    fontFamily: tokens.fontMono,
    fontSize: '12px',
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusSm,
    paddingBlock: '1px',
    paddingInline: '4px',
    color: tokens.textPrimary,
  },
  link: {
    color: tokens.accentPrimary,
    textDecoration: 'underline',
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  empty: {
    margin: 0,
    color: tokens.textMuted,
    fontStyle: 'italic',
  },
});

/**
 * Strictly allowlists only in-app hash routes (`#/`) and `https://` URLs.
 * Rejects `javascript:`, `data:`, `vbscript:`, `http:`, protocol-relative URLs, etc.
 * [HUMAN REVIEW] Security mitigation for T-34-12.
 */
export function isAllowedLinkHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed || /[\u0000-\u001F\s]/.test(trimmed)) {
    return false;
  }
  return trimmed.startsWith('#/') || trimmed.startsWith('https://');
}

const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;

function renderInlineNodes(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;
  INLINE_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      nodes.push(
        <code key={key} {...stylex.props(styles.code)}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1];
        const href = linkMatch[2].trim();
        if (isAllowedLinkHref(href)) {
          const isExternal = href.startsWith('https://');
          nodes.push(
            <a
              key={key}
              href={href}
              target={isExternal ? '_blank' : undefined}
              rel={isExternal ? 'noopener noreferrer' : undefined}
              {...stylex.props(styles.link)}
            >
              {label}
            </a>,
          );
        } else {
          // Disallowed URL scheme rendered strictly as inert plain text
          nodes.push(<Fragment key={key}>{`${label} (${href})`}</Fragment>);
        }
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

type TextBlock =
  | { kind: 'h1' | 'h2' | 'h3'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

function parseSafeMarkdownBlocks(markdown: string): TextBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: TextBlock[] = [];
  let listItems: string[] = [];
  let paragraphLines: string[] = [];

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ kind: 'list', items: listItems });
      listItems = [];
    }
  };

  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paragraphLines.join(' ') });
      paragraphLines = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      flushParagraph();
      continue;
    }

    if (trimmed.startsWith('### ')) {
      flushList();
      flushParagraph();
      blocks.push({ kind: 'h3', text: trimmed.slice(4).trim() });
      continue;
    }
    if (trimmed.startsWith('## ')) {
      flushList();
      flushParagraph();
      blocks.push({ kind: 'h2', text: trimmed.slice(3).trim() });
      continue;
    }
    if (trimmed.startsWith('# ')) {
      flushList();
      flushParagraph();
      blocks.push({ kind: 'h1', text: trimmed.slice(2).trim() });
      continue;
    }

    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      flushParagraph();
      listItems.push(trimmed.slice(2).trim());
      continue;
    }

    flushList();
    paragraphLines.push(trimmed);
  }

  flushList();
  flushParagraph();
  return blocks;
}

/**
 * Pure React-node Markdown renderer for dashboard text widgets.
 * Produces typed React elements only; raw markup appears strictly as escaped text.
 */
export function SafeTextRenderer({ markdown }: SafeTextRendererProps) {
  const trimmed = markdown.trim();
  if (!trimmed) {
    return <p {...stylex.props(styles.empty)}>No notes configured for this widget.</p>;
  }

  const blocks = parseSafeMarkdownBlocks(trimmed);

  return (
    <div {...stylex.props(styles.root)}>
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        if (block.kind === 'h1') {
          return (
            <h3 key={key} {...stylex.props(styles.h1)}>
              {renderInlineNodes(block.text, key)}
            </h3>
          );
        }
        if (block.kind === 'h2') {
          return (
            <h4 key={key} {...stylex.props(styles.h2)}>
              {renderInlineNodes(block.text, key)}
            </h4>
          );
        }
        if (block.kind === 'h3') {
          return (
            <h5 key={key} {...stylex.props(styles.h3)}>
              {renderInlineNodes(block.text, key)}
            </h5>
          );
        }
        if (block.kind === 'list') {
          return (
            <ul key={key} {...stylex.props(styles.list)}>
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-li-${itemIdx}`}>
                  {renderInlineNodes(item, `${key}-li-${itemIdx}`)}
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={key} {...stylex.props(styles.paragraph)}>
            {renderInlineNodes(block.text, key)}
          </p>
        );
      })}
    </div>
  );
}
