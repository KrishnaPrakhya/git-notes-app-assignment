import { connection } from "next/server";

import { NotesWorkspace } from "@/components/notes-workspace";
import { getNotesCatalog } from "@/lib/notes/repository";

export default async function Home() {
  await connection();
  const catalog = await getNotesCatalog();

  return <NotesWorkspace initialCatalog={catalog} />;
}
