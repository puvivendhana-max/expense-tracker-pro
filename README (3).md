# Expense Tracker Pro: authenticated app, deployed

Capstone (Task 04) of the UpStartInterns Full Stack Development track. A full app where people create an account, sign in, and **only ever see their own expenses**.

**Live app:** https://REPLACE-WITH-YOUR-RENDER-URL.onrender.com

> The free host puts the app to sleep after 15 minutes without visitors. The first visit after that can take about a minute to load. This is normal for a free tier.

## What it does
- Create an account and sign in with email and password.
- Add, edit, delete and filter your own expenses. See your total and a breakdown by category.
- Sign out. Your data is still there next time you sign in.

## How it meets the brief
| Requirement | How |
|---|---|
| Login with hashed passwords | Passwords are hashed with **bcrypt** before storage. Plain-text passwords are never stored or logged. Sessions use a signed token in an `httpOnly`, `SameSite=Lax` cookie (and `Secure` in production). |
| Data scoped to the signed-in user | Every expense query filters on the user id taken from the session, never from the request. Another user's expense returns 404, the same as a record that does not exist. |
| Deployed on a free tier with a public URL | Web app on **Render** (free web service), data in **Neon** (free PostgreSQL). Steps below. |
| Live URL plus a repo with setup instructions | The live URL is at the top of this file. Setup is below. |

## Run it on your computer
Requires [Node.js](https://nodejs.org) 18 or newer. No database setup is needed: it uses a local SQLite file.

```bash
git clone https://github.com/puvivendhana-max/expense-tracker-pro.git
cd expense-tracker-pro
npm install
npm start
```

Open **http://localhost:3000**, create an account and add an expense. Run `npm test` for the automated checks (21 checks, including a test that a second user cannot see, edit or delete the first user's data).

## Deploy it (free)
The deployed app uses PostgreSQL, because free web hosts wipe local files on every restart, so a SQLite file would lose all data.

**1. Create the database on Neon**
1. Sign up at [neon.com](https://neon.com) (free plan, no credit card).
2. Create a project and copy its **connection string**. It starts with `postgresql://`.

**2. Create the web service on Render**
1. Sign up at [render.com](https://render.com) with your GitHub account (free web services need no credit card).
2. Tap **New**, then **Web Service**, and pick this repository.
3. Settings:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
4. Under **Environment Variables**, add:

| Name | Value |
|---|---|
| `DATABASE_URL` | the Neon connection string |
| `JWT_SECRET` | a long random string (at least 32 characters) |
| `NODE_ENV` | `production` |

5. Deploy. When it finishes, Render shows your public URL (`https://<name>.onrender.com`). Put it at the top of this README.

The tables and starter categories are created automatically on first start.

## Project structure
- `server.js`: Express API, authentication, validation
- `db.js`: database layer (SQLite locally, PostgreSQL when `DATABASE_URL` is set)
- `index.html`, `style.css`, `app.js`: frontend (sign-in view and expense view)
- `test.js`: automated checks
- `package.json`: dependencies and scripts

## Schema
- `users`: `id`, `email` (unique), `password_hash`, `created_at`
- `categories`: `id`, `name` (unique). Shared lookup list.
- `expenses`: `id`, `user_id` (links to `users`, deleted with the user), `title`, `amount_paise`, `category_id`, `spent_on`, `note`, `created_at`. Money is stored in whole paise, never as decimals.

## Security decisions
- **bcrypt** with a per-password salt. Login gives the same generic error for a wrong password and an unknown email, and takes similar time for both.
- **Failed-login limit:** 10 failed attempts per IP per 15 minutes returns 429.
- **Validation before storing:** email format, password length (8 to 72 bytes), and for expenses the title, amount (above 0, 2 decimals at most), category, a real calendar date and note length.
- **All SQL uses parameters**, and the page builds the list with `textContent`, so user text cannot inject SQL or HTML. Security headers come from `helmet`.
- The app refuses to start in production without `JWT_SECRET`.
- No secrets are in the repository. `.gitignore` excludes `.env` and database files.

## Known limits
- No password reset or email verification (they need an email service).
- Sessions last 7 days and cannot be revoked server-side before that, except by signing out in the browser.
- The free database and web host sleep when idle, so the first request after a break is slow.
