// The queue service is cross-origin and its Date header isn't exposed to browsers.
export function onRequestGet() {
  return Response.json({ now: Date.now() }, { headers: { "Cache-Control": "no-store" } });
}
