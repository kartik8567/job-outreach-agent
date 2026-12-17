// Mock Gmail: a fake mailbox stored in the mock_gmail table. Used by tests and the MOCK_MODE demo.
// The dashboard (mock mode only) can simulate "Kartik pressed Send" and "the company replied".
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
    async searchMessages(q) {
      const froms = (/from:\(([^)]*)\)/.exec(q)?.[1] || '').split(' OR ').map((x) => x.trim().toLowerCase()).filter(Boolean);
      return alerts.filter((a) => froms.some((f) => String(a.from).toLowerCase().includes(f))).map((a) => a.id);
    },
    async getMessage(mid) {
      const a = alerts.find((x) => x.id === mid);
      return a ? { ...a, date: new Date(a.date || Date.now()), text: a.text || '' } : null;
    },
    async draftExists(draftId) {
      const { rowCount } = await query('SELECT 1 FROM mock_gmail WHERE draft_id=$1', [draftId]);
      return rowCount > 0;
    },
    async getThread(threadId) {
      const { rows } = await query('SELECT * FROM mock_gmail WHERE thread_id=$1 ORDER BY internal_date, id', [threadId]);
      if (!rows.length) return null;
      return rows.map((r) => ({
        id: r.id, labels: r.labels, from: r.from_addr, to: r.to_addr, subject: r.subject, rfcMessageId: r.rfc_message_id,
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
    async simulateReply(threadId, { from, text, at = new Date() }) {
      await query(
        `INSERT INTO mock_gmail(id, thread_id, labels, from_addr, to_addr, subject, body, internal_date)
         VALUES ($1,$2,'{INBOX,UNREAD}',$3,$4,'Re: your email',$5,$6)`,
        [id('msg'), threadId, from, email, text, at],
      );
    },
  };
}
