import path from "node:path";

function unquoteYamlScalar(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }

  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }

  return value;
}

export function titleFromContent(notePath: string, content: string): string {
  const lines = content.split(/\r?\n/);

  if (lines[0] === "---") {
    const closingFence = lines.indexOf("---", 1);
    if (closingFence > 1) {
      for (const line of lines.slice(1, closingFence)) {
        const match = /^title:\s*(.*?)\s*$/.exec(line);
        if (match?.[1]) {
          const title = unquoteYamlScalar(match[1]).trim();
          if (title) {
            return title;
          }
        }
      }
    }
  }

  const extension = path.posix.extname(notePath);
  return path.posix.basename(notePath, extension);
}
