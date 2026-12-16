// The quest implementation is bundled separately (api/_quest-impl.js) and loaded on first use, so a
// dependency that fails to load on the platform answers with its error instead of an opaque 500.
type Impl = { handleQuest(req: Request): Promise<Response> };
let impl: Promise<Impl> | null = null;

async function handle(req: Request): Promise<Response> {
  let m: Impl;
  try {
    // @ts-ignore: built next to this file by build:api
    m = await (impl ??= import("./_quest-impl.js"));
  } catch (e) {
    impl = null;
    console.error("quest load failed", e);
    const detail = String((e as Error)?.message ?? e).slice(0, 400);
    return Response.json({ error: "quest_unavailable", detail }, { status: 500 });
  }
  try {
    return await m.handleQuest(req);
  } catch (e) {
    console.error("quest failed", e);
    const detail = String((e as Error)?.message ?? e).slice(0, 200);
    return Response.json({ error: "quest_error", detail }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
export const OPTIONS = handle;
