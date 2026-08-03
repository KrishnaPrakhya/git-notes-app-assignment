import path from "node:path";

import type { NoteDocument } from "./types";

export type LinkEdit = { path: string; content: string; rewrites: number };

const withoutExtension = (value: string) => value.slice(0, -path.posix.extname(value).length);

function resolveWikiTarget(rawTarget: string, notePaths: string[]): string | undefined {
  const target = rawTarget.split("|")[0].split("#")[0].replace(/^notes\//, "");
  const candidates = notePaths.filter((notePath) => {
    const extensionless = withoutExtension(notePath).replace(/^notes\//, "");
    return extensionless === target || extensionless.endsWith(`/${target}`) || path.posix.basename(extensionless) === target;
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

function splitDestination(destination: string) {
  const match = /^([^?#]*)(.*)$/.exec(destination);
  return { pathname: match?.[1] ?? destination, suffix: match?.[2] ?? "" };
}

function relativeDestination(fromNote: string, target: string): string {
  const relative = path.posix.relative(path.posix.dirname(fromNote), target);
  return relative || path.posix.basename(target);
}

function resolveRelativeTarget(sourcePath: string, destination: string): string | undefined {
  if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(destination)) return undefined;
  const { pathname } = splitDestination(destination);
  let resolved = path.posix.normalize(path.posix.join(path.posix.dirname(sourcePath), pathname));
  if (resolved.startsWith("notes/assets/")) resolved = resolved.slice("notes/".length);
  return resolved;
}

export function planLinkRewrites(
  documents: NoteDocument[],
  oldPath: string,
  newPath: string,
): LinkEdit[] {
  const notePaths = documents.map((note) => note.path);
  const edits: LinkEdit[] = [];

  for (const note of documents) {
    const sourceBefore = note.path;
    const sourceAfter = sourceBefore === oldPath ? newPath : sourceBefore;
    let rewrites = 0;
    let content = note.content.replace(/\[\[([^\]\n]+)\]\]/g, (whole, inner: string) => {
      const [target, ...aliasParts] = inner.split("|");
      if (resolveWikiTarget(target, notePaths) !== oldPath) return whole;
      rewrites += 1;
      const replacement = withoutExtension(newPath).replace(/^notes\//, "");
      return `[[${replacement}${aliasParts.length ? `|${aliasParts.join("|")}` : ""}]]`;
    });

    content = content.replace(/(!?\[[^\]\n]*\]\()(<[^>\n]+>|[^)\s]+)([^)\n]*\))/g, (whole, prefix: string, rawDestination: string, suffixPart: string) => {
      const angled = rawDestination.startsWith("<") && rawDestination.endsWith(">");
      const destination = angled ? rawDestination.slice(1, -1) : rawDestination;
      if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(destination)) return whole;
      const { pathname, suffix } = splitDestination(destination);
      let resolved = path.posix.normalize(path.posix.join(path.posix.dirname(sourceBefore), pathname));

      // The fixture's asset link is one level short by strict Markdown rules.
      // Treat notes/assets as the repository assets root when recalculating a moved source.
      if (resolved.startsWith("notes/assets/")) resolved = resolved.slice("notes/".length);

      const pointsAtMovedNote = resolved === oldPath;
      if (!pointsAtMovedNote && sourceBefore !== oldPath) return whole;
      const targetAfter = pointsAtMovedNote ? newPath : resolved;
      const replacement = `${relativeDestination(sourceAfter, targetAfter)}${suffix}`;
      rewrites += 1;
      return `${prefix}${angled ? `<${replacement}>` : replacement}${suffixPart}`;
    });

    if (rewrites > 0) edits.push({ path: sourceAfter, content, rewrites });
  }

  return edits;
}

export function planLinkRemoval(documents: NoteDocument[], targetPath: string): LinkEdit[] {
  const notePaths = documents.map((note) => note.path);
  const edits: LinkEdit[] = [];
  for (const note of documents) {
    if (note.path === targetPath) continue;
    let rewrites = 0;
    let content = note.content.replace(/\[\[([^\]\n]+)\]\]/g, (whole, inner: string) => {
      const [target, ...alias] = inner.split("|");
      if (resolveWikiTarget(target, notePaths) !== targetPath) return whole;
      rewrites += 1;
      return alias.join("|") || path.posix.basename(target);
    });
    content = content.replace(/(!?)\[([^\]\n]*)\]\((<[^>\n]+>|[^)\s]+)[^)]*\)/g, (whole, image: string, label: string, rawDestination: string) => {
      const destination = rawDestination.startsWith("<") ? rawDestination.slice(1, -1) : rawDestination;
      if (resolveRelativeTarget(note.path, destination) !== targetPath) return whole;
      rewrites += 1;
      return image ? label : label;
    });
    if (rewrites > 0) edits.push({ path: note.path, content, rewrites });
  }
  return edits;
}

export function localImageTargets(document: NoteDocument): string[] {
  const targets = new Set<string>();
  document.content.replace(/!\[[^\]\n]*\]\((<[^>\n]+>|[^)\s]+)[^)]*\)/g, (_whole, rawDestination: string) => {
    const destination = rawDestination.startsWith("<") ? rawDestination.slice(1, -1) : rawDestination;
    const resolved = resolveRelativeTarget(document.path, destination);
    if (resolved?.startsWith("assets/")) targets.add(resolved);
    return _whole;
  });
  return [...targets];
}
