# Employee Record Verification — POC

A website **and** an Android app, from one folder of code, talking to one database in real time.
Nothing opens until the person reads the notice, completes their record, and signs it off.

**Cost: ₹0.** No Apple account. No Android Studio. No paid hosting.

---

## What it does

1. Sign in.
2. **Pop-up 1 — Notice.** Cannot be closed. Explains what is held and why.
3. **Pop-up 2 — Declaration.** Shows the record. *"Everything above is correct"* or *"Something is wrong"*.
4. *Something is wrong* → correction form. Saving bumps the record version, which makes the old declaration stale and re-locks the gate.
5. Gate open → the HR record loads, optional consents appear, and the audit trail shows every action.
6. Do any of this on your phone and the website updates within about a second, and the other way round.

## The important part

The pop-up is **not** the lock. The lock is this, in `schema.sql`:

```sql
create policy hr_records_gated_read on public.hr_records
  for select to authenticated
  using (user_id = auth.uid() and public.can_enter(auth.uid()));
```

Open dev-tools, delete the pop-up from the page, call the API directly — you get an empty array.
The database itself refuses. That is the difference between a real gate and a curtain.

---

## Setup — about 30 minutes

### Step 1 · Supabase (the database)

1. Go to `supabase.com`, sign up, create a **new project** (free plan). Pick region **Mumbai / ap-south-1**.
2. Wait for it to finish building (~2 min).
3. Left menu → **SQL Editor** → **New query**. Paste the whole of `supabase/schema.sql`. Press **Run**.
4. Left menu → **Authentication → Sign In / Providers → Email**. Turn **"Confirm email" OFF**.
   (Free-plan email sending is heavily rate-limited. Turning this off lets you sign up instantly. Fine for a POC, never for production.)
5. Left menu → **Project Settings → API**. Copy the **Project URL** and the **anon public** key.

### Step 2 · GitHub (the website)

1. Create a **new public repository** on GitHub.
2. Upload every file from this folder, keeping the folder structure. (Web upload is fine — "Add file → Upload files".)
3. Open `docs/config.js` in GitHub's editor and paste in your URL and anon key. Commit.
4. Repo → **Settings → Pages** → Source: **Deploy from a branch** → Branch: `main`, Folder: **`/docs`** → Save.
5. Wait ~1 minute. Your site is live at `https://<your-username>.github.io/<repo-name>/`

### Step 3 · The APK

1. Repo → **Actions** tab → **Build Android APK** → **Run workflow**.
2. Wait ~4 minutes.
3. Open the finished run → scroll down → **Artifacts** → download `employee-record-apk`.
4. Unzip → `app-debug.apk` → copy to your phone → tap to install (allow "install from unknown sources").

### Step 4 · Test the real-time bit

Sign in on the website **and** on the phone with the same email.
Complete the notice on the phone. Watch the website's pop-up close by itself.

---

## Two rules you must not break

**1. The anon key is public. The service_role key is not.**
`docs/config.js` sits in a public repo, so anyone can read the anon key. That is fine and expected — RLS is what protects the data. The `service_role` key bypasses RLS entirely. Never put it in this repo, in the app, or in any file the browser can reach.

**2. Do not put real employee data in this.**
Public repo + free-tier database + no backups + a debug-signed APK. Use invented names, invented phone numbers. When it works and you want to show it to leadership, show it with fake data. If it later becomes a real system, that is when you pay for Supabase Pro (about ₹2,200/month), make the repo private, and get a lawyer to look at the notice text.

---

## Where to change things

| I want to… | Edit |
|---|---|
| Change the notice wording | `supabase/schema.sql` → the `insert into public.notices` line. Bump the version to `2` and everyone must re-acknowledge. |
| Add a field to the record | `supabase/schema.sql` (`profiles` table + `recompute_gate`) and `docs/app.js` (`FIELDS`) |
| Change what "complete" means | `recompute_gate()` in `schema.sql` |
| Change the look | `docs/styles.css` |
| Add an optional consent | `PURPOSES` in `docs/app.js` |

## Files

```
docs/               the website (GitHub Pages serves this, Capacitor wraps this)
  index.html
  styles.css
  app.js
  config.js         <- your two keys go here
supabase/
  schema.sql        <- paste into Supabase SQL Editor
capacitor.config.json
package.json
.github/workflows/
  build-apk.yml     <- builds the APK on GitHub's servers
```
