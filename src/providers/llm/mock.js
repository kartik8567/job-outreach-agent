// Mock LLM: deterministic, offline stand-in for every task. Used by tests and MOCK_MODE.
// It only reads the structured `input` each task passes, never the network.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { techIn, numbersIn, norm, sentences, isFirstPerson, wordCount } from '../../pipeline/rules.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.resolve(here, '../../../fixtures/mock-llm.json');

const STOP = new Set('the a an and or of to in for on at with from by is are was were it its this that their they them you your we our i my me as be been has have had will would can could about into over more than also just very'.split(' '));
const words = (s) => norm(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w));
function overlap(a, b) {
  const A = new Set(words(a));
  if (!A.size) return 0;
  const B = new Set(words(b));
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / A.size;
}
const lcFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const firstSentence = (s) => sentences(s)[0] || s;
// Representative token counts so the demo's cost panel shows realistic (simulated) numbers.
const TYPICAL = {
  discover_search: [12000, 1500, 3, 0], discover_structure: [2500, 900, 0, 0],
  research_notes: [38000, 1800, 3, 4], research_structure: [6000, 1400, 0, 0],
  write_email: [5000, 900, 0, 0], alert_extract: [3000, 400, 0, 0], check_email: [4500, 700, 0, 0], write_followup: [1500, 250, 0, 0],
};
// Searches and fetches never exceed what the request's tools allow (none when the tool is absent), like the real API.
const usage = (task, tools = []) => {
  const [i, o, s, f] = TYPICAL[task] || [0, 0, 0, 0];
  const cap = (name) => tools.find((t) => t.name === name)?.max_uses ?? 0;
  const searches = Math.min(s, cap('web_search'));
  const fetches = Math.min(f, cap('web_fetch'));
  return { input_tokens: i, output_tokens: o, cache_read_input_tokens: 0, web_searches: searches, web_fetches: fetches };
};

export function createMockLlm() {
  const fx = JSON.parse(fs.readFileSync(FIX, 'utf8'));
  const calls = [];

  const tasks = {
    discover_search() {
      const jobs = fx.discover_jobs;
      return {
        text: jobs.map((j) => `${j.company} (${j.website}) - ${j.title}, ${j.location}. ${j.url}. ${j.why}`).join('\n'),
        sources: jobs.map((j) => ({ url: j.url, title: j.title, kind: 'search' })),
      };
    },
    // Fallback alert parser: lines like 'Backend Developer at Acme (Noida)' paired with the email's job links in order.
    alert_extract({ input }) {
      const rows = [...String(input.text).matchAll(/^(.+?) at (.+?) \((.+?)\)\s*$/gm)];
      return { json: { jobs: rows.slice(0, input.links.length).map((m, i) => ({ title: m[1].trim(), company: m[2].trim(), location: m[3].trim(), posted: null, url: input.links[i] })) } };
    },
    discover_structure() {
      return { json: { jobs: fx.discover_jobs } };
    },
    research_notes({ input, tools = [] }) {
      // Extra facts come from search results, or (without search) only from pages on the company's own domain.
      const hasSearch = tools.some((t) => t.name === 'web_search');
      const hasFetch = tools.some((t) => t.name === 'web_fetch');
      const own = (u) => { try { return new URL(u).hostname.endsWith(input.company.domain); } catch { return false; } };
      const extra = (fx.research_extra[input.company.domain] || []).filter((e) => hasSearch || (hasFetch && own(e.url)));
      const lines = [
        ...input.pages.map((p) => `${p.title || p.url}: ${firstSentence(p.text)} (source: ${p.url})`),
        ...extra.map((e) => `${e.date || ''} ${e.text} (source: ${e.url})`),
      ];
      return { text: lines.join('\n'), sources: extra.map((e) => ({ url: e.url, title: e.text.slice(0, 60), kind: hasSearch ? 'search' : 'fetch' })) };
    },
    research_structure({ input }) {
      const { company, pages, jobPosts, profileItems } = input;
      // Only facts that made it into the notes (a free-mode run has no search results to draw on).
      const extra = (fx.research_extra[company.domain] || []).filter((e) => input.notes == null || input.notes.includes(e.url));
      const about = pages.find((p) => /about/.test(p.url)) || pages[0];
      const aboutSents = sentences(about?.text || '').filter((x) => x.split(' ').length >= 5);
      const stackSrc = jobPosts[0] || null;
      const stack = stackSrc ? techIn(stackSrc.description || stackSrc.title).map((name) => ({ name, source_url: stackSrc.url })) : [];
      // Hooks: resume items that share technology with the company's stack, else the strongest backend items.
      const stackNames = new Set(stack.map((s) => s.name));
      const scored = profileItems.filter((it) => it.id.startsWith('exp'))
        .map((it) => ({ it, score: techIn(`${it.where} ${it.text}`).filter((t) => stackNames.has(t)).length + (/(pipeline|api|backend|webhook|queue)/i.test(it.text) ? 0.5 : 0) + (numbersIn(it.text).length ? 1 : 0) }))
        .sort((a, b) => b.score - a.score);
      const recent = extra.filter((e) => e.kind !== 'person').map((e) => ({ text: e.text, date: e.date || null, source_url: e.url }));
      // Track B: the funding round from the article is the newest fact.
      const f = company.funding;
      if (f?.url) recent.unshift({ text: `${company.name} raised ${f.amount ? `${f.amount} ` : ''}in a ${f.round || 'funding'} round${f.investors ? ` led by ${f.investors}` : ''}`, date: f.date || null, source_url: f.url });
      const hooks = scored.slice(0, 2).map(({ it }, i) => {
        const f = recent[i] || recent[0] || { text: aboutSents[0], source_url: about?.url };
        return { hook: `${company.name}: ${f.text} relates to: ${it.text.slice(0, 90)}`, company_fact: f.text, source_url: f.source_url, resume_item_id: it.id };
      });
      const careers = pages.find((p) => /career|jobs/.test(p.url));
      return {
        json: {
          what_they_build: { text: aboutSents[0] || `${company.name} builds software`, source_url: about?.url || company.website },
          who_for: { text: aboutSents[1] || aboutSents[0] || '', source_url: about?.url || company.website },
          recent,
          tech_stack: stack,
          hooks,
          linkedin_url: fx.linkedin[company.domain] || null,
          github_url: null,
          careers_url: careers?.url || null,
          contacts: [],
          people: extra.filter((e) => e.kind === 'person').map((e) => ({ name: e.name, role: e.role, source_url: e.url })),
        },
      };
    },
    write_email({ input }) {
      const { company, brief, items, jobPost, contact, role, track } = input;
      const first = contact?.name ? contact.name.split(' ')[0] : null;
      const recent = brief.recent[0];
      const r = recent ? lcFirst(recent.text.replace(/\.$/, '')) : lcFirst(brief.what_they_build.text.replace(/\.$/, ''));
      const what = lcFirst(brief.what_they_build.text.replace(/\.$/, ''));
      const [a, b] = items;
      const intro = `I saw that ${company.name} ${r}, and I spent some time on your site reading how it works. It is the kind of product I like working on: ${what.replace(new RegExp(`^${company.name} (builds|is building|makes|runs|helps)\\s`, 'i'), '')}.`;
      const p2a = a.employer ? `At ${a.employer} I ${lcFirst(firstSentence(a.text)).replace(/\.$/, '')}.` : `One project I built: ${lcFirst(firstSentence(a.text)).replace(/\.$/, '')}.`;
      const p2b = b ? ` I also ${lcFirst(firstSentence(b.text)).replace(/\.$/, '')}.` : '';
      const tie = ' Both taught me to care about clean data, retries and the small details users notice.';
      const roleText = jobPost ? `the ${jobPost.title} role` : `a ${role} role`;
      const ask = track === 'funded'
        ? `Congratulations on the round. I would really like to join your engineering team as you grow it, as a ${role}. Could we do a 15-minute call? My resume is attached.`
        : `I would really like to join your engineering team for ${roleText}. Could we do a 15-minute call, or could you consider me for the opening? My resume is attached.`;
      let body = `Hi ${first || `${company.name} team`},\n\n${intro}\n\n${p2a}${p2b}${tie}\n\n${ask}\n\nThanks,`;
      if (wordCount(body) > 168 && b) body = body.replace(p2b, '');
      const launched = recent?.text.match(/(?:launched|shipped|released|opened|announced|started) ([^,.]+?)(?: for | to | on |[,.]|$)/);
      const product = launched && /^[A-Z]/.test(launched[1]) ? launched[1].split(' ').slice(0, 4).join(' ') : company.name;
      const t = jobPost?.title || role || '';
      const roleLabel = /python/i.test(t) ? 'Python developer' : /full.?stack/i.test(t) ? 'Full-stack developer' : /node/i.test(t) ? 'Backend developer (Node.js)' : /backend/i.test(t) ? 'Backend developer' : 'Software engineer';
      return {
        json: {
          subject: `${roleLabel} – Kartik, re: ${product}`.slice(0, 85),
          body,
          company_claims: [
            ...(recent ? [{ claim: recent.text, source_url: recent.source_url }] : []),
            { claim: brief.what_they_build.text, source_url: brief.what_they_build.source_url },
          ],
          resume_item_ids: items.map((i) => i.id),
        },
      };
    },
    write_followup({ input }) {
      const first = input.contact?.name ? input.contact.name.split(' ')[0] : `${input.company.name} team`;
      return {
        json: {
          body: `Hi ${first},\n\nI wrote last week about joining the engineering team at ${input.company.name} and wanted to follow up once in case it got buried. I would still love a 15-minute call, or to be considered for the role. If the timing is not right, no worries at all and thanks for reading.\n\nThanks,`,
        },
      };
    },
    check_email({ input }) {
      const { body, brief, profileTexts } = input;
      const facts = [brief.what_they_build, brief.who_for, ...brief.recent, ...brief.tech_stack.map((t) => ({ text: t.name, source_url: t.source_url }))];
      const claims = [];
      for (const s of sentences(body.split('\n').filter((l) => !/^(hi|hello|thanks)\b/i.test(l.trim())).join(' '))) {
        if (/15-minute call|resume is attached|join your|consider me|kind of product i like/i.test(s)) continue;
        // A self-assessment, listed the way a sloppy checker might (unsupported); code must not let it flag the email.
        if (/taught me to care/i.test(s)) {
          claims.push({ claim: s, kind: 'opinion', about: 'candidate', source_url: null, evidence: null, supported: false, note: 'self-assessment, not in the resume' });
          continue;
        }
        if (isFirstPerson(s) && !/\b(you|your|saw that|read)\b/i.test(s)) {
          let best = { score: 0, text: null };
          for (const t of profileTexts) { const sc = overlap(s, t); if (sc > best.score) best = { score: sc, text: t }; }
          const nums = numbersIn(s).filter((n) => n !== '15');
          const allNums = new Set(numbersIn(profileTexts.join(' ')));
          const numsOk = nums.every((n) => allNums.has(n));
          claims.push({ claim: s, kind: 'fact', about: 'candidate', source_url: null, evidence: best.score >= 0.5 ? best.text : null, supported: best.score >= 0.5 && numsOk, note: null });
        } else {
          let best = { score: 0, f: null };
          for (const f of facts) { const sc = overlap(f.text, s); if (sc > best.score) best = { score: sc, f }; }
          claims.push({ claim: s, kind: 'fact', about: 'company', source_url: best.score >= 0.35 ? best.f.source_url : null, evidence: null, supported: best.score >= 0.35, note: null });
        }
      }
      return { json: { claims } };
    },
  };

  return {
    name: 'mock',
    calls,
    async run(task, opts) {
      calls.push({ task, model: opts.model, tools: opts.tools || [], maxTokens: opts.maxTokens });
      const fn = tasks[task];
      if (!fn) throw new Error(`Mock LLM has no task ${task}`);
      const out = fn(opts);
      return { text: out.text ?? JSON.stringify(out.json), json: out.json ?? null, sources: out.sources ?? [], usage: usage(task, opts.tools), model: opts.model };
    },
  };
}
