// Entries are added by hand whenever something user-visible ships. This is
// not a dump of PR titles: internal refactors, chores, and dev-tooling
// changes are left out on purpose. Newest entry first.
//
// An item is either a plain string, or { text, issues } where `issues` is
// the list of feedback-tracker issue numbers that bullet shipped from.
// ChangelogModal badges a tagged item for any signed-in user whose own
// submissions include one of those numbers. Only tag an issue number you
// can confirm (e.g. via the PR that closed it) — an untagged bullet is
// preferable to a wrong badge.

export const CHANGELOG = [
  {
    date: '2027-01-01',
    title: 'Feedback privacy',
    items: [
      { text: 'Feedback you send no longer puts your email on the public tracker', issues: [464] },
    ],
  },
  {
    date: '2026-12-17',
    title: 'Log food Shortcut update',
    items: [
      { text: 'The Log food Shortcut must now send a "date" (YYYY-MM-DD) or a "timezone" (such as America/New_York), so meals land on your day instead of the server’s. A request with neither is rejected, so update your Shortcut. A single request can now log several foods at once', issues: [447] },
    ],
  },
  {
    date: '2026-11-18',
    title: 'Nutrition entry fixes',
    items: [
      { text: 'A food entry you just saved no longer comes back as an unsaved draft the next time you add one', issues: [435] },
      { text: 'Tapping Confirm twice on an assistant proposal no longer logs the entry twice', issues: [436] },
      { text: 'Assistant-proposed ingredients now show their unit next to the amount, and saving a single entry over 5,000 calories asks you to confirm first', issues: [437] },
    ],
  },
  {
    date: '2026-11-15',
    title: 'Calories left',
    items: [
      { text: 'The nutrition totals card now shows how many calories you have left today, or how many you are over, next to your goal', issues: [426] },
    ],
  },
  {
    date: '2026-11-14',
    title: 'Report a chat',
    items: [
      { text: 'New flag button in the Ask Peak chat header lets you report a specific chat. It goes to us with the chat id, and the message is optional', issues: [428] },
    ],
  },
  {
    date: '2026-11-13',
    title: 'Quieter notes',
    items: [
      { text: 'Opening a variation’s notes no longer pops up the keyboard until you tap the field', issues: [427] },
    ],
  },
  {
    date: '2026-10-18',
    title: 'Fewer questions from Peak, and body weight on the right day',
    items: [
      { text: 'Body weight entries save on the day you picked, instead of the day before', issues: [413] },
      { text: 'When Peak can’t find the exact product, like a specific protein shake flavor, it looks up the official nutrition label online instead of giving up', issues: [414] },
      { text: 'Peak asks fewer questions. It estimates portions itself, especially from photos, and works out the meal from the time of day', issues: [411] },
      { text: 'Keep typing while Peak is replying. Your next message waits above the box and sends as soon as the reply finishes', issues: [412] },
      'Peak is better at recognizing branded foods you’ve logged before',
    ],
  },
  {
    date: '2026-10-04',
    title: 'Meet Peak, and a tidier food review',
    items: [
      { text: 'The chat is now called Ask Peak', issues: [405] },
      { text: 'When the assistant suggests a food entry, the date shows as a small tap-to-change chip beside the name instead of taking up its own row', issues: [404] },
      { text: 'The blinking “working” light in the chat only shows on the reply that is actually in progress, not on an earlier finished one', issues: [403] },
      'Typing an impossible date like 2/31 on a workout no longer freezes the page',
    ],
  },
  {
    date: '2026-10-03',
    title: 'Clearer feedback errors and a simpler instructions screen',
    items: [
      { text: 'If your feedback can’t be sent, you now see an error and your message stays put so you can try again, instead of a thank-you that hid the problem', issues: [397] },
      { text: 'The AI instructions screen gets straight to the point', issues: [395] },
    ],
  },
  {
    date: '2026-09-22',
    title: 'Your own AI instructions, a new home at peakhq.me, and snappier chat',
    items: [
      { text: 'Tell the assistant how you like it to answer, such as tone, units or level of detail. Tap the gear at the top of the chat to set your instructions', issues: [382] },
      'Peak now lives at peakhq.me. The old address still works',
      { text: 'After you send a chat message, a “Connecting…” step shows right away so you know it went through', issues: [384] },
      { text: 'Less empty space under the chat box on iPhone', issues: [383] },
      { text: 'Photos in old chats no longer fill up your phone’s storage for Peak, which could stop settings like the body weight time range from being saved', issues: [381] },
      { text: 'The food entry total fits on one line, and now includes fiber', issues: [380] },
      { text: 'The What’s New dot no longer shows when you are signed out', issues: [379] },
    ],
  },
  {
    date: '2026-09-17',
    title: 'Smoother weight chart and the right day for “yesterday”',
    items: [
      { text: 'Asking the assistant to log something for “yesterday” now uses the real yesterday, even while you are viewing a different day', issues: [369] },
      { text: 'The body weight line now runs smoothly off the edge of the chart as you swipe back, instead of stopping short', issues: [368] },
      { text: 'The body weight chart remembers the time range you last picked', issues: [367] },
      { text: 'Screenshots attached to feedback now come through with your report', issues: [358] },
    ],
  },
  {
    date: '2026-09-15',
    title: 'Log food for any day, fresher chats, and a calmer red',
    items: [
      { text: 'The assistant can log a food entry for a day other than the one you are viewing, so “I had this yesterday” files it on the right day. The entry card shows which day it will use, and you can still change it before saving', issues: [344] },
      { text: 'Fixed an error that could get stuck in a longer AI chat, where every reply failed until you started a new conversation', issues: [355] },
      { text: 'Your chat starts fresh on a new day, while a conversation still going past midnight is left alone', issues: [354] },
      { text: 'Delete buttons and error messages use a softer red that fits the rest of the app instead of a harsh fire-engine red', issues: [353] },
    ],
  },
  {
    date: '2026-09-12',
    title: 'Body weight ranges, full-screen chat photos, and quicker food edits',
    items: [
      { text: 'The body weight chart has 1M, 3M, 6M, 1Y and All ranges, with smoothing that fits each one, and you can swipe back through older entries', issues: [340] },
      { text: 'Tap a photo in the AI chat to see it full screen', issues: [342] },
      { text: 'Tap a food entry to edit it, without opening its menu first', issues: [326] },
      { text: 'The jump-to-today button on the nutrition log is now a compact return-arrow icon', issues: [331] },
      { text: 'Spacing around the daily totals is now even when you haven’t set nutrition goals', issues: [332] },
      'Cancel in the food entry editor now keeps your in-progress entry, the same as closing it',
      { text: 'Tables in AI chat replies now show up as real tables and scroll sideways on small screens', issues: [327] },
      { text: 'After a barcode scan, the assistant uses the product’s actual serving size, like “3 slices”, instead of guessing', issues: [329] },
    ],
  },
  {
    date: '2026-09-10',
    title: 'An AI assistant on every tab, plus chat history',
    items: [
      'The AI assistant now works from every tab, not just nutrition',
      'Ask it to add, change, or delete your workouts, body weight, habits, and goals, then confirm with a single tap',
      'List the sets from a workout and it updates only the lifts that beat your current records',
      'Ask how a lift, your body weight, or your eating has been trending over time',
      'A new Chat History tab lets you look back at, continue, or delete past chats',
    ],
  },
  {
    date: '2026-09-02',
    title: 'Changelog polish, sturdier feedback drafts, and fewer false sign-outs',
    items: [
      { text: 'The changelog icon no longer looks like it was generated by AI', issues: [310] },
      { text: 'The What’s New button now shows a small dot when there’s something new to read', issues: [314] },
      { text: 'The nutrition chat’s reconnect spinner always completes a full spin before finishing', issues: [311] },
      { text: 'Habit cards no longer jump taller the first time you tally a day', issues: [309] },
      { text: 'Feedback attachments now use a plus button with chat-style thumbnails instead of a file picker', issues: [308] },
      { text: 'An in-progress manual food entry is no longer lost if you navigate away before saving it', issues: [313] },
      { text: 'You’re no longer shown as signed out when the server is briefly unreachable', issues: [312] },
    ],
  },
  {
    date: '2026-08-30',
    title: 'Food search reliability, feedback screenshots, and this changelog',
    items: [
      'Food search now returns real results far more often instead of quietly falling back to a weaker source',
      { text: 'Search results that share a name are no longer listed three times over, and store-brand foods now show the brand', issues: [298] },
      { text: 'You can attach screenshots to feedback', issues: [296] },
      { text: 'Added a reconnect button to the nutrition chat for when a reply stops mid-stream', issues: [297] },
      { text: 'Added this What’s New list', issues: [295] },
      'The app loads faster on repeat visits',
    ],
  },
  {
    date: '2026-08-26',
    title: 'Nutrition chat and food search improvements',
    items: [
      { text: 'Fiber now shows on ingredient cards, with a daily fiber goal you can set', issues: [285] },
      { text: 'Food search finds more results and shows a clear error instead of failing silently', issues: [282] },
      { text: 'Ingredient cards now line up cleanly instead of shifting between one and two rows', issues: [286] },
      { text: 'Swiping through the food search dropdown no longer accidentally selects an item', issues: [284] },
    ],
  },
  {
    date: '2026-08-22',
    title: 'Body weight trends and dining menu filters',
    items: [
      { text: 'Body weight chart now shows a smoothed trend line alongside your daily entries', issues: [275] },
      { text: 'UNC dining menu lookup now supports dietary and allergen filters', issues: [276] },
    ],
  },
  {
    date: '2026-08-19',
    title: 'Nutrition tracking polish',
    items: [
      { text: 'Added a "Today" button to quickly jump back to today’s log', issues: [264] },
      { text: 'Ingredient entries now show grams alongside servings', issues: [259] },
      { text: 'Fixed dining hall menu items that showed up with blank names', issues: [265] },
      { text: 'The feedback form now shows a real error message when your message is too long', issues: [266] },
    ],
  },
  {
    date: '2026-08-18',
    title: 'UNC dining hall support in nutrition chat',
    items: [
      'You can now ask the nutrition chat assistant about UNC dining hall food',
      { text: 'Chat now recovers automatically if a response stalls partway through', issues: [252] },
      { text: 'Fixed the barcode scanner’s Cancel button not responding on some devices', issues: [251] },
    ],
  },
  {
    date: '2026-08-16',
    title: 'Custom meals and foods fixes',
    items: [
      { text: 'Custom meals and foods no longer autosave a draft unless you actually changed something', issues: [245] },
      { text: 'Custom meals now log as a single row instead of splitting into duplicates', issues: [246, 247] },
      { text: 'Fixed a layout gap left behind when a row’s delete button is hidden', issues: [241] },
    ],
  },
  {
    date: '2026-08-15',
    title: 'Branding refresh and mobile polish',
    items: [
      { text: 'Added the new Peak mountain logo and per-page browser tab titles', issues: [236] },
      'Icon buttons are now easier to tap on mobile',
      'Fixed the home-screen app icon theme color to match the dark theme',
      { text: 'Faster weight-tracking chart animation and a clearer notes modal', issues: [230, 232] },
      { text: 'Fixed calorie rounding and the default serving size for custom meals', issues: [228, 229] },
    ],
  },
  {
    date: '2026-08-11',
    title: 'Nutrition and workout fixes',
    items: [
      { text: 'Fixed macro scaling breaking permanently after clearing the grams field', issues: [219] },
      { text: 'Multi-barcode scanning and barcode-based nutrition lookups are more reliable', issues: [213, 216, 217] },
      { text: 'Fixed the notes icon and the est. 1RM chart tooltip on the Workouts tab', issues: [212, 220] },
    ],
  },
];

// #314: date of the newest entry, used to detect unread changes. CHANGELOG
// is newest-first, so this is just the first entry's date.
export const LATEST_CHANGELOG_DATE = CHANGELOG[0]?.date ?? null;
