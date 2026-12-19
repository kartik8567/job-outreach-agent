// Mock LLM: deterministic, offline stand-in for every task. Used by tests and MOCK_MODE.
// It only reads the structured `input` each task passes, never the network.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { techIn, numbersIn, norm, sentences, isFirstPerson, wordCount, repeatIssues, BODY_MAX_WORDS, BODY_MIN_WORDS } from '../../pipeline/rules.js';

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
  write_email: [5000, 900, 0, 0], find_website: [3000, 60, 1, 0], icp_classify: [900, 40, 0, 0], alert_extract: [3000, 400, 0, 0], check_email: [4500, 700, 0, 0], write_followup: [1500, 250, 0, 0],
  classify_reply: [900, 200, 0, 0], write_reply: [6500, 450, 0, 0],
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
    // One web search for a company's homepage: answers only from fixtures (mock_websites), else "none".
    find_website({ input }) {
      const url = (fx.mock_websites || {})[input.name];
      return { text: url || 'none', sources: url ? [{ url, title: input.name, kind: 'search' }] : [] };
    },
    // What kind of company a site describes, from its own words.
    icp_classify({ input }) {
      const t = `${input.title || ''} ${input.headline || ''} ${input.text || ''}`.toLowerCase();
      const kind = /staffing|recruitment agency|placement agency/.test(t) ? 'staffing'
        : /outsourcing|it services|development agency|hire developers/.test(t) ? 'it_services'
          : /coaching|training institute|placement guarantee/.test(t) ? 'training'
            : /software|saas|api|platform|app\b/.test(t) ? 'software_product'
              : /drone|battery|materials|hardware|semiconductor|reactor/.test(t) ? 'hardware' : 'unclear';
      return { json: { kind, reason: kind === 'unclear' ? 'The text does not say what it sells' : `The site describes ${kind.replace('_', ' ')}` } };
    },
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
    // Follows the writer's style rules the way a good model would: the given greeting, no funding, one or two
    // company details, one concrete resume item, the ask, 90-140 words, and an opening and subject unlike the recent ones.
    write_email({ input }) {
      const { company, brief, items, contact, track } = input;
      const greeting = input.greeting || (contact?.name ? `Hi ${contact.name.split(' ')[0]},` : `Hi ${company.name} team,`);
      const recent = brief.recent[0];
      const r = recent ? lcFirst(recent.text.replace(/\.$/, '')) : null;
      const what = lcFirst(brief.what_they_build.text.replace(/\.$/, '')).replace(new RegExp(`^${company.name}\\s+`, 'i'), '');
      const [a, b] = items;
      const openers = [
        r ? `${company.name} ${r}.` : `${company.name} ${what}.`,
        r ? `${company.name} recently ${r}, and that detail says a lot about the product.` : `${company.name} ${what}, and the details show.`,
        r ? `Seeing that ${company.name} ${r} was a nice surprise.` : `Seeing how ${company.name} ${what} was a nice surprise.`,
        `${company.name} ${what}.`,
        `What stood out to me is how ${company.name} ${what}.`,
      ];
      const opener = openers.find((o) => !repeatIssues({ subject: '', text: `${greeting}\n\n${o}` }, input.recent || [], [company.name]).length) || openers[0];
      // Hook, appreciation, problem -> his proof with its number, optional 30-day plan, the ask, optional P.S.
      const why = "That's hard to get right, and it shows.";
      const praise = ' Small details like that are why people stick with a product.';
      const p2a = a.employer ? `At ${a.employer} I ${lcFirst(firstSentence(a.text)).replace(/\.$/, '').replace(/^also /i, '')}.` : `I built something close: ${lcFirst(firstSentence(a.text)).replace(/\.$/, '')}.`;
      const p2b = b ? ` I also ${lcFirst(firstSentence(b.text)).replace(/\.$/, '')}.` : '';
      // The problem follows the angle chosen in code: a question to them, or a pattern teams like theirs usually hit.
      const lead = input.angle === 'gap'
        ? 'Do you already track when that changes between runs?'
        : 'Teams building this usually hit messy data and slow pipelines as usage grows.';
      const plan = input.plan ? '\n\nIn my first 30 days I\'d pick one slow or manual step and turn it into a clean, tested service.' : '';
      const ask = `I'd love to be part of the team. Could we do a 15-minute call this week? My resume is attached.`;
      const ps = !input.ps ? '' : input.plan ? '\nP.S. Happy to sketch that first piece before we talk.' : '\nP.S. I have one small idea for that flow and would love to show it on the call.';
      const make = (two, pad) => `${greeting}\n\n${opener} ${why}${pad ? praise : ''}\n\n${lead} ${p2a}${two ? p2b : ''}${plan}\n\n${ask}\n\nThanks,${ps}`;
      const n = (x) => wordCount(x) - 1;
      let body = make(true, false);
      if (n(body) > BODY_MAX_WORDS) body = make(false, false);
      if (n(body) < BODY_MIN_WORDS) body = make(!!b && n(make(true, true)) <= BODY_MAX_WORDS, true);
      if (n(body) > BODY_MAX_WORDS) body = make(false, true);
      const launched = recent?.text.match(/(?:launched|shipped|released|opened|announced|started|added) ([^,.]+?)(?: for | to | on | with |[,.]|$)/);
      const topic = launched && /^[A-Z]/.test(launched[1]) ? launched[1].split(' ').slice(0, 4).join(' ') : company.name;
      // Subjects in the style the writer was given first, then the other styles.
      const mine = input.proof?.primary ? String(a.text).split(/[,.:(]/)[0].split(' ').slice(0, 4).join(' ').toLowerCase() : 'a pipeline';
      const pools = {
        question: [`How did you build ${topic}?`, `What's next for ${topic}?`, `Room for one more on ${topic}?`],
        statement: [`${topic} is really well built`, `Thoughts on ${topic}`, `The care in ${topic} shows`],
        short: [`loved reading about ${topic}`, `${topic} caught my eye`, `really liked ${topic}`],
        pairing: [`${topic} + ${mine}`],
      };
      const style = input.subjectStyle || 'statement';
      const subjects = [style, ...Object.keys(pools).filter((k) => k !== style)].flatMap((k) => pools[k]);
      const subject = subjects.find((x) => !repeatIssues({ subject: x, text: '' }, input.recent || [], [company.name, topic]).length) || subjects[0];
      return {
        json: {
          subject: subject.slice(0, 85),
          body,
          company_claims: [
            ...(recent ? [{ claim: recent.text, source_url: recent.source_url }] : []),
            { claim: brief.what_they_build.text, source_url: brief.what_they_build.source_url },
          ],
          resume_item_ids: items.map((i) => i.id),
          track,
        },
      };
    },
    write_followup({ input }) {
      const first = input.contact?.name ? input.contact.name.split(' ')[0] : `${input.company.name} team`;
      return {
        json: {
          body: `Hi ${first},\n\nI wrote last week about joining the engineering team at ${input.company.name} and wanted to follow up once in case it got buried. I would still love a 15-minute call, or a chance to join the team. If the timing is not right, no worries at all and thanks for reading.\n\nThanks,`,
        },
      };
    },
    // Sorts a company's reply by keywords in their message.
    classify_reply({ input }) {
      const t = String(input.body || '');
      const kind = /out of (the )?office|automatic reply|auto-?reply|ticket (number|#)|we (have )?received your (email|message)/i.test(t) ? 'auto_reply'
        : /unsubscribe|stop (emailing|contacting)|remove me|do not (contact|email)/i.test(t) ? 'stop'
          : /not (be )?moving forward|other candidates|decided not to|position (is|has been) (closed|filled)|not a fit/i.test(t) ? 'rejection'
            : /take-?home|assignment|coding (task|test)/i.test(t) ? 'task'
              : /not (hiring|starting)|no (current )?openings?|keep in touch|in the future|not right now|added you to/i.test(t) ? 'not_now'
                : /\b(call|chat|interview|schedule|slot)\b/i.test(t) ? 'interested'
                  : /\?/.test(t) ? 'question' : 'interested';
      const questions = sentences(t).filter((x) => /\?\s*$/.test(x)).map((x) => x.trim());
      const times = [...t.matchAll(/\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b[^.?\n]*/g)].map((m) => m[0].trim());
      const first = String(input.fromName || '').split(/\s+/)[0] || null;
      return { json: {
        kind, summary: `They wrote: ${firstSentence(t).slice(0, 120)}`, questions,
        asks: { resume: /resume|\bcv\b/i.test(t), portfolio: /portfolio|github/i.test(t), availability: /availab|start date|when can you (start|join)/i.test(t), salary: /salary|ctc|compensation|expected pay/i.test(t), notice_period: /notice period/i.test(t), call: /\b(call|chat|interview)\b/i.test(t) },
        proposed_times: times, task: kind === 'task' ? firstSentence(t) : null,
        what_they_build_now: (/building ([^.]+)/i.exec(t) || [])[1] || null, first_name: first && /^[A-Z][a-z]+$/.test(first) ? first : null,
      } };
    },
    // A plain answer built from the classification: every question answered, [fill in] for what only Kartik knows.
    write_reply({ input }) {
      const a = input.asks || {};
      const parts = [input.greeting, '', 'Thank you for writing back, it was really good to hear from you.'];
      if (input.kind === 'rejection') {
        parts.push('', "I understand, and I'm grateful you took the time to reply. I've enjoyed following your work, and if anything opens up later I'd be glad to hear from you.", '', 'Thanks,');
        return { json: { body: parts.join('\n'), answered: [], fill_in: [] } };
      }
      const fill = [];
      const lines = [`I've really enjoyed reading about what the ${input.company || 'team'} team is building, and the more I read, the more I'd like to be part of it.`];
      if (input.kind === 'not_now') lines.push(`It makes sense to focus on ${input.building || 'the core work'} first, and that's the part I'd most like to work on. If it helps, I'm happy to take a small paid task or a take-home on it so you can see how I work.`);
      if (input.kind === 'task') lines.push("Yes, I'd be glad to take the task. I'll read it carefully and share my approach and the code once it's done.");
      if (a.resume) lines.push("My resume is attached, and it has the details of the projects I've built.");
      if (a.salary) { lines.push('On salary, I would expect [fill in: expected salary].'); fill.push('[fill in: expected salary]'); }
      if (a.availability) { lines.push('I can start from [fill in: earliest start date].'); fill.push('[fill in: earliest start date]'); }
      if (a.notice_period) { lines.push('My notice period is [fill in: notice period].'); fill.push('[fill in: notice period]'); }
      const answered = (input.questions || []).map((q) => ({ question: q, how: 'answered above' }));
      if (input.times?.length) lines.push(`${input.times[0]} works well for me, thank you for offering it.`);
      else lines.push("Would a 15-minute call sometime this week or next work for you? I'd love to hear more about what the team is working on.");
      parts.push('', ...lines.flatMap((l) => [l, '']), 'Thanks,');
      return { json: { body: parts.join('\n').replace(/\n{3,}/g, '\n\n'), answered, fill_in: fill } };
    },
    check_email({ input }) {
      const { body, brief, profileTexts } = input;
      const facts = [brief.what_they_build, brief.who_for, ...brief.recent, ...brief.tech_stack.map((t) => ({ text: t.name, source_url: t.source_url }))];
      const claims = [];
      for (const s of sentences(body.split('\n').filter((l) => !/^(hi|hello|thanks)\b/i.test(l.trim())).join(' '))) {
        if (/15-minute call|resume is attached|join your|consider me|kind of product i like|part of what you|give me a chance/i.test(s)) continue;
        // Ideas and questions to them, and the angle's offer, are opinions (not judged).
        if (/\?$|^one thought|^if not\b|part of the team|software side|i'd love to help|got me\b|usually hit|first 30 days|^p\.s\.|hard to get right|small details like that|happy to sketch|one small idea|thank you|good to hear|makes sense|happy to take|glad to|works well for me|grateful|i understand|i'll read it|\[fill in|details of the projects|enjoyed reading about/i.test(s)) {
          claims.push({ claim: s, kind: 'opinion', about: /^(do you|one thought)/i.test(s) ? 'company' : 'candidate', source_url: null, evidence: null, supported: true, note: null });
          continue;
        }
        // A self-assessment, listed the way a sloppy checker might (unsupported); code must not let it flag the email.
        if (/taught me to care|genuinely|excites me/i.test(s)) {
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
