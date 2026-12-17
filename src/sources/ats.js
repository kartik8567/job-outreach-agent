// Public ATS job-board JSON endpoints (no auth, documented for job boards):
//   Greenhouse:      https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
//   Lever:           https://api.lever.co/v0/postings/{token}?mode=json
//   Ashby:           https://api.ashbyhq.com/posting-api/job-board/{token}
//   SmartRecruiters: https://api.smartrecruiters.com/v1/companies/{token}/postings
//   Workable:        https://apply.workable.com/api/v1/widget/accounts/{token}
//   Recruitee:       https://{token}.recruitee.com/api/offers/
import { htmlToText } from '../lib/html.js';

export const atsUrl = {
  greenhouse: (t) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs?content=true`,
  lever: (t) => `https://api.lever.co/v0/postings/${encodeURIComponent(t)}?mode=json`,
  ashby: (t) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(t)}`,
  smartrecruiters: (t) => `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(t)}/postings?limit=100`,
  workable: (t) => `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(t)}`,
  recruitee: (t) => `https://${encodeURIComponent(t)}.recruitee.com/api/offers/`,
};

// Normalises one board's JSON into [{ title, location, url, description, postedAt, isRemote, country, employmentType }]
export function parseBoard(ats, json, token = '') {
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
      employmentType: j.categories?.commitment || null,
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
      employmentType: j.employmentType || null,
    }));
  }
  if (ats === 'smartrecruiters') {
    // The list endpoint has no description; title, location, date and type are enough to match on.
    return (json.content || []).map((j) => {
      const country = String(j.location?.country || '').toUpperCase() || null;
      return {
        title: j.name,
        location: [j.location?.city, country === 'IN' ? 'India' : country, j.location?.remote ? 'Remote' : ''].filter(Boolean).join(', '),
        url: `https://jobs.smartrecruiters.com/${encodeURIComponent(j.company?.identifier || token)}/${j.id}`,
        description: [j.function?.label, j.experienceLevel?.label, j.typeOfEmployment?.label].filter(Boolean).join('. '),
        postedAt: j.releasedDate || null,
        isRemote: !!j.location?.remote,
        country,
        employmentType: j.typeOfEmployment?.label || null,
      };
    });
  }
  if (ats === 'workable') {
    return (json.jobs || []).map((j) => ({
      title: j.title,
      location: [j.city, j.state, j.country, j.telecommuting ? 'Remote' : ''].filter(Boolean).join(', '),
      url: j.url || j.shortlink || j.application_url,
      description: htmlToText(j.description || ''),
      postedAt: j.published_on || j.created_at || null,
      isRemote: !!j.telecommuting,
      country: j.country_code || null,
      employmentType: j.employment_type || null,
    }));
  }
  if (ats === 'recruitee') {
    return (json.offers || []).filter((j) => !j.status || j.status === 'published').map((j) => ({
      title: j.title,
      location: [j.location || j.city, j.country, j.remote ? 'Remote' : ''].filter(Boolean).join(', '),
      url: j.careers_url || j.url,
      description: htmlToText(`${j.description || ''}\n${j.requirements || ''}`),
      postedAt: j.published_at || j.created_at || null,
      isRemote: !!j.remote,
      country: j.country_code || null,
      employmentType: j.employment_type_code || null,
    }));
  }
  throw new Error(`Unknown ATS: ${ats}`);
}

export async function fetchBoard(http, { ats, token }) {
  if (!atsUrl[ats]) throw new Error(`Unknown ATS: ${ats}`);
  return parseBoard(ats, await http.getJson(atsUrl[ats](token)), token);
}
