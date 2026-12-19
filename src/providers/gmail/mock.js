// Mock Gmail: a fake mailbox stored in the mock_gmail table. Used by tests and the MOCK_MODE demo.
// The dashboard (mock mode only) can simulate "Kartik pressed Send in Gmail" and "the company replied".
// sendDraft / sendMessage stand in for the real Gmail send calls (used only by src/pipeline/send.js).
import crypto from 'node:crypto';
import { query } from '../../db/pool.js';
import { buildMime } from '../../lib/mime.js';

const id = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;

// alerts: job-alert emails the mock inbox holds ([{ id, from, subject, date, html }]); tests pass fixtures.
export function createMockGmail({ email = 'kartik.example@gmail.com', alerts = [], connected = true } = {}) {
  return {
    name: 'mock',
    async status() {
      return { connected, email, mode: 'mock', configured: true };
    },
    async disconnect() {},
    async createDraft({ to, subject, body, attachment, threadId, inReplyTo, references, fromEmail, fromName }) {
      const raw = buildMime({ fromName, fromEmail: fromEmail || email, to, subject, body, attachment, inReplyTo, references });
      const rfcMessageId = raw.match(/^Message-ID: (.+)$/m)[1].trim();
      const msgId = id('msg');
      const draftId = id('draft');
      const thread = threadId || id('thread');
      await query(
        `INSERT INTO mock_gmail(id, draft_id, thread_id, labels, from_addr, to_addr, subject, body, rfc_message_id, raw_size, has_attachment)
         VALUES ($1,$2,$3,'{DRAFT}',$4,$5,$6,$7,$8,$9,$10)`,
        [msgId, draftId, thread, fromEmail || email, to, subject, body, rfcMessageId, raw.length, !!attachment],
      );
      return { draftId, messageId: msgId, threadId: thread, rfcMessageId };
    },
    async sendDraft(draftId) {
      const { rows: [m] } = await query(
        `UPDATE mock_gmail SET labels='{SENT}', draft_id=NULL, internal_date=now() WHERE draft_id=$1 RETURNING id, thread_id`, [draftId]);
      if (!m) throw new Error('Gmail API POST /drafts/send: 404 Draft not found');
      this.sent.push({ via: 'draft', id: m.id });
      return { messageId: m.id, threadId: m.thread_id };
    },
    async sendMessage({ to, subject, body, attachment, threadId, inReplyTo, references, fromEmail, fromName, messageId }) {
      const raw = buildMime({ fromName, fromEmail: fromEmail || email, to, subject, body, attachment, inReplyTo, references, messageId });
      const rfcMessageId = raw.match(/^Message-ID: (.+)$/m)[1].trim();
      const msgId = id('msg');
      const thread = threadId || id('thread');
      await query(
        `INSERT INTO mock_gmail(id, thread_id, labels, from_addr, to_addr, subject, body, rfc_message_id, raw_size, has_attachment)
         VALUES ($1,$2,'{SENT}',$3,$4,$5,$6,$7,$8,$9)`,
        [msgId, thread, fromEmail || email, to, subject, body, rfcMessageId, raw.length, !!attachment],
      );
      this.sent.push({ via: 'message', id: msgId, raw });
      return { messageId: msgId, threadId: thread, rfcMessageId, raw };
    },
    sent: [],
    async searchMessages(q) {
      const rfc = /rfc822msgid:(\S+)/.exec(q)?.[1];
      if (rfc) {
        const { rows } = await query(`SELECT id FROM mock_gmail WHERE rfc_message_id=$1 AND 'SENT' = ANY(labels)`, [rfc]);
        return rows.map((r) => r.id);
      }
      const froms = (/from:\(([^)]*)\)/.exec(q)?.[1] || '').split(' OR ').map((x) => x.trim().toLowerCase()).filter(Boolean);
      return alerts.filter((a) => froms.some((f) => String(a.from).toLowerCase().includes(f))).map((a) => a.id);
    },
    async getMessage(mid) {
      const a = alerts.find((x) => x.id === mid);
      if (a) return { ...a, date: new Date(a.date || Date.now()), text: a.text || '' };
      const { rows: [r] } = await query('SELECT * FROM mock_gmail WHERE id=$1', [mid]);
      return r ? { id: r.id, threadId: r.thread_id, from: r.from_addr, subject: r.subject, date: r.internal_date, html: '', text: r.body || '' } : null;
    },
    async draftExists(draftId) {
      const { rowCount } = await query('SELECT 1 FROM mock_gmail WHERE draft_id=$1', [draftId]);
      return rowCount > 0;
    },
    async getThread(threadId) {
      const { rows } = await query('SELECT * FROM mock_gmail WHERE thread_id=$1 ORDER BY internal_date, id', [threadId]);
      if (!rows.length) return null;
      return rows.map((r) => ({
        id: r.id, labels: r.labels, from: r.from_addr, to: r.to_addr, subject: r.subject, rfcMessageId: r.rfc_message_id, references: null,
        date: r.internal_date, snippet: (r.body || '').slice(0, 140), text: r.body || '',
      }));
    },
    // ---- simulation helpers (mock only)
    async simulateSend(draftId, at = new Date()) {
      const { rows } = await query(
        `UPDATE mock_gmail SET labels='{SENT}', draft_id=NULL, internal_date=$2 WHERE draft_id=$1 RETURNING thread_id`,
        [draftId, at],
      );
      return rows[0]?.thread_id || null;
    },
    // A bounce as Gmail delivers it: from the mail daemon, in the thread of the message that failed.
    async simulateBounce(threadId, { to, at = new Date() }) {
      await query(
        `INSERT INTO mock_gmail(id, thread_id, labels, from_addr, to_addr, subject, body, internal_date)
         VALUES ($1,$2,'{INBOX,UNREAD}','Mail Delivery Subsystem <mailer-daemon@googlemail.com>',$3,'Delivery Status Notification (Failure)',$4,$5)`,
        [id('msg'), threadId, email, `Address not found\n\nYour message wasn't delivered to ${to} because the address couldn't be found.`, at],
      );
    },
    async simulateReply(threadId, { from, text, at = new Date(), subject = 'Re: your email' }) {
      const mid = id('msg');
      await query(
        `INSERT INTO mock_gmail(id, thread_id, labels, from_addr, to_addr, subject, body, internal_date, rfc_message_id)
         VALUES ($1,$2,'{INBOX,UNREAD}',$3,$4,$5,$6,$7,$8)`,
        [mid, threadId, from, email, subject, text, at, `<${mid}@mail.example>`],
      );
      return mid;
    },
    // Kartik answering in Gmail himself (mock only).
    async simulateOwnReply(threadId, { to, text = 'Thanks, talk soon.', at = new Date() }) {
      await query(
        `INSERT INTO mock_gmail(id, thread_id, labels, from_addr, to_addr, subject, body, internal_date)
         VALUES ($1,$2,'{SENT}',$3,$4,'Re: your email',$5,$6)`,
        [id('msg'), threadId, email, to, text, at],
      );
    },
  };
}
