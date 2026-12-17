// Public ATS job-board JSON endpoints (no auth, documented for job boards):
//   Greenhouse: https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
//   Lever:      https://api.lever.co/v0/postings/{token}?mode=json
//   Ashby:      https://api.ashbyhq.com/posting-api/job-board/{token}
import { htmlToText } from '../lib/html.js';

export const atsUrl = {
  greenhouse: (t) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs?content=true`,
  lever: (t) => `https://api.lever.co/v0/postings/${encodeURIComponent(t)}?mode=json`,
  ashby: (t) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(t)}`,
};

// Normalises one board into [{ title, location, url, description, postedAt, isRemote, country }]
export async function fetchBoard(http, { ats, token }) {
  const json = await http.getJson(atsUrl[ats](token));
  if (ats === 'greenhouse') {
    return (json.jobs || []).map((j) => ({
      title: j.title,
      location: j.location?.name || '',
      url: j.absolute_url,
      description: htmlToText(j.content || ''),
      postedAt: j.first_published || j.updated_at || null,
    }));
  }
  if (ats === 'lever') {
    return (Array.isArray(json) ? json : []).map((j) => ({
      title: j.text,
      location: [j.categories?.location, ...(j.categories?.allLocations || []), j.workplaceType === 'remote' ? 'Remote' : '', j.country || '']
        .filter(Boolean).join(', '),
      url: j.hostedUrl,
      description: [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}: ${htmlToText(l.content)}`), j.additionalPlain].filter(Boolean).join('\n'),
      postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : null,
      isRemote: j.workplaceType === 'remote',
      country: j.country || null,
    }));
  }
  if (ats === 'ashby') {
    return (json.jobs || []).filter((j) => j.isListed !== false).map((j) => ({
      title: j.title,
      location: [j.location, ...(j.secondaryLocations || []).map((s) => s.location), j.isRemote ? 'Remote' : '', j.address?.postalAddress?.addressCountry || '']
        .filter(Boolean).join(', '),
      url: j.jobUrl,
      description: j.descriptionPlain || htmlToText(j.descriptionHtml || ''),
      postedAt: j.publishedAt || null,
      isRemote: !!j.isRemote,
      country: j.address?.postalAddress?.addressCountry || null,
    }));
  }
  throw new Error(`Unknown ATS: ${ats}`);
}
