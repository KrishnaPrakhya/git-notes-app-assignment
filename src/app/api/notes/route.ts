import { getNotesCatalog } from "@/lib/notes/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(await getNotesCatalog());
  } catch (error) {
    console.error("Failed to load notes catalog", error);
    return Response.json(
      { error: "The notes repository could not be read." },
      { status: 500 },
    );
  }
}
