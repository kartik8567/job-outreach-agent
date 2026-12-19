// Strings that are never a company's name: job-alert buttons and boilerplate ("Edit alert", "View jobs",
// "1 connection"), and fragments a headline parser can leave behind ("To", "The", 1-2 letters).

const STOP = new Set(`a an the to of in on at for from by with as is are was were be will can may and or but not no new its it this that
  these those you your our we they he she his her their via per into over under about after before up out off than then so if
  set get gets got raise raises raised close closes closing plans plan aims looking says said report reports`.split(/\s+/).filter(Boolean));

// Whole-string UI text and boilerplate from job alerts and job boards.
const UI = /^(edit|manage|create|delete|turn off|pause) (this )?(job )?alerts?$|^(view|see|show|browse|search|explore) (all |more |similar |matching )?(jobs?|openings|roles|results)( for you)?$|^(view|see) (job|details|more|all)$|^(apply|apply now|easy apply|save|share|unsubscribe|help|settings|privacy|terms|sign in|log in|get the app|download the app|learn more|read more|show more|see more|more)$|^(actively recruiting|actively hiring|promoted|be an early applicant|top applicant|reposted|new|hot|urgent|featured|sponsored|verified)$|^(job alert|jobs? for you|jobs? you may like|recommended jobs?|similar jobs?|your job alert.*|jobs? similar to .*|new jobs? (for|matching|in) .*)$/i;
// Counts and network lines: "1 connection", "12 connections", "34 applicants", "5 school alumni", "3 company alumni work here".
const COUNT = /^\d[\d,+]*\s+(connections?|applicants?|applications?|alumni|school alumni|company alumni|employees?|followers?|jobs?|new jobs?|results?|matches|views?|days? ago|hours? ago)\b/i;

export function isJunkCompanyName(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return true;
  const letters = s.replace(/[^A-Za-z0-9]/g, '');
  if (letters.length < 3) return true;              // "To", "AI", "Q"
  if (/^\d+$/.test(letters)) return true;            // "2026", "123"
  const words = s.toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z0-9&.-]/g, '')).filter(Boolean);
  if (words.length && words.every((w) => STOP.has(w))) return true; // "To", "In The", "Set To"
  if (UI.test(s) || COUNT.test(s)) return true;
  if (/^(https?:|www\.)/i.test(s) || /@/.test(s)) return true;
  return false;
}
