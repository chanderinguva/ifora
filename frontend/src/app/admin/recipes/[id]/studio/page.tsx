import { redirect } from "next/navigation";

// The studio is the only recipe editor and lives at /admin/recipes/[id]; this keeps old bookmarks working.
export default async function RecipeStudioRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/admin/recipes/${id}`);
}
