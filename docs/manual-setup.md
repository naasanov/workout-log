# Manual setup instructions

Step-by-step instructions for the human tasks listed under "Manual setup" in [execution-plan.md](./execution-plan.md). Each `##` heading matches an item name there; the staging `/status` page shows these steps under that item.

Secrets never go into chat. On the laptop, run `factory secret set NAME` for each value; the orchestrator on the factory box then sets it on the Heroku apps with `heroku-app <app> config:set NAME`.

## Staging environment
1. The overhaul stages on `peak-ui-overhaul-review` (https://peak-ui-overhaul-review-21cb8d61c929.herokuapp.com), built from the `overhaul/peak` branch.
2. Production data was copied into its database on 2026-12-12 by `/tmp/peak-db/copy.sh` on the factory box (backs up staging first, prints only row counts). Rerun it for a fresher copy.

## Email provider
1. Go to https://resend.com and click **Sign up**. Create the account with your email or GitHub.
2. In the dashboard sidebar, open **Domains** and click **Add Domain**.
3. Enter the sending domain. Use a subdomain so app email doesn't affect the main domain's reputation, e.g. `send.peakhq.me`. Pick **US East**, then click **Add**.
4. Resend shows a list of DNS records (an MX record and TXT records for SPF and DKIM). Leave that page open and tell the orchestrator the domain is added; it adds the records at the DNS host with your approval. If it can't reach the DNS host, add each record yourself exactly as shown (type, name, value).
5. Back on the domain page, click **Verify DNS Records**. Verification takes from a few minutes to a few hours; wait until the domain shows **Verified**.
6. Open **API Keys** and click **Create API Key**. Name it `Peak production`, set permission to **Sending access**, and limit it to the verified domain. Copy the key right away (it's shown only once).
7. On the laptop, run `factory secret set RESEND_API_KEY` and paste it. Repeat step 6 for a `Peak staging` key and store it as `RESEND_API_KEY_STAGING`.
8. Tell the orchestrator it's done; it sends a test email from staging to confirm.

## Google sign-in setup
1. Go to https://console.cloud.google.com, signed in as the Google account that should own the project.
2. Create a project: project picker (top left) > **New project** > name it `Peak` > **Create**. Make sure it is selected afterwards.
3. Configure the consent screen: **APIs & Services > OAuth consent screen** (also labelled **Google Auth Platform**) > **Get started**.
   - App name `Peak`, user support email: yours. Audience: **External**. Contact email: yours. Agree and **Create**.
   - **Branding**: app home page `https://peakhq.me`, authorized domain `peakhq.me`. Save.
   - **Data access > Add or remove scopes**: add `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. Save.
   - **Audience**: leave **Publishing status** on **Testing** and add your own Google account (and anyone else trying Google sign-in before cutover) under **Test users**. Publishing to **In production** needs a privacy policy URL, which Peak does not have yet; it is a cutover step (8.1).
4. Create the OAuth client: **Clients** > **Create client** > type **Web application**, name `Peak web`.
   - Authorized JavaScript origins: `https://peakhq.me`, `https://peak-ui-overhaul-review-21cb8d61c929.herokuapp.com`, `http://localhost:3001`
   - Authorized redirect URIs:
     - `https://peakhq.me/api/auth/google/callback`
     - `https://peak-ui-overhaul-review-21cb8d61c929.herokuapp.com/api/auth/google/callback`
     - `http://localhost:3000/api/auth/google/callback`
   - Click **Create**.
5. On the laptop, run `factory secret set GOOGLE_CLIENT_ID` and `factory secret set GOOGLE_CLIENT_SECRET` with the two values shown.
6. Tell the orchestrator it's done.

## Heroku read access
1. On the laptop, run `heroku authorizations:create --description "Peak cost dashboard"` and copy the token.
2. Run `factory secret set HEROKU_BILLING_TOKEN` and paste it.

## OpenAI project for staging
1. Go to https://platform.openai.com, open the project picker (top left) and click **Create project**. Name it `Peak staging`.
2. In that project, open **API keys** > **Create new secret key**, name it `Peak staging`, and copy it.
3. On the laptop, run `factory secret set OPENAI_API_KEY_STAGING` and paste it. The orchestrator sets it as OPENAI_API_KEY on the staging and overhaul apps.
4. Switch back to the production project, open **Settings > General**, copy the **Project ID** (starts with `proj_`), and send it to the orchestrator; it is not secret. It goes on prod as OPENAI_PROJECT_ID so billed cost counts only prod.

## Apple, Google Play and Expo accounts
1. Enroll in the Apple Developer Program at developer.apple.com/programs ($99 a year; approval can take a day or two).
2. Open a personal Google Play developer account at play.google.com/console ($25 once, identity verification included).
3. Create a free account at expo.dev.
4. In Expo, open Account settings, Access tokens, create a token named "Peak factory", and run `factory secret set EXPO_TOKEN` on the laptop with it.
5. Start lining up 12 Android testers (friends with Android phones and a Google account). Each app needs them opted in to its closed test for 14 days in a row before it can go public.
6. Tell the orchestrator; it links the Apple account during the first iOS build. For 1.0 only the Expo account is needed, plus Apple if the spike can't run in Expo Go.

## Demo account
1. Sign up on staging with a dedicated email (e.g. `demo@peakhq.me`).
2. Tell the orchestrator; it seeds realistic workouts, meals and weigh-ins into the account.

## Shortcut templates
1. In the iOS Shortcuts app, build the **Log weight** and **Log food** shortcuts against the public API (the orchestrator provides the exact endpoints and fields in 5.3).
2. Share each one as an iCloud link and give the links to the orchestrator.

## Real account for Phase 9
1. Confirm which account the final walkthrough uses: your real account on staging after a fresh prod copy, or a dedicated copy of it.
