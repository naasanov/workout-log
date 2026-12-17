// Public privacy policy at /privacy. Standalone like the status page: no app
// header or auth gate, and indexable (no robots tag).
import { useEffect } from 'react';
import { PRIVACY_CONTACT_EMAIL, PRIVACY_POLICY_UPDATED } from '../../config/privacy';
import styles from '../../styles/Privacy.module.scss';

const TITLE = 'Privacy Policy · Peak';
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function formatUpdated(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

function Contact() {
  if (!PRIVACY_CONTACT_EMAIL) {
    return <>A contact address will be listed here before Peak's new version launches.</>;
  }
  return <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`}>{PRIVACY_CONTACT_EMAIL}</a>;
}

function PrivacyPage() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = TITLE;
    return () => {
      document.title = previousTitle;
    };
  }, []);

  return (
    <div className={styles.page}>
      <main className={styles.container}>
        <h1>Privacy Policy</h1>
        <p className={styles.updated}>Last updated: {formatUpdated(PRIVACY_POLICY_UPDATED)}</p>
        <p>
          Peak is a small, invite-only training and nutrition tracker run by an individual developer.
          This page explains what Peak stores, who else sees any of it, and how to get it back or delete it.
          Peak does not sell your data, show ads, or use tracking or analytics tools.
        </p>

        <h2>What Peak stores</h2>
        <ul>
          <li><strong>Your account:</strong> email address, a hashed password (never the password itself), your invite code and who invited you, your time zone, and your unit and display preferences.</li>
          <li><strong>If you sign in with Google:</strong> your Google account's email address, name and account ID. Peak uses them only to sign you in and to link your Google sign-in to your Peak account.</li>
          <li><strong>What you log:</strong> workouts, exercises, sets and notes; foods, meals, custom foods and nutrition goals; body weight; and habit tallies.</li>
          <li><strong>Ask Peak chats:</strong> your messages, the assistant's replies and the changes you accept or reject. Photos you send are removed from the chat history within about 6 hours.</li>
          <li><strong>Feedback you send</strong> from inside the app, including any screenshots.</li>
          <li><strong>Sign-ins and API keys:</strong> a record of each signed-in device so you can sign it out, and hashed API keys if you create any.</li>
          <li><strong>Usage records:</strong> how much each Ask Peak request cost, so the app can track spending.</li>
        </ul>

        <h2>Who else sees your data</h2>
        <p>Peak sends data to other services only to run the features you use:</p>
        <ul>
          <li><strong>OpenAI</strong> answers Ask Peak. It receives your messages and photos, plus the parts of your Peak data the assistant needs to answer (for example recent meals or workouts). OpenAI does not use data sent through its API to train its models.</li>
          <li><strong>Food databases</strong> (USDA FoodData Central, Open Food Facts and FatSecret) receive the food names you search for and the barcodes you scan. They do not receive who you are.</li>
          <li><strong>Google</strong> handles Sign in with Google if you choose it.</li>
          <li><strong>An email provider</strong> sends account emails, such as verifying your address and resetting your password. It receives your email address and the message.</li>
          <li><strong>Heroku</strong> hosts the app and <strong>JawsDB</strong> hosts its database. Heroku keeps short-lived server logs, which include IP addresses.</li>
          <li><strong>Cloudflare R2</strong> stores encrypted nightly backups of the database. Only the developer holds the key to read them.</li>
          <li><strong>GitHub:</strong> feedback you send from the app becomes an issue in Peak's public GitHub repository, so anyone can read it. That includes your message, any screenshots and the part of your email address before the @. Leave personal details out of feedback.</li>
        </ul>

        <h2>Cookies</h2>
        <p>Peak sets one cookie, which keeps you signed in. Your browser also stores a few display settings for Peak on your device. There are no advertising or tracking cookies.</p>

        <h2>How long Peak keeps data</h2>
        <ul>
          <li>Your data stays until you delete it or delete your account.</li>
          <li>A sign-in ends after 90 days without use, or when you sign out.</li>
          <li>Archived chats are deleted 30 days after you archive them.</li>
          <li>Daily backups are kept for 30 days and monthly backups for a year, so data you delete can remain in an encrypted backup until it ages out.</li>
        </ul>

        <h2>Your choices</h2>
        <ul>
          <li><strong>Export:</strong> download all your Peak data as a file from your account settings.</li>
          <li><strong>Delete your account:</strong> from your account settings. Deletion is immediate and permanent and removes everything, including chats and API keys. Cost records stay, with your account removed from them, so spending totals remain correct. Feedback already posted to GitHub stays public; ask the developer to remove it.</li>
          <li><strong>Questions or requests:</strong> <Contact /></li>
        </ul>

        <h2>Children</h2>
        <p>Peak is not meant for children under 13, and it does not knowingly collect data from them.</p>

        <h2>Changes</h2>
        <p>If this policy changes, the date at the top changes too. Significant changes will be announced in the app's What's New list.</p>
      </main>
    </div>
  );
}

export default PrivacyPage;
