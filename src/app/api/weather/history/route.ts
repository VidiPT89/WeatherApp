import { NextResponse } from "next/server";
import { backendFetch } from "@/lib/backend-client";
import { withAuth } from "@/lib/route-helpers";

export async function DELETE() {
  return withAuth(async (token) => {
    await backendFetch<void>("/api/v1/weather/history", { method: "DELETE", token });
    return new NextResponse(null, { status: 204 });
  });
}
