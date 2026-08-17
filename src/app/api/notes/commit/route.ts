import { RepositoryBusyError } from "@/lib/git/lock";
import { commitStagedChanges, NoteConflictError } from "@/lib/notes/repository";
import type { StagedCommitInput } from "@/lib/notes/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<StagedCommitInput>;
    if (
      typeof body.baseHead !== "string" ||
      !Array.isArray(body.changes) ||
      (body.summary !== undefined && typeof body.summary !== "string")
    ) {
      return Response.json({ error: "A base revision and staged changes are required." }, { status: 400 });
    }
    return Response.json(
      await commitStagedChanges({
        baseHead: body.baseHead,
        changes: body.changes,
        summary: body.summary,
      }),
    );
  } catch (error) {
    if (error instanceof NoteConflictError) {
      return Response.json({ error: error.message, conflict: { latest: error.latest } }, { status: 409 });
    }
    if (error instanceof RepositoryBusyError) return Response.json({ error: error.message }, { status: 423 });
    return Response.json({ error: error instanceof Error ? error.message : "The staged changes could not be committed." }, { status: 500 });
  }
}
