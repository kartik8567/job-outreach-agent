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
      return { key: 'needs_website', label: 'Website needed', tone: 'warn', icon: 'globe', detail: `${sourceLabel(row.source, row.funding_publisher)}. Its website could not be found automatically; set it so it can be researched.` };
    case 'found': return { key: 'queued', label: 'Queued', tone: 'neutral', icon: 'clock', detail: 'Waiting for the next run to research it' };
    case 'researched': return { key: 'researched', label: 'Researched', tone: 'neutral', icon: 'search', detail: 'Contact search is next' };
    case 'contact_found': return { key: 'contact', label: 'Contact found', tone: 'neutral', icon: 'user', detail: 'Email writing is next' };
    case 'no_contact': return { key: 'no_contact', label: 'No public contact', tone: 'muted', icon: 'minus', detail: 'No public hiring address. Apply on their careers page.' };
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
    case 'drafted': return { key: 'drafted', label: 'Draft in Gmail', tone: 'progress', icon: 'inbox', detail: 'Press Send on the review screen, or send the draft from Gmail' };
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
    case 'skipped': return { key: 'skipped', label: 'Skipped', tone: 'muted', icon: 'skip', detail: row.skipped_by_icp ? `Skipped automatically: ${row.icp_skip_reason || 'below the ICP threshold'}` : 'You skipped this company' };
    case 'suppressed': return { key: 'suppressed', label: 'Do not contact', tone: 'muted', icon: 'ban', detail: 'On the suppression list' };
    default: return { key: s, label: s, tone: 'neutral', icon: 'dot', detail: '' };
  }
}

// Stage events -> a short timeline for the company page.
const STAGE_WORDS = {
  found: 'Found', domain_unverified: 'Needed a website', researched: 'Researched', contact_found: 'Contact found', no_contact: 'No public contact',
  email_ready: 'Email written', drafted: 'Draft created in Gmail', sent: 'Sent by you', replied: 'They replied', interview: 'Interview',
  rejected: 'Rejected', skipped: 'Skipped', suppressed: 'Added to do-not-contact',
};
export function timeline(events) {
  const out = [];
  for (const e of [...events].sort((a, b) => new Date(a.created_at) - new Date(b.created_at))) {
    if (e.kind === 'discovered') out.push({ at: e.created_at, label: 'Found', detail: `via ${e.detail?.source || 'search'}` });
    else if (e.kind === 'stage') out.push({ at: e.created_at, label: STAGE_WORDS[e.detail?.stage] || e.detail?.stage, detail: e.detail?.by === 'kartik' ? 'by you' : null });
    else if (e.kind === 'error') out.push({ at: e.created_at, label: 'Error', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'resume_tailored') out.push({ at: e.created_at, label: 'Resume tailored', detail: e.detail?.error ? `failed: ${e.detail.error}` : `${e.detail?.changes ?? 0} changes, ${e.detail?.pages ?? '?'} pages` });
    else if (e.kind === 'eml_exported') out.push({ at: e.created_at, label: 'Downloaded .eml', detail: null });
    else if (e.kind === 'followup_drafted') out.push({ at: e.created_at, label: 'Follow-up draft created', detail: null });
    else if (e.kind === 'domain_set') out.push({ at: e.created_at, label: 'Website set', detail: e.detail?.domain });
    else if (e.kind === 'send_requested') out.push({ at: e.created_at, label: 'Send pressed', detail: e.detail?.to || null });
    else if (e.kind === 'email_sent') out.push({ at: e.created_at, label: e.detail?.kind === 'followup' ? 'Follow-up sent from the dashboard' : 'Sent from the dashboard', detail: e.detail?.to || null });
    else if (e.kind === 'send_error') out.push({ at: e.created_at, label: 'Send failed', detail: plainError(e.detail?.error), tone: 'bad' });
    else if (e.kind === 'bounced') out.push({ at: e.created_at, label: 'Bounced', detail: e.detail?.to || null, tone: 'bad' });
    else if (e.kind === 'review_cleared') out.push({ at: e.created_at, label: 'Marked as checked', detail: 'by you' });
    else if (e.kind === 'lead_after_contact') out.push({ at: e.created_at, label: 'Found again, already emailed', detail: e.detail?.note || null });
    else if (e.kind === 'email_freefix') out.push({ at: e.created_at, label: 'Fixed for free (code only)', detail: `${(e.detail?.changes || []).length + (e.detail?.resolved || []).length} change(s)` });
    else if (e.kind === 'email_autofix') out.push({ at: e.created_at, label: 'Rewritten with AI', detail: 'a fact problem was left after the free fix' });
    else if (e.kind === 'send_held') out.push({ at: e.created_at, label: 'Send held', detail: e.detail?.reason || null, tone: 'bad' });
  }
  return out;
}
