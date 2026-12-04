# Run Rift Lab independently

The standalone Worker uses Rift Lab passwords and separate accounts. It runs on Cloudflare Workers with D1 for profiles, friends, messages and clip metadata, and R2 for video. The existing Sites deployment uses separate storage. A fresh installation starts with empty profiles, messages and clips.

## Cloudflare setup

From this folder, sign in to your own Cloudflare account and create the storage.

```sh
npx wrangler login
npx wrangler d1 create rift-lab
npx wrangler r2 bucket create rift-lab-clips
```

Replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc` with the database ID from the D1 command. If Wrangler asks whether to update the config automatically, keep the `DB` binding and `drizzle` migration directory. Keep the R2 bucket private. The Worker serves clips after sign-in.

Set a session signing secret, a separate password-hashing secret, and your Riot API key for live lookups.

```sh
openssl rand -hex 32
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
npx wrangler secret put RIFT_SESSION_SECRET
openssl rand -hex 32
npx wrangler secret put RIFT_PASSWORD_PEPPER
npx wrangler secret put RIOT_API_KEY
```

Generate a different hex value for each secret. Keep both existing secrets when updating an existing installation.

Open the HTTPS URL printed by Wrangler and choose **Create an account**. Each user chooses a username and password, then saves a Profile. After a friend request is accepted, both users can chat in Messages.

Existing usernames provisioned through `RIFT_ACCOUNTS` keep working. Legacy owners with `RIFT_PASSWORD_HASH` sign in as `standalone-owner`. The credential generator is available for administrators who want to provision an account in advance. Regenerate older provisioned credentials if the Cloudflare runtime rejects their original iteration count.

Cloudflare reference covers the [Worker configuration](https://developers.cloudflare.com/workers/wrangler/configuration/) and [D1 migrations](https://developers.cloudflare.com/workers/wrangler/commands/d1/).
