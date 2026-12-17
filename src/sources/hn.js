// Hacker News "Ask HN: Who is hiring?" via the public Algolia API. Used for remote roles open to India.
import { decodeEntities, htmlToText } from '../lib/html.js';
import { isPlatformHost } from '../lib/domain.js';

const BASE = 'https://hn.algolia.com/api/v1';

export async function latestHiringThread(http) {
  const j = await http.getJson(`${BASE}/search_by_date?tags=story,author_whoishiring&hitsPerPage=6`);
  return (j.hits || []).find((h) => /who is hiring/i.test(h.title)) || null;
}

// Top-level comments follow "Company | Role | Location | ... | URL". Returns candidate posts.
export function parseHiringComment(hit, storyId) {
  const html = String(hit.comment_text || '');
  const firstLine = htmlToText(html.split(/<p>/i)[0]);
  if (!firstLine.includes('|')) return null;
  const segs = firstLine.split('|').map((s) => s.trim()).filter(Boolean);
  const company = segs[0].replace(/\(.*?\)/g, '').trim();
  if (!company || company.length > 60) return null;
  const title = segs.find((s) => /engineer|developer|sde|swe|full[- ]?stack|back[- ]?end/i.test(s)) || null;
  const location = segs.filter((s) => /remote|onsite|on-site|hybrid|india|bengaluru|bangalore|delhi|gurgaon|gurugram|noida|anywhere|worldwide|global/i.test(s)).join(', ');
  const links = [...html.matchAll(/href="([^"]+)"/gi)].map((m) => decodeEntities(m[1]));
  const website = links.find((u) => !isPlatformHost(u)) || null;
  return {
    company,
    title,
    location,
    website,
    url: `https://news.ycombinator.com/item?id=${hit.objectID}`,
    description: htmlToText(html),
    postedAt: hit.created_at,
    storyId,
  };
}

export async function fetchHnPosts(http) {
  const story = await latestHiringThread(http);
  if (!story) return [];
  const j = await http.getJson(`${BASE}/search?tags=comment,story_${story.objectID}&hitsPerPage=1000`);
  return (j.hits || [])
    .filter((h) => String(h.parent_id) === String(story.objectID))
    .map((h) => parseHiringComment(h, story.objectID))
    .filter((p) => p && p.title && /remote/i.test(p.location) && /india|anywhere|worldwide|global|apac|asia/i.test(`${p.location} ${p.description.slice(0, 600)}`));
}
