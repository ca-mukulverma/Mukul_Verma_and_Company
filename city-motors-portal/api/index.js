// Vercel: every /api/* request comes here (see the rewrite in vercel.json)
import { handle } from "../lib/app.js";

// After the rewrite the original path is in ?route= (in case the URL shows /api/index)
function original(request) {
  const url = new URL(request.url);
  const route = url.searchParams.get("route");
  if (route === null || !url.pathname.startsWith("/api/index")) return request;
  url.searchParams.delete("route");
  url.pathname = `/api/${route}`;
  return new Request(url, request);
}

const run = (request) => handle(original(request));
export const GET = run;
export const POST = run;
