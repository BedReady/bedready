// The live site's version (short commit id), fixed at build time. An open page compares it with its own after
// something went wrong (lib/old-page.ts).
export const dynamic = "force-static";

export const GET = () => new Response(process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "unknown", { headers: { "content-type": "text/plain; charset=utf-8" } });
