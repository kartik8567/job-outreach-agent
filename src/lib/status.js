import { USD_TO_INR } from './pricing.js';
// One place that turns raw pipeline state into what Kartik sees: a status with a plain-words label,
// a tone (colour) and an icon name, plus a short reason. Used by the board, the home queue and the
// company page so the same company always reads the same way.

export const TONES = ['neutral', 'progress', 'accent', 'warn', 'good', 'bad', 'muted'];

// Error text from the pipeline -> one sentence Kartik can act on.
export function plainError(msg) {
  const m = String(msg || '');
  if (!m) return null;
  const rules = [
    [/website not verified/i, 'The company\'s own website is not known yet. Set it on this page, then retry.'],
    [/401|key was rejected|authentication/i, 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.'],
    [/credit|billing|balance|402/i, 'The Anthropic account is out of credit. Add credit, then retry.'],
    [/429|rate limit/i, 'Anthropic is rate limiting requests. It will work if you retry in a few minutes.'],
    [/529|overloaded|5\d\d/i, 'Anthropic had a temporary problem. Retry in a few minutes.'],
    [/no sourced facts/i, 'Research found nothing about this company that comes with a source, so no email was written.'],
    [/max_tokens|cut off/i, 'The model\'s answer was cut off before it finished. Retry usually fixes it.'],
    [/timeout|timed out|aborted/i, 'A website or API did not answer in time. Retry later.'],
    [/did not return valid json/i, 'The model returned something unreadable. Retry usually fixes it.'],
    [/declined/i, 'The model declined this request. Skip this company or retry.'],
    [/resume/i, `Resume problem: ${m}`],
  ];
  for (const [re, text] of rules) if (re.test(m)) return text;
  return m.length > 200 ? `${m.slice(0, 200)}...` : m;
}

// "Looks like not a software business (model check: ...)" -> "not a software business"
export function shortReason(reason) {
  let r = String(reason || '').trim();
  if (!r) return null;
  const score = /^ICP score (\d+) is below (\d+)/i.exec(r);
  if (score) return `fit score ${score[1]} of 100, needs ${score[2]}`;
  r = r.replace(/^looks like (an? )?/i, (_, art) => (art ? art : ''));
  r = r.replace(/\s*\((?:model check|weakest)[^)]*\)\s*$/i, '').replace(/\s*\([^)]{31,}\)\s*$/, '');
  if (/^anonymous job-board listing/i.test(r)) return 'an anonymous job-board listing with no company website';
  r = r.replace(/\.$/, '');
  return r.length > 90 ? `${r.slice(0, 87).trim()}...` : r;
}

const daysSince = (d, now = Date.now()) => (d ? Math.max(0, Math.floor((now - new Date(d).getTime()) / 86400_000)) : null);

// Where a company came from, in plain words ("Found via funding news: YourStory").
export function sourceLabel(source, publisher = null) {
  const s = String(source || '');
  if (s.startsWith('funding:')) return `Found via funding news: ${publisher && publisher !== s.slice(8) ? `${publisher} (${s.slice(8)})` : s.slice(8)}`;
  if (s.startsWith('ats:')) return `Found via its ${s.slice(4)[0].toUpperCase()}${s.slice(5)} job board`;
  if (s.startsWith('alert:')) return `Found via a ${s.slice(6)[0].toUpperCase()}${s.slice(7)} job alert`;
  if (s === 'hn') return 'Found via Hacker News "Who is hiring"';
  if (s === 'remotive' || s === 'remoteok' || s.startsWith('remote')) return 'Found via a remote job board';
  if (s === 'web_search') return 'Found via a job board in web search results';
  if (s === 'manual') return 'Added by you';
  return s ? `Found via ${s}` : 'Source unknown';
}

/**
 * row: { stage, last_error, attempts, needs_review, email_status, sent_at, followup_status, busy,
 *        contact_kind, checker_passed, rules_passed }
 */
export function displayStatus(row, { now = Date.now(), followupDays = 6 } = {}) {
  const s = row.stage;
  const working = { found: 'Researching', researched: 'Finding contact', contact_found: 'Writing email' };
  if (row.busy && working[s]) return { key: 'working', label: working[s], tone: 'progress', icon: 'spinner', detail: 'Working on it now' };
  if (row.last_error && row.attempts > 0 && ['found', 'researched', 'contact_found'].includes(s)) {
    return { key: 'error', label: 'Error', tone: 'bad', icon: 'alert', detail: plainError(row.last_error), retry: true };
  }
  switch (s) {
    case 'domain_unverified':
      return { key: 'needs_website', label: 'Couldn\'t find a website', tone: 'warn', icon: 'globe', detail: `${sourceLabel(row.source, row.funding_publisher)}. Its website could not be found automatically; pick or type it so it can be researched.` };
    case 'found': return { key: 'queued', label: 'Waiting to be checked', tone: 'neutral', icon: 'clock', detail: 'The next run checks if it fits you, then researches it' };
    case 'researched': return { key: 'researched', label: 'Researched', tone: 'neutral', icon: 'search', detail: 'Looking for an email address next' };
    case 'contact_found': return { key: 'contact', label: 'Email address found', tone: 'neutral', icon: 'user', detail: 'The email is written next' };
    case 'no_contact': return { key: 'no_contact', label: 'No email address found', tone: 'muted', icon: 'minus', detail: 'No public hiring address. Apply on their careers page.' };
    case 'email_ready': {
      const why = [];
      if (row.checker_passed === false) why.push('the fact checker flagged a claim');
      if (row.rules_passed === false) why.push('a writing rule failed');
      if (row.contact_kind === 'seen_in_search') why.push('the address was only seen in a search result');
      if (row.needs_review || why.length) {
        return { key: 'check', label: 'Needs your check', tone: 'warn', icon: 'eye', detail: why.length ? `Check before sending: ${why.join('; ')}.` : 'Check before sending.' };
      }
      return { key: 'ready', label: 'Ready for review', tone: 'accent', icon: 'mail', detail: 'Read it, then press Send (or create a Gmail draft)' };
    }
    case 'drafted': return { key: 'drafted', label: 'Draft saved in Gmail', tone: 'progress', icon: 'inbox', detail: 'Press Send on the review screen, or send the draft from Gmail' };
    case 'sent': {
      if (row.followup_status === 'ready') return { key: 'followup', label: 'Follow-up ready', tone: 'accent', icon: 'reply', detail: 'No reply yet. A short follow-up is ready to review.' };
      if (row.followup_status === 'drafted') return { key: 'followup_drafted', label: 'Follow-up in Gmail', tone: 'progress', icon: 'inbox', detail: 'Follow-up draft is in Gmail' };
      const n = daysSince(row.sent_at, now);
      const left = n == null ? null : Math.max(0, followupDays - n);
      return { key: 'waiting', label: n == null ? 'Sent' : `Waiting for reply (${n} day${n === 1 ? '' : 's'})`, tone: 'neutral', icon: 'send', detail: left ? `Follow-up in ${left} day${left === 1 ? '' : 's'} if no reply` : 'Follow-up due' };
    }
    case 'replied': return { key: 'replied', label: 'Replied', tone: 'good', icon: 'reply', detail: 'They wrote back. Read the reply in Gmail.' };
    case 'interview': return { key: 'interview', label: 'Interview', tone: 'good', icon: 'star', detail: 'Interview in progress' };
    case 'rejected': return { key: 'rejected', label: 'Rejected', tone: 'muted', icon: 'x', detail: 'Closed' };
    case 'skipped': {
      if (row.skip_by === 'duplicate check') return { key: 'skipped', label: 'Already emailed', tone: 'muted', icon: 'skip', detail: row.skip_reason || 'Already emailed under another name or address' };
      if (row.skipped_by_icp) return { key: 'skipped', label: 'Not a fit', tone: 'muted', icon: 'skip', detail: shortReason(row.icp_skip_reason) || 'Below your fit score' };
      if (row.skip_by && row.skip_by !== 'kartik') return { key: 'skipped', label: 'Not a fit', tone: 'muted', icon: 'skip', detail: shortReason(row.skip_reason) || 'Skipped automatically' };
      return { key: 'skipped', label: 'Not a fit', tone: 'muted', icon: 'skip', detail: 'You marked it as not a fit' };
    }
    case 'suppressed': return { key: 'suppressed', label: 'Do not contact', tone: 'muted', icon: 'ban', detail: 'On the suppression list' };
    default: return { key: s, label: s, tone: 'neutral', icon: 'dot', detail: '' };
  }
}

// Stage events -> a short timeline for the company page.
const STAGE_WORDS = {
  found: 'Found', domain_unverified: 'Needed a website', researched: 'Researched', contact_found: 'Email address found', no_contact: 'No email address found',
  email_ready: 'Email written', drafted: 'Draft saved in Gmail', sent: 'Sent by you', replied: 'They replied', interview: 'Interview',
  rejected: 'Rejected', skipped: 'Not a fit', suppressed: 'Added to do-not-contact',
};
const REPLY_KINDS_PLAIN = { interested: 'interested or a call invite', not_now: 'not now, keep in touch', question: 'a question or a request', task: 'a take-home or task', rejection: 'a rejection', auto_reply: 'an automatic reply', stop: 'asked to stop' };
const USD_INR = USD_TO_INR;
export function timeline(events) {
  const out = [];
  for (const e of [...events].sort((a, b) => new Date(a.created_at) - new Date(b.created_at))) {
    if (e.kind === 'discovered') out.push({ at: e.created_at, label: e.detail?.source === 'manual' ? 'Added by you' : 'Found', detail: e.detail?.source === 'manual' ? null : `via ${e.detail?.source || 'search'}` });
    else if (e.kind === 'stage') out.push({ at: e.created_at, label: STAGE_WORDS[e.detail?.stage] || e.detail?.stage, detail: e.detail?.by === 'kartik' && !/by you/.test(STAGE_WORDS[e.detail?.stage] || '') ? 'by you' : null });
    else if (e.kind === 'error') out.push({ at: e.created_at, label: 'Error', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'resume_tailored') out.push({ at: e.created_at, label: 'Resume tailored', detail: e.detail?.error ? `failed: ${e.detail.error}` : `${e.detail?.changes ?? 0} changes, ${e.detail?.pages ?? '?'} pages` });
    else if (e.kind === 'eml_exported') out.push({ at: e.created_at, label: 'Downloaded .eml', detail: null });
    else if (e.kind === 'followup_drafted') out.push({ at: e.created_at, label: 'Follow-up draft created', detail: null });
    else if (e.kind === 'domain_set') out.push({ at: e.created_at, label: 'Website set', detail: e.detail?.domain });
    else if (e.kind === 'send_requested') out.push({ at: e.created_at, label: 'Send pressed', detail: e.detail?.to || null });
    else if (e.kind === 'email_sent') out.push({ at: e.created_at, label: e.detail?.kind === 'followup' ? 'Follow-up sent from the dashboard' : e.detail?.kind === 'reply' ? 'Your answer was sent from the dashboard' : 'Sent from the dashboard', detail: e.detail?.to || null });
    else if (e.kind === 'send_error') out.push({ at: e.created_at, label: 'Send failed', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'bounced') out.push({ at: e.created_at, label: 'Bounced', detail: e.detail?.to || null, tone: 'bad' });
    else if (e.kind === 'review_cleared') out.push({ at: e.created_at, label: 'Marked as checked', detail: 'by you' });
    else if (e.kind === 'lead_after_contact') out.push({ at: e.created_at, label: 'Found again, already emailed', detail: e.detail?.note || null });
    else if (e.kind === 'email_freefix') out.push({ at: e.created_at, label: 'Fixed for free (code only)', detail: `${(e.detail?.changes || []).length + (e.detail?.resolved || []).length} change(s)` });
    else if (e.kind === 'email_autofix') out.push({ at: e.created_at, label: 'Rewritten with AI', detail: 'a fact problem was left after the free fix' });
    else if (e.kind === 'icp') out.push({ at: e.created_at, label: 'Fit check', detail: e.detail?.pass ? `fit score ${e.detail?.score ?? '?'} of 100, a fit` : `fit score ${e.detail?.score ?? '?'} of 100, not a fit` });
    else if (e.kind === 'icp_error') out.push({ at: e.created_at, label: 'Fit check failed', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'deep_research') out.push({ at: e.created_at, label: 'Deeper research started', detail: null });
    else if (e.kind === 'draft_error') out.push({ at: e.created_at, label: 'Could not save the Gmail draft', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'email_rechecked') out.push({ at: e.created_at, label: 'Facts checked again', detail: e.detail?.needs_review ? 'still needs a look' : 'all clear' });
    else if (e.kind === 'email_regenerate') out.push({ at: e.created_at, label: 'Email rewritten', detail: `attempt ${e.detail?.attempt ?? '?'}` });
    else if (e.kind === 'email_skipped_icp') out.push({ at: e.created_at, label: 'Email set aside: not a fit', detail: e.detail?.reason || null });
    else if (e.kind === 'fetch_error') out.push({ at: e.created_at, label: 'A page would not load', detail: e.detail?.url || null });
    else if (e.kind === 'robots_blocked') out.push({ at: e.created_at, label: 'A page asked not to be read', detail: e.detail?.url || null });
    else if (e.kind === 'followup_sent') out.push({ at: e.created_at, label: 'Follow-up sent from the dashboard', detail: null });
    else if (e.kind === 'founders_error') out.push({ at: e.created_at, label: 'Could not look up the founders', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'renamed') out.push({ at: e.created_at, label: 'Name cleaned up', detail: e.detail?.from && e.detail?.to ? `"${e.detail.from}" to "${e.detail.to}"` : null });
    else if (e.kind === 'resume_choice') out.push({ at: e.created_at, label: e.detail?.tailored ? 'Chose the tailored resume' : 'Chose the base resume', detail: 'by you' });
    else if (e.kind === 'resume_error') out.push({ at: e.created_at, label: 'Resume could not be tailored', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'resume_rebuilt') out.push({ at: e.created_at, label: 'Resume rebuilt', detail: null });
    else if (e.kind === 'source_pass') out.push({ at: e.created_at, label: 'Checked a job source', detail: `${e.detail?.source || 'source'}: ${e.detail?.posts ?? 0} posts` });
    else if (e.kind === 'website_search') out.push({ at: e.created_at, label: e.detail?.found ? 'Website found' : 'Website not found', detail: e.detail?.found || null });
    else if (e.kind === 'suppressed') out.push({ at: e.created_at, label: 'Put on the do-not-contact list', detail: e.detail?.reason || null });
    else if (e.kind === 'contact_unverified') out.push({ at: e.created_at, label: 'Contact seen in search', detail: null });
    else if (e.kind === 'contact_rejected') out.push({ at: e.created_at, label: 'Contact rejected', detail: e.detail?.reason || null });
    else if (e.kind === 'send_cancelled') out.push({ at: e.created_at, label: 'Send cancelled', detail: 'by you' });
    else if (e.kind === 'sending_paused') out.push({ at: e.created_at, label: 'Sending paused', detail: e.detail?.reason || null, tone: 'bad' });
    else if (e.kind === 'sending_resumed') out.push({ at: e.created_at, label: 'Sending resumed', detail: null });
    else if (e.kind === 'mock_send') out.push({ at: e.created_at, label: 'Sent (demo)', detail: null });
    else if (e.kind === 'mock_reply') out.push({ at: e.created_at, label: 'Reply (demo)', detail: null });
    else if (e.kind === 'email_ready') out.push({ at: e.created_at, label: 'Marked ready to send', detail: 'by you' });
    else if (e.kind === 'reply_received') out.push({ at: e.created_at, label: 'They replied', detail: e.detail?.from || null });
    else if (e.kind === 'reply_drafted') out.push({ at: e.created_at, label: e.detail?.by === 'kartik' ? 'Your answer saved as the draft' : 'Answer drafted for you', detail: [REPLY_KINDS_PLAIN[e.detail?.kind], e.detail?.fill_in ? `${e.detail.fill_in} part(s) to fill in` : null, e.detail?.cost_usd != null ? `cost ₹${(e.detail.cost_usd * USD_INR).toFixed(2)}` : null].filter(Boolean).join(', ') || null });
    else if (e.kind === 'reply_no_draft') out.push({ at: e.created_at, label: 'No reply needed', detail: [e.detail?.reason, e.detail?.cost_usd != null ? `cost ₹${(e.detail.cost_usd * USD_INR).toFixed(2)}` : null].filter(Boolean).join(', ') || null });
    else if (e.kind === 'reply_closed') out.push({ at: e.created_at, label: e.detail?.state === 'answered_in_gmail' ? 'You answered in Gmail' : 'They wrote again', detail: e.detail?.reason || null });
    else if (e.kind === 'reply_error') out.push({ at: e.created_at, label: 'Could not draft an answer', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'send_held') out.push({ at: e.created_at, label: 'Send held', detail: e.detail?.reason || null, tone: 'bad' });
  }
  return out;
}
