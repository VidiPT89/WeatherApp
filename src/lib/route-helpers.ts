import { NextRequest, NextResponse } from "next/server";
import { clearAuthCookie, setAuthCookie } from "@/lib/auth-cookie";
import { BackendApiError } from "@/lib/backend-client";
import { getRefreshToken, getToken } from "@/lib/session";
import { refreshTokens } from "@/lib/token-refresh";

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof BackendApiError) {
    return NextResponse.json({ message: error.message, errorCode: error.errorCode }, { status: error.status });
  }
  console.error(error);
  return NextResponse.json({ message: "Unexpected error", errorCode: "INTERNAL_ERROR" }, { status: 500 });
}

/**
 * The refresh call couldn't reach the backend: the session may still be valid, so the cookies
 * stay and the client gets a retryable error instead of `UNAUTHENTICATED` (which logs it out).
 */
function sessionKeptResponse(): NextResponse {
  return NextResponse.json(
    { message: "The server could not be reached. Please try again.", errorCode: "SERVICE_UNAVAILABLE" },
    { status: 503 }
  );
}

/**
 * Runs `handler` with the current access token. If the backend rejects it as expired
 * (`UNAUTHENTICATED`), transparently refreshes once and retries before giving up — this is the
 * safety net for `/api/*` calls, which `proxy.ts`'s proactive refresh never reaches (it lets
 * `/api/*` requests through before any token logic runs).
 */
export async function withAuth(
  handler: (token: string) => Promise<NextResponse>
): Promise<NextResponse> {
  const token = await getToken();
  if (!token) {
    return NextResponse.json({ message: "Not authenticated", errorCode: "UNAUTHENTICATED" }, { status: 401 });
  }

  try {
    return await handler(token);
  } catch (error) {
    if (!(error instanceof BackendApiError) || error.errorCode !== "UNAUTHENTICATED") {
      return errorResponse(error);
    }

    const refreshToken = await getRefreshToken();
    const refreshed = refreshToken ? await refreshTokens(refreshToken) : { status: "rejected" as const };
    if (refreshed.status === "unavailable") {
      return sessionKeptResponse();
    }
    if (refreshed.status === "rejected") {
      const response = errorResponse(error);
      clearAuthCookie(response);
      return response;
    }

    try {
      const response = await handler(refreshed.auth.token);
      setAuthCookie(response, refreshed.auth);
      return response;
    } catch (retryError) {
      return errorResponse(retryError);
    }
  }
}

/**
 * Like `withAuth`, but for endpoints the backend now serves anonymously (weather lookup,
 * forecast, marine, insights, geocoding): passes the token along when the caller happens to be
 * signed in (so preferences/history still apply server-side), but never blocks the request just
 * because there isn't one.
 */
export async function withOptionalAuth(
  handler: (token: string | undefined) => Promise<NextResponse>
): Promise<NextResponse> {
  const token = await getToken();
  if (!token) {
    try {
      return await handler(undefined);
    } catch (error) {
      return errorResponse(error);
    }
  }

  try {
    return await handler(token);
  } catch (error) {
    if (!(error instanceof BackendApiError) || error.errorCode !== "UNAUTHENTICATED") {
      return errorResponse(error);
    }

    const refreshToken = await getRefreshToken();
    const refreshed = refreshToken ? await refreshTokens(refreshToken) : { status: "rejected" as const };
    if (refreshed.status !== "refreshed") {
      // Still answer anonymously, but only drop the session when it's really over.
      const response = await handler(undefined).catch(errorResponse);
      if (refreshed.status === "rejected") clearAuthCookie(response);
      return response;
    }

    try {
      const response = await handler(refreshed.auth.token);
      setAuthCookie(response, refreshed.auth);
      return response;
    } catch (retryError) {
      return errorResponse(retryError);
    }
  }
}

export function searchParamsOf(request: NextRequest): URLSearchParams {
  return request.nextUrl.searchParams;
}
