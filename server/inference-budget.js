// Daily UTC ledger. Reserve Gemma's entire context (262144 * 9091 / 1M)
// plus 1800 completion tokens (27273 / 1M) before starting, rounded up.
// Revisit this bound before changing the model, token caps or pricing.
const HOLD = 2500;
const DAY = 86400000;
const TOTAL = 9000;
const LOCAL = 3000;

async function accountUsage(env, now) {
  const start = new Date(Math.floor(now / DAY) * DAY).toISOString();
  const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(3500),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.CF_AI_ANALYTICS_TOKEN },
    body: JSON.stringify({
      query: `query Usage($id: String!, $start: Time!, $end: Time!) {
        viewer { accounts(filter: {accountTag: $id}) {
          aiInferenceAdaptiveGroups(limit: 1, filter: {datetime_geq: $start, datetime_lt: $end}) {
            sum { totalNeurons }
          }
        } }
      }`,
      variables: { id: env.CF_ACCOUNT_ID, start, end: new Date(now).toISOString() },
    }),
  });
  if (!response.ok) return null;
  const { data, errors } = await response.json();
  const groups = data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups;
  if (errors?.length || !Array.isArray(groups)) return null;
  if (!groups.length) return 0;
  const used = groups[0]?.sum?.totalNeurons;
  return Number.isFinite(used) && used >= 0 ? Math.ceil(used) : null;
}

export async function reserveInference(env, local) {
  const now = Date.now();
  const expires = (Math.floor(now / DAY) + 1) * 86400;
  // Pause around rollover so calls don't cross into the next daily allowance.
  if (expires * 1000 - now < 120000) return null;
  // The local preview uses a separate D1 database. Production additionally
  // checks account telemetry, which can lag behind concurrent calls.
  const used = local ? 0 : await accountUsage(env, now).catch(() => null);
  const budget = local ? LOCAL : TOTAL - LOCAL;
  if (used === null || used + HOLD > budget || Date.now() >= expires * 1000) return null;
  // The account reading is a floor, never a replacement for our outstanding
  // reservations. Two callers seeing the same stale reading cannot both use it.
  const bucket = "chat/neurons/" + expires;
  const result = await env.INSIGHTS.prepare(`
    INSERT INTO request_limits (bucket, expires, hits) VALUES (?, ?, ?)
    ON CONFLICT(bucket) DO UPDATE SET hits = MAX(hits, ?) + ? WHERE MAX(hits, ?) + ? <= ?
  `).bind(bucket, expires, used + HOLD, used, HOLD, used, HOLD, budget).run();
  return result.meta.changes === 1 ? bucket : null;
}

export async function settleInference(db, bucket, usage) {
  // Missing or invalid usage, interrupted requests and failed writes keep
  // their full reservation. Never estimate a refund from the request type.
  if (!Number.isFinite(usage?.neurons) || usage.neurons <= 0) return;
  await db.prepare("UPDATE request_limits SET hits = hits - ? WHERE bucket = ?")
    .bind(HOLD - Math.ceil(usage.neurons), bucket).run();
}
