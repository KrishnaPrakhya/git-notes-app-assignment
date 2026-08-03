"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import type { NoteSummary } from "@/lib/notes/types";

type NotePreviewProps = {
  content: string;
  extension: string;
  notePath: string;
  notes: NoteSummary[];
  onOpenNote: (path: string) => void;
};

function isExternalTarget(target: string): boolean {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target);
}

function resolveRepositoryTarget(notePath: string, target: string): string | null {
  if (!target || target.startsWith("#") || isExternalTarget(target)) return null;

  const pathOnly = target.split(/[?#]/, 1)[0];
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathOnly);
  } catch {
    return null;
  }

  const segments = decodedPath.startsWith("/")
    ? []
    : notePath.split("/").slice(0, -1);

  for (const segment of decodedPath.replace(/^\/+/, "").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    if (segment.includes("\\") || segment.includes("\0")) return null;
    segments.push(segment);
  }

  return segments.join("/");
}

export function NotePreview({ content, extension, notePath, notes, onOpenNote }: NotePreviewProps) {
  const markdown = extension.toLowerCase() === ".md" || extension.toLowerCase() === ".markdown";

  if (!markdown) {
    return <pre className="plain-preview">{content}</pre>;
  }

  const renderedContent = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");

  return (
    <article className="note-preview">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href = "", children, title }) => {
            const target = resolveRepositoryTarget(notePath, href);
            const targetNote = target ? notes.find((note) => note.path === target) : undefined;

            if (targetNote) {
              return (
                <a
                  href={`#${encodeURIComponent(targetNote.path)}`}
                  title={title}
                  onClick={(event) => {
                    event.preventDefault();
                    onOpenNote(targetNote.path);
                  }}
                >
                  {children}
                </a>
              );
            }

            if (target?.startsWith("assets/")) {
              return (
                <a href={`/api/notes/asset?path=${encodeURIComponent(target)}`} target="_blank" rel="noreferrer" title={title}>
                  {children}
                </a>
              );
            }

            if (target?.startsWith("notes/")) {
              return <span className="unresolved-link" title={`Note not found: ${target}`}>{children}</span>;
            }

            return (
              <a
                href={href}
                title={title}
                rel={isExternalTarget(href) ? "noreferrer" : undefined}
                target={isExternalTarget(href) ? "_blank" : undefined}
              >
                {children}
              </a>
            );
          },
          img: ({ src = "", alt = "", title }) => {
            if (typeof src !== "string") {
              return <span className="image-unavailable">Image unavailable: {alt}</span>;
            }
            const assetPath = resolveRepositoryTarget(notePath, src);
            if (!assetPath?.startsWith("assets/")) {
              return <span className="image-unavailable">Image unavailable: {alt || src}</span>;
            }

            // Dynamic repository images do not have build-time dimensions for next/image.
            // eslint-disable-next-line @next/next/no-img-element
            return <img src={`/api/notes/asset?path=${encodeURIComponent(assetPath)}`} alt={alt} title={title} />;
          },
        }}
      >
        {renderedContent}
      </ReactMarkdown>
    </article>
  );
}
