// Deterministic end-to-end seed. Builds one data-rich user shaped like the owner's real
// account (8 sections, 29 movements, 58 variations with history, ~62 weigh-ins over 260 days,
// food entries with goals, custom foods, chats) plus an empty brand-new user.
// All dates are UTC days counted back from `today`; same input date gives the same rows.
// Run directly (`node --env-file=.env seeds/e2e.js`) against the DB_* schema, which must
// contain "_test" because the seed first empties every table.
'use strict';

const bcrypt = require('bcrypt');

const E2E_PASSWORD = 'e2e-password-1';
const E2E_USER = {
  uuid: '11111111-1111-4111-8111-111111111111',
  email: 'e2e-seeded@example.com',
  inviteCode: 'SEEDED22',
  password: E2E_PASSWORD,
};
const E2E_EMPTY_USER = {
  uuid: '22222222-2222-4222-8222-222222222222',
  email: 'e2e-empty@example.com',
  inviteCode: 'EMPTY222',
  password: E2E_PASSWORD,
};

// Counts the seed guarantees, exported so tests can assert against them.
const SEED_COUNTS = {
  sections: 8,
  movements: 29,
  variations: 58,
  weighIns: 62,
  weighInSpanDays: 260,
  foodDays: 21,
  customFoods: 2,
  conversations: 3,
};

const GOALS = { calories: 2400, protein_g: 180, carbs_g: 250, fat_g: 70, fiber_g: 30 };

const SECTIONS = [
  ['Chest', ['Bench Press', 'Incline Press', 'Chest Fly', 'Dips']],
  ['Back', ['Deadlift', 'Barbell Row', 'Pull-Up', 'Lat Pulldown']],
  ['Shoulders', ['Overhead Press', 'Lateral Raise', 'Face Pull', 'Rear Delt Fly']],
  ['Biceps', ['Barbell Curl', 'Hammer Curl', 'Preacher Curl', 'Cable Curl']],
  ['Triceps', ['Skullcrusher', 'Pushdown', 'Overhead Extension', 'Close-Grip Bench']],
  ['Quads', ['Back Squat', 'Leg Press', 'Lunge']],
  ['Hamstrings and Glutes', ['Romanian Deadlift', 'Hip Thrust', 'Leg Curl']],
  ['Core', ['Plank', 'Cable Crunch', 'Hanging Leg Raise']],
];
const VARIATION_LABELS = ['Barbell', 'Dumbbell', 'Machine', 'Cable', 'Smith', 'Tempo'];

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

function utcDay(today, daysAgo) {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - daysAgo));
  return d.toISOString().slice(0, 10);
}

const round1 = (n) => Math.round(n * 10) / 10;

function assertTestSchema(conn) {
  const name = conn.config.database;
  if (!name || !/_test(_|$)/.test(name)) {
    throw new Error(`Refusing to seed: DB_NAME="${name}" must contain "_test".`);
  }
}

async function emptyAllTables(conn) {
  const [rows] = await conn.query(
    `SELECT table_name AS t FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name != 'schema_migrations'`,
  );
  await conn.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const { t } of rows) await conn.query(`DELETE FROM \`${t}\``);
  await conn.query('SET FOREIGN_KEY_CHECKS = 1');
}

async function insertUsers(conn) {
  const hash = await bcrypt.hash(E2E_PASSWORD, 4);
  await conn.query(
    `INSERT INTO users (user_uuid, email, password, unc_dining_enabled, invite_code, email_verified_at) VALUES
     (UUID_TO_BIN(?), ?, ?, 1, ?, NOW()), (UUID_TO_BIN(?), ?, ?, 0, ?, NOW())`,
    [E2E_USER.uuid, E2E_USER.email, hash, E2E_USER.inviteCode, E2E_EMPTY_USER.uuid, E2E_EMPTY_USER.email, hash, E2E_EMPTY_USER.inviteCode],
  );
}

async function seedWorkouts(conn, rand, today) {
  let variationCount = 0;
  let movementIndex = 0;
  for (const [label, movements] of SECTIONS) {
    const [sec] = await conn.query(
      'INSERT INTO sections (user_uuid, label, is_open) VALUES (UUID_TO_BIN(?), ?, ?)',
      [E2E_USER.uuid, label, label === 'Chest' ? 1 : 0],
    );
    for (const movementLabel of movements) {
      const [mov] = await conn.query('INSERT INTO movements (section_id, label) VALUES (?, ?)', [
        sec.insertId,
        movementLabel,
      ]);
      for (let v = 0; v < 2; v++) {
        const base = 20 + Math.floor(rand() * 18) * 5;
        const sessions = 1 + ((movementIndex + v) % 5);
        const latestAgo = 1 + Math.floor(rand() * 10);
        const reps = 5 + Math.floor(rand() * 6);
        const [variation] = await conn.query(
          'INSERT INTO variations (movement_id, label, weight, reps, date, notes) VALUES (?, ?, ?, ?, ?, ?)',
          [
            mov.insertId,
            VARIATION_LABELS[(movementIndex + v) % VARIATION_LABELS.length],
            base + sessions * 5,
            reps,
            `${utcDay(today, latestAgo)} 18:00:00`,
            v === 0 && movementIndex % 4 === 0 ? 'Felt strong, add weight next time.' : null,
          ],
        );
        const history = [];
        for (let h = 1; h <= sessions; h++) {
          history.push([variation.insertId, base + (sessions - h) * 5, reps, `${utcDay(today, latestAgo + h * 7)} 18:00:00`]);
        }
        // Oldest first. The current record is the newest and heaviest point, so the cached record matches
        // what the history computes, and every point but the oldest (the baseline) beats all earlier ones.
        history.reverse();
        history.push([variation.insertId, base + sessions * 5, reps, `${utcDay(today, latestAgo)} 18:00:00`]);
        const [inserted] = await conn.query(
          'INSERT INTO variation_history (variation_id, weight, reps, date, was_pr) VALUES ?',
          [history.map((row, i) => [...row, i === 0 ? 0 : 1])],
        );
        await conn.query('UPDATE variations SET record_history_id = ? WHERE variation_id = ?', [
          inserted.insertId + history.length - 1,
          variation.insertId,
        ]);
        variationCount++;
      }
      movementIndex++;
    }
  }
  if (movementIndex !== SEED_COUNTS.movements || variationCount !== SEED_COUNTS.variations) {
    throw new Error(`Seed shape drifted: ${movementIndex} movements, ${variationCount} variations`);
  }
}

async function seedBodyWeight(conn, rand, today) {
  const n = SEED_COUNTS.weighIns;
  const span = SEED_COUNTS.weighInSpanDays;
  const rows = [];
  for (let i = 0; i < n; i++) {
    // i = 0 is the oldest weigh-in, i = n - 1 is today.
    const daysAgo = Math.round(((n - 1 - i) / (n - 1)) * span);
    const trend = 186 - (i / (n - 1)) * 9;
    rows.push([E2E_USER.uuid, round1(trend + (rand() - 0.5) * 2.4), `${utcDay(today, daysAgo)} 07:30:00`]);
  }
  await conn.query('INSERT INTO body_weight (user_uuid, weight, date) VALUES ?', [
    rows.map(([u, w, d]) => [Buffer.from(u.replace(/-/g, ''), 'hex'), w, d]),
  ]);
}

const MEALS = [
  { meal: 'breakfast', name: 'Oats with banana', cal: 520, p: 24, c: 84, f: 10 },
  { meal: 'lunch', name: 'Chicken rice bowl', cal: 780, p: 58, c: 88, f: 18 },
  { meal: 'snack', name: 'Greek yogurt', cal: 210, p: 28, c: 14, f: 4 },
  { meal: 'dinner', name: 'Salmon and potatoes', cal: 860, p: 52, c: 70, f: 38 },
];

async function seedNutrition(conn, rand, today) {
  await conn.query(
    `INSERT INTO nutrition_goals (user_uuid, calories, protein_g, carbs_g, fat_g, fiber_g)
     VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?)`,
    [E2E_USER.uuid, GOALS.calories, GOALS.protein_g, GOALS.carbs_g, GOALS.fat_g, GOALS.fiber_g],
  );
  for (let d = 0; d < SEED_COUNTS.foodDays; d++) {
    const date = utcDay(today, d);
    // Today keeps only breakfast so the day shows remaining goals.
    const meals = d === 0 ? MEALS.slice(0, 1) : MEALS;
    for (const m of meals) {
      const k = 0.9 + rand() * 0.2;
      const [entry] = await conn.query(
        `INSERT INTO food_entries
           (user_uuid, date, logged_at, meal, name, source, calories, protein_g, carbs_g, fat_g, fiber_g)
         VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)`,
        [E2E_USER.uuid, date, `${date} 12:00:00`, m.meal, m.name, Math.round(m.cal * k), round1(m.p * k), round1(m.c * k), round1(m.f * k), round1(5 * k)],
      );
      await conn.query(
        `INSERT INTO food_entry_ingredients (entry_id, name, grams, source, calories, protein_g, carbs_g, fat_g)
         VALUES (?, ?, ?, 'manual', ?, ?, ?, ?)`,
        [entry.insertId, m.name, Math.round(250 * k), Math.round(m.cal * k), round1(m.p * k), round1(m.c * k), round1(m.f * k)],
      );
    }
  }

  const customs = [
    { kind: 'meal', name: 'Protein Oats', total: 420, cal: 610, p: 45, c: 78, f: 12, ing: [['Rolled oats', 80, 303, 10.6, 54.2, 5.2], ['Whey scoop', 35, 307, 34.4, 23.8, 6.8]] },
    { kind: 'food', name: 'House Dressing', total: 30, cal: 90, p: 0, c: 2, f: 9, ing: [] },
  ];
  for (const cf of customs) {
    const [res] = await conn.query(
      `INSERT INTO custom_foods (user_uuid, kind, status, name, total_grams, calories, protein_g, carbs_g, fat_g)
       VALUES (UUID_TO_BIN(?), ?, 'saved', ?, ?, ?, ?, ?, ?)`,
      [E2E_USER.uuid, cf.kind, cf.name, cf.total, cf.cal, cf.p, cf.c, cf.f],
    );
    for (const [name, grams, cal, p, c, f] of cf.ing) {
      await conn.query(
        `INSERT INTO custom_food_ingredients (custom_food_id, name, grams, source, calories, protein_g, carbs_g, fat_g)
         VALUES (?, ?, ?, 'manual', ?, ?, ?, ?)`,
        [res.insertId, name, grams, cal, p, c, f],
      );
    }
    await conn.query(
      `INSERT INTO custom_food_servings (custom_food_id, label, def_type, def_value, grams, sort_order)
       VALUES (?, ?, ?, ?, ?, 0)`,
      [res.insertId, cf.kind === 'meal' ? 'bowl' : 'tbsp', cf.kind === 'meal' ? 'fraction' : 'grams', cf.kind === 'meal' ? 1 : 15, cf.kind === 'meal' ? cf.total : 15],
    );
  }
}

const CHATS = [
  { title: 'How is my bench press trending?', active: true, turns: [['What is my bench press trend?', 'Your bench press is up about 15 lb over the last two months.'], ['Nice, thanks.', 'Keep it up.']] },
  { title: 'Log my lunch', active: false, turns: [['I had a chicken rice bowl for lunch', 'I proposed a chicken rice bowl entry for you to confirm.']] },
  { title: 'Weekly protein average', active: false, turns: [['What is my average protein this week?', 'You averaged about 165 g of protein per day this week.']] },
];

async function seedConversations(conn, today) {
  for (const [i, chat] of CHATS.entries()) {
    const stamp = `${utcDay(today, i + 1)} 09:00:00`;
    const [conv] = await conn.query(
      `INSERT INTO conversations (user_uuid, title, archived_at, expires_at, created_at, updated_at)
       VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?)`,
      [E2E_USER.uuid, chat.title, chat.active ? null : stamp, chat.active ? null : `${utcDay(today, -30)} 09:00:00`, stamp, stamp],
    );
    let n = 0;
    for (const [user, assistant] of chat.turns) {
      for (const [role, text] of [['user', user], ['assistant', assistant]]) {
        await conn.query(
          `INSERT INTO chat_messages (user_uuid, conversation_id, message_id, role, parts, created_at)
           VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?)`,
          [E2E_USER.uuid, conv.insertId, `seed-${i}-${n++}`, role, JSON.stringify([{ type: 'text', text }]), stamp],
        );
      }
    }
  }
}

async function seedTabPreferences(conn) {
  const tabs = JSON.stringify(['workouts', 'body-weight', 'habits', 'nutrition', 'chat-history']);
  await conn.query(
    'INSERT INTO tab_preferences (user_uuid, enabled_tabs, known_tabs) VALUES (UUID_TO_BIN(?), CAST(? AS JSON), CAST(? AS JSON))',
    [E2E_USER.uuid, tabs, tabs],
  );
}

async function seedHabits(conn, today) {
  for (const [i, name] of ['Creatine', 'Stretch'].entries()) {
    await conn.query('INSERT INTO habits (user_uuid, name, ordering) VALUES (UUID_TO_BIN(?), ?, ?)', [E2E_USER.uuid, name, i]);
    const rows = [];
    for (let d = 0; d < 14; d++) if ((d + i) % 3 !== 0) rows.push([E2E_USER.uuid, name, utcDay(today, d), 1]);
    await conn.query(
      'INSERT INTO habit_tallies (user_uuid, habit_name, date, count) VALUES ?',
      [rows.map(([u, ...rest]) => [Buffer.from(u.replace(/-/g, ''), 'hex'), ...rest])],
    );
  }
}

/**
 * Empties the (test) schema and reseeds it. `conn` is a mysql2/promise connection to a
 * migrated schema. `today` anchors every relative date; defaults to the current UTC day.
 */
async function seedE2e(conn, { today = new Date() } = {}) {
  assertTestSchema(conn);
  const rand = mulberry32(20260101);
  await emptyAllTables(conn);
  await insertUsers(conn);
  await seedWorkouts(conn, rand, today);
  await seedBodyWeight(conn, rand, today);
  await seedNutrition(conn, rand, today);
  await seedConversations(conn, today);
  await seedHabits(conn, today);
  await seedTabPreferences(conn);
}

async function main() {
  const mysql = require('mysql2/promise');
  const { getConnectionConfig } = require('../scripts/migrate');
  const conn = await mysql.createConnection(getConnectionConfig());
  try {
    await seedE2e(conn);
    console.log(`Seeded e2e data: ${E2E_USER.email} and ${E2E_EMPTY_USER.email} (password ${E2E_PASSWORD})`);
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { seedE2e, E2E_USER, E2E_EMPTY_USER, E2E_PASSWORD, SEED_COUNTS, GOALS };
