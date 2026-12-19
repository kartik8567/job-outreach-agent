// Events -> short plain sentences for the live feed on Today ("Wrote an email to Vouch, ready for you").
// Kinds that mean nothing to Kartik (fetch notes, research notes, re-checks) return null and are left out.
import { plainError, shortReason } from './status.js';

export { shortReason };

const fundingSource = (src) => (String(src || '').startsWith('funding:') ? String(src).slice(8) : null);

export function feedSentence(e) {
  const d = e.detail || {};
  const name = e.name || 'A company';
  switch (e.kind) {
    case 'discovered': {
      if (d.domain === 'unverified') return { text: `Found ${name}, still looking for its website`, tone: 'neutral' };
      const pub = fundingSource(d.source);
      if (pub || d.track === 'funded') return { text: `Found ${name} in funding news${pub ? ` (${pub})` : ''}`, tone: 'neutral' };
      return { text: `Found ${name} through a job post`, tone: 'neutral' };
    }
    case 'icp':
      if (d.pass) return { text: `${name} looks like a good fit (score ${d.score}), it will be researched`, tone: 'good' };
      return { text: `Not a fit: ${name} (${shortReason(d.skip) || `fit score ${d.score} of 100`})`, tone: 'muted' };
    case 'stage':
      switch (d.stage) {
        case 'researched': return { text: `Researched ${name}, looking for an email address`, tone: 'progress' };
        case 'contact_found': return { text: `Found an email address for ${name}, writing the email`, tone: 'progress' };
        case 'no_contact': return { text: `No email address found for ${name}`, tone: 'muted' };
        case 'email_ready': return { text: `Wrote an email to ${name}, ready for you`, tone: 'good' };
        case 'skipped':
          if (d.by === 'icp') return null; // the "icp" event already said why
          if (d.by === 'duplicate check') return { text: `${name} was already emailed, so it was left alone`, tone: 'muted' };
          if (d.by === 'kartik') return { text: `You marked ${name} as not a fit`, tone: 'muted' };
          if (d.by === 'name cleanup') return { text: `Removed "${name}" from the list: not a real company name`, tone: 'muted' };
          return { text: `Not a fit: ${name}${d.reason ? ` (${shortReason(d.reason)})` : ''}`, tone: 'muted' };
        case 'sent': return d.sent_at ? { text: `Your email to ${name} was sent from Gmail`, tone: 'good' } : null;
        case 'replied': return { text: `${name} replied`, tone: 'good' };
        default: return null;
      }
    case 'domain_set': return { text: `Found ${name}'s website: ${d.domain}`, tone: 'neutral' };
    case 'website_search': return d.found ? null : { text: `Couldn't find ${name}'s website`, tone: 'muted' };
    case 'error': return { text: `Problem with ${name}: ${plainError(d.error)}`, tone: 'bad' };
    case 'resume_tailored': return d.error ? null : { text: `Tailored your resume for ${name}`, tone: 'neutral' };
    case 'lead_after_contact': return { text: `${name} came up again; you already emailed them, so nothing new was written`, tone: 'muted' };
    case 'send_requested': return { text: `You pressed Send for ${name}`, tone: 'neutral' };
    case 'email_sent': return { text: `Sent your email to ${name}${d.to ? ` (${d.to})` : ''}`, tone: 'good' };
    case 'send_error': return { text: `Sending to ${name} failed: ${plainError(d.error)}`, tone: 'bad' };
    case 'send_held': return { text: `Held the email to ${name}: ${d.reason || 'a send rule failed'}`, tone: 'bad' };
    case 'followup_drafted': return { text: `Prepared a follow-up for ${name}`, tone: 'neutral' };
    case 'bounced': return { text: `The email to ${name} bounced`, tone: 'bad' };
    default: return null;
  }
}
