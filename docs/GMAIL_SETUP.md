# Connect Gmail

The agent needs two Gmail permissions:

* **gmail.compose**: create drafts, and send an email when you press Send on it in the dashboard.
* **gmail.readonly**: see when you sent a draft and whether the company replied.

It never sends anything on its own: an email goes out only when you press Send on it. You set up the Google side yourself, below, about 15 minutes, once. The app does not create Google accounts, projects or credentials.

Do every step while signed in to the **new name-based Gmail** you will send applications from (for example `kartik.kuhar.dev@gmail.com`). Your other Google accounts stay out of it.

## 1. Create a Google Cloud project

1. Open https://console.cloud.google.com and check the avatar at the top right. It must be the new Gmail. Accept the terms if asked.
2. Click the project picker at the top left (it may say "Select a project"), then **New project**.
3. Project name: `job-outreach`. Location: "No organization". Click **Create**.
4. When the notification appears, click **Select project**. Make sure `job-outreach` is shown at the top.

## 2. Enable the Gmail API

1. Left menu: **APIs & Services**, then **Library**.
2. Search `Gmail API`, open it, click **Enable**.

## 3. Set up the consent screen

1. Left menu: **APIs & Services**, then **OAuth consent screen**. On newer consoles this opens **Google Auth Platform**. Click **Get started**.
2. **App information**: App name `Job Outreach (personal)`, User support email: your new Gmail. Click **Next**.
3. **Audience**: choose **External**. Click **Next**.
4. **Contact information**: your new Gmail. Click **Next**.
5. Tick the agreement box, click **Continue**, then **Create**.
6. Open **Audience** (left menu). Under **Test users**, click **Add users**, enter your new Gmail and click **Save**.
7. Open **Data Access** (left menu), then **Add or remove scopes**. In the filter, type `gmail`. Tick:
   * `.../auth/gmail.compose`
   * `.../auth/gmail.readonly`

   Click **Update**, then **Save** at the bottom of the page.

## 4. Create the OAuth client (Desktop app)

1. Open **Clients** (left menu; on older consoles: **Credentials**, then **Create credentials**, then **OAuth client ID**).
2. Click **Create client**. Application type: **Desktop app**. Name: `job-outreach-local`. Click **Create**.
3. Copy the **Client ID** and **Client secret**. Keep them private and never commit them.

## 5. Put the values in `.env`

In the project folder, copy `.env.example` to `.env` and set:

```
MOCK_MODE=0
ANTHROPIC_API_KEY=sk-ant-...            # your own key for this project
GOOGLE_OAUTH_CLIENT_ID=1234-abc.apps.googleusercontent.com
GOOGLE_OAUTH_CLIENT_SECRET=GOCSPX-...
TOKEN_ENC_KEY=<64 hex chars>             # node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
FROM_EMAIL=kartik.kuhar.dev@gmail.com    # the new Gmail
ADMIN_PASSWORD=<a long password>
SESSION_SECRET=<64 random hex chars>
```

Then run:

```bash
docker compose down -v        # only the first time: removes the mock demo data
docker compose up -d --build
```

## 6. Connect

1. Open http://localhost:8209/settings and sign in.
2. Click **Connect Gmail**.
3. Pick your new Gmail.
4. Google shows **"Google hasn't verified this app"**. This is expected: it is your own private app. Click **Advanced**, then **Go to Job Outreach (personal) (unsafe)**.
5. Tick **both** boxes (create drafts, and read your email) and click **Continue**.
6. You land back on Settings with "Gmail connected". The refresh token is stored encrypted in Postgres.

Test it: open any company in **Email ready** and click **Create Gmail draft**. The draft appears in Gmail, in **Drafts**, with the resume attached. Send it from Gmail, or press **Send** on the company page.

## Keeping the connection alive

While the consent screen is in **Testing**, Google expires the connection after **7 days**. You have two options:

* **Reconnect weekly.** On Settings, click **Connect Gmail** again. It takes 20 seconds.
* **Publish the app for yourself.** Go to Google Auth Platform, then **Audience**, then **Publish app**, and confirm. You do not need to submit for verification for a personal app that only you use. You will keep seeing the "unverified app" warning when you connect, but the connection no longer expires after 7 days.

## Troubleshooting

| Message | Fix |
|---|---|
| `redirect_uri_mismatch` | The app uses `http://127.0.0.1:8209/oauth/google/callback`, which Desktop clients allow. If Google still refuses it, create a client of type **Web application** instead, add exactly that URL under **Authorized redirect URIs**, and put the new ID and secret in `.env`. |
| `access_denied` / "app is being tested" | Add your Gmail under **Audience**, then **Test users**. |
| "Scope not granted" | Connect again and tick both Gmail boxes. |
| Drafts stop appearing after a week, or `invalid_grant` | The 7-day testing expiry. Reconnect, or publish the app (above). |
| "Resume PDF not found" | `RESUME_DIR` in `.env` must point to the folder that holds the PDF (default `C:/Users/Kartik/OneDrive/Desktop/Kartik Resume`), and `RESUME_FILE` must be the file name. |

## Revoking access

Visit https://myaccount.google.com/permissions with the new Gmail and remove "Job Outreach (personal)". You can also click **Disconnect Gmail** on the Settings page, which deletes the stored token.
