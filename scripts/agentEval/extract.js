// Builds an evaluation set from real stored conversations: one case per sampled user turn, with the
// transcript up to and including that message and a snapshot of the volatile inputs streamChat takes.
// Reads the source database with SELECT statements only, in a READ ONLY session. See README.md.
'use strict';

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { parseDbUrl, requireDbUrl, resolveOutDir, parseArgs, stamp } = require('./common');

const OPTIONS = {
  max: { type: 'number', default: 100 },
  perUser: { type: 'number', default: 10 },
  skipImages: { type: 'boolean', default: false },
  toolsOnly: { type: 'boolean', default: false },
  seed: { type: 'number', default: 1 },
  scan: { type: 'number', default: 5000 },
  out: { type: 'string', default: undefined },
  outDir: { type: 'string', default: undefined },
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, rand) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Local date and time of a UTC instant in an IANA zone; null when the zone is unknown. */
function localParts(utcMs, timeZone) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const p = Object.fromEntries(fmt.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch {
    return null;
  }
}

/** Stored created_at is a UTC DATETIME string ("YYYY-MM-DD HH:mm:ss"). */
function deriveContext(createdAt, userTimeZone) {
  const ms = Date.parse(`${String(createdAt).replace(' ', 'T')}Z`);
  let timeZone = userTimeZone || 'UTC';
  let local = localParts(ms, timeZone);
  let zoneSource = userTimeZone ? 'users.time_zone' : 'UTC fallback (user has no time zone)';
  if (!local) {
    timeZone = 'UTC';
    local = localParts(ms, 'UTC');
    zoneSource = 'UTC fallback (invalid users.time_zone)';
  }
  return {
    context: {
      today: local.date,
      localTime: local.time,
      selectedDate: local.date,
      tab: null,
      focusedResource: null,
      effort: 'medium',
    },
    derived: {
      timeZone,
      timeZoneSource: zoneSource,
      today: 'derived from message created_at in the time zone above',
      localTime: 'derived from message created_at in the time zone above',
      selectedDate: 'set to today (not stored)',
      tab: 'not stored',
      focusedResource: 'not stored',
      effort: 'not stored; default medium',
    },
  };
}

function parseParts(raw) {
  try {
    const parts = JSON.parse(raw);
    return Array.isArray(parts) ? parts : [];
  } catch {
    return [];
  }
}

const hasImage = (parts) => parts.some((p) => p?.type === 'file' || (typeof p?.url === 'string' && p.url.startsWith('data:image')));
const hasToolCall = (parts) => parts.some((p) => typeof p?.type === 'string' && p.type.startsWith('tool-'));

async function loadConversation(conn, conversationId) {
  const [rows] = await conn.query(
    `SELECT id, message_id, role, parts, created_at FROM chat_messages WHERE conversation_id = ? ORDER BY id ASC`,
    [conversationId],
  );
  return rows.map((r) => ({
    rowId: r.id, id: r.message_id, role: r.role, parts: parseParts(r.parts), createdAt: r.created_at,
  }));
}

async function extractCases(sourceUrl, options = {}) {
  const opts = { ...Object.fromEntries(Object.entries(OPTIONS).map(([k, v]) => [k, v.default])), ...options };
  const conn = await mysql.createConnection({ ...parseDbUrl(sourceUrl), dateStrings: true });
  try {
    await conn.query('SET SESSION TRANSACTION READ ONLY');
    const [candidates] = await conn.query(
      `SELECT m.id, m.conversation_id, BIN_TO_UUID(m.user_uuid) AS user_uuid, u.time_zone
       FROM chat_messages m
       LEFT JOIN users u ON u.user_uuid = m.user_uuid
       WHERE m.role = 'user' AND m.conversation_id IS NOT NULL
       ORDER BY m.id DESC LIMIT ?`,
      [opts.scan],
    );
    const rand = mulberry32(opts.seed);
    const cache = new Map();
    const perUser = new Map();
    const cases = [];
    for (const cand of shuffle(candidates, rand)) {
      if (cases.length >= opts.max) break;
      if ((perUser.get(cand.user_uuid) ?? 0) >= opts.perUser) continue;
      if (!cache.has(cand.conversation_id)) cache.set(cand.conversation_id, await loadConversation(conn, cand.conversation_id));
      const messages = cache.get(cand.conversation_id);
      const idx = messages.findIndex((m) => m.rowId === cand.id);
      if (idx < 0) continue;
      const turn = messages[idx];
      if (opts.skipImages && hasImage(turn.parts)) continue;
      const reply = messages.slice(idx + 1).find((m) => m.role === 'assistant');
      if (opts.toolsOnly && !(reply && hasToolCall(reply.parts))) continue;
      const { context, derived } = deriveContext(turn.createdAt, cand.time_zone);
      perUser.set(cand.user_uuid, (perUser.get(cand.user_uuid) ?? 0) + 1);
      cases.push({
        id: `c${cases.length + 1}`,
        userUuid: cand.user_uuid,
        conversationId: cand.conversation_id,
        messageRowId: cand.id,
        createdAt: turn.createdAt,
        hasImage: hasImage(turn.parts),
        triggeredTools: Boolean(reply && hasToolCall(reply.parts)),
        context,
        derived,
        messages: messages.slice(0, idx + 1).map((m) => ({ id: m.id, role: m.role, parts: m.parts })),
      });
    }
    return {
      version: 1,
      createdAt: new Date().toISOString(),
      options: { max: opts.max, perUser: opts.perUser, skipImages: opts.skipImages, toolsOnly: opts.toolsOnly, seed: opts.seed, scan: opts.scan },
      cases,
    };
  } finally {
    await conn.end().catch(() => {});
  }
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv, OPTIONS);
  const url = requireDbUrl('EVAL_SOURCE_DB_URL', env);
  const dir = resolveOutDir(args.outDir);
  const file = args.out ? resolveOutDir(path.dirname(path.resolve(args.out))) && path.resolve(args.out) : path.join(dir, `eval-set-${stamp()}.json`);
  const set = await extractCases(url, args);
  fs.writeFileSync(file, JSON.stringify(set), { mode: 0o600 });
  console.log(`Wrote ${set.cases.length} cases to ${file}`);
  return file;
}

module.exports = { extractCases, deriveContext, main, OPTIONS };

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
