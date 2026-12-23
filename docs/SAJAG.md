# Sajag → MV Company

*For MV. Sajag is your personal assistant app on your phone (its own private repository, `sajag`).
Almost everything in it stays on your phone. This page is about the one link to this app.*

When you tap **Send to MV** on an item in Sajag (a promise, a request, a follow-up), Sajag creates a
**task here**, with the client and staff you pick and the due date. Nothing else from your phone, calls,
WhatsApp or personal notes, ever comes to this app.

## One-time set-up (5 minutes)

1. **Vercel → Settings → Environment Variables**, add two:
   - `SAJAG_TOKEN`: any long random text, at least 20 characters (e.g. from a password generator).
   - `SAJAG_USER_EMAIL`: the email you log in to MV Company with. Tasks are created in your name. It must be an Admin or Partner login.
2. **Redeploy** (Deployments → ⋯ → Redeploy).
3. In **Sajag → Settings → MV app**, paste the same `SAJAG_TOKEN` and tap **Test**. It shows how many clients and staff it can see.

To cut the link at any time, delete `SAJAG_TOKEN` in Vercel and redeploy.

## Technical part

| Piece | Where |
|---|---|
| Endpoint | `src/app/api/personal/sajag/route.ts` |
| `GET` | clients (non-guest) and active staff, for Sajag's pickers |
| `POST` | `{ title, description?, dueDate? (ISO), clientId?, assignedToIds?, priority? }` → a `pending` task, assigned and notified like a normal task; the description ends with "(From Sajag)" |
| Auth | `Authorization: Bearer <SAJAG_TOKEN>`, compared in constant time; tasks are created as `SAJAG_USER_EMAIL` (must be an active Admin or Partner) |

No database change, no cron, no new tables.
