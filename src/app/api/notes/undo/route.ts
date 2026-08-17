export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  return Response.json(
    { error: "Use Discard before Commit all to abandon a staged deletion." },
    { status: 410 },
  );
}
