// The second paragraph's angle, chosen in code before writing:
//  - "gap": an honest idea or question that builds on a sourced fact about their product and on something he has
//    built ("One thought: a Razorpay connector?", "Do you already alert brands when an answer shifts?").
//  - "software_angle": the concrete software he could help build or run around their product.
// A gap idea needs a sourced basis in the brief and is used for roughly 2 emails in 5, never twice in a row.
import { query } from '../db/pool.js';

export const ANGLES = {
  gap: 'question ("Do you already ...?")',
  software_angle: 'pattern ("Teams building X usually hit Y")',
};
export const GAP_SHARE = 0.4;

// Facts that leave room for a constructive idea: integrations, payments, data, reliability, drift, alerts, scale.
const GAP_HOOK = /\b(stripe|razorpay|paypal|payments?|checkout|webhooks?|integrations?|connectors?|api|sdk|sandbox|demo|ledger|sync|offline|robust\w*|drift|consisten\w*|runs?|monitor\w*|alerts?|dashboards?|telemetry|logs?|pipelines?|data|reports?|analytics|search|retrieval|rag|evaluation|accuracy|whatsapp|notifications?|reminders?|multilingual|languages?|mobile|scal\w*|latency|tracking)\b/i;

function briefFacts(brief) {
  return [...(brief?.recent || []), ...(brief?.hooks || []).map((h) => ({ text: h.company_fact, source_url: h.source_url })), brief?.what_they_build, brief?.who_for]
    .filter((f) => f?.text && f?.source_url);
}

// The sourced fact a gap idea could build on, or null.
export function gapBasis(brief) {
  return briefFacts(brief).find((f) => GAP_HOOK.test(f.text)) || null;
}

// recent: angles of the last emails, newest first.
export function chooseAngle({ brief, recent = [] }) {
  const basis = gapBasis(brief);
  if (!basis) return { angle: 'software_angle', basis: null, why: 'no sourced fact to build a gap idea on' };
  if (recent[0] === 'gap') return { angle: 'software_angle', basis: null, why: 'the last email used a gap idea' };
  // At most 2 gap ideas in any 5 consecutive emails (about 40%).
  const gaps = recent.slice(0, 4).filter((x) => x === 'gap').length;
  if (gaps >= Math.round(GAP_SHARE * 5)) return { angle: 'software_angle', basis: null, why: `gap ideas already in ${gaps} of the last 4` };
  return { angle: 'gap', basis, why: 'a sourced fact leaves room for an idea' };
}

export async function recentAngles(companyId) {
  const { rows } = await query(
    `SELECT angle FROM emails WHERE kind='initial' AND company_id <> $1 AND angle IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 5`, [companyId]);
  return rows.map((r) => r.angle);
}

// The optional parts of an email, rotated in code: a one-line 30-day plan in about half the emails, a P.S. idea in
// about 2 of 5 (never twice in a row). recent: [{ plan, ps }] of the last emails, newest first.
export function chooseExtras(recent = []) {
  const plans = recent.slice(0, 3).filter((x) => x?.plan).length;
  const plan = !(recent[0]?.plan && recent[1]?.plan) && plans < 2;
  const pss = recent.slice(0, 4).filter((x) => x?.ps).length;
  const ps = !recent[0]?.ps && pss < 2;
  return { plan, ps };
}

export async function recentExtras(companyId) {
  const { rows } = await query(
    `SELECT proof FROM emails WHERE kind='initial' AND company_id <> $1 AND proof ? 'plan' ORDER BY created_at DESC, id DESC LIMIT 5`, [companyId]);
  return rows.map((r) => ({ plan: !!r.proof.plan, ps: !!r.proof.ps }));
}
