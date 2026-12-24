# Untappd Friends Tracker

A lightweight, zero-dependency Node.js web app themed after **Untappd.com** that searches and tracks your friends' check-in counts, avatars, stats, and latest pours directly from public `untappd.com/user/<username>` profile pages — ready to run locally or deploy straight to **Vercel**.

## Features

- **Clean Main Screen**: Focused crew KPI ribbon + full-height **Friends Taplist** scrolling window with custom amber scrollbars, live filtering, sorting (**Total**, **Unique**, **Badges**, **Name**), **Compact** toggle, and hover-pausing **Auto-Scroll**.
- **Dedicated Search Modal**: Click **Find Friends** (or `Ctrl+K`) to look up Untappd members by username, `@handle`, full profile URL, or comma-separated list — plus an optional **API Import** tab.
- **Dual Persistence**: Uses local JSON (`data/friends.json`) when running locally and browser `localStorage` automatically when deployed to Vercel.

## Deploy to Vercel

```bash
cd untappd-tracker
vercel --prod
```

*(Optional)* If Untappd ever rate-limits Vercel's cloud IP, you can add `UNTAPPD_CLIENT_ID` and `UNTAPPD_CLIENT_SECRET` in your Vercel Project Settings -> Environment Variables; `/api/lookup` will automatically fall back to the official Untappd API v4.

## Run Locally

```bash
cd untappd-tracker
npm start
```

Open [http://127.0.0.1:3456](http://127.0.0.1:3456).

## Run Tests

```bash
cd untappd-tracker
npm test
```
