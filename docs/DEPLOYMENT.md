# Running and deploying

## Your own machine

Needs Docker with Compose, about 8 GB of free disk and 5 GB of memory for containers. Docker Desktop's default memory limit is usually enough.

```sh
git clone https://github.com/aryagupta-tech/MatterWright && cd MatterWright
cp .env.example .env        # optional: add SARVAM_API_KEY
docker compose up --build
```

Open <http://localhost:3000>. The first build downloads KiCad, OpenCascade and the Arm toolchain. On a small machine build one image at a time: `docker compose --parallel 1 build`.

Without a key the studio says "AI offline". Typed English requests are read with built-in rules, and everything after that step is the same: real board, enclosure, firmware and checks. `MW_OFFLINE=1` forces this mode even with a key.

## Settings

All are read from `.env`.

| Name | Default | Meaning |
| --- | --- | --- |
| `SARVAM_API_KEY` | empty | Turns on AI |
| `MW_OFFLINE` | empty | `1` ignores the key |
| `MW_ALLOWED_ORIGINS` | localhost | Addresses the studio is served from, separated by commas |
| `MW_COOKIE_SECURE` | empty | `1` when served over HTTPS |
| `MW_AI_DAILY_INR` | empty | Most the whole site may spend on AI in 24 hours |
| `MW_TRUST_PROXY` | `1` | Read visitor addresses from the proxy. Right for this Compose file, where the API is reachable only through the studio. Set `0` if you expose the API itself |
| `MW_DB_PASSWORD`, `MW_S3_KEY`, `MW_S3_SECRET` | local values | Change before any real deployment, before the first start |
| `CLOUDFLARE_TUNNEL_TOKEN` | empty | For the `public` profile |

Each workspace also has its own AI budget: ₹25, or ₹5 for guests.

## A public address through Cloudflare

The stack publishes ports on `127.0.0.1` only. A Cloudflare Tunnel connects outward, so no port is opened on your network. The tunnel container can reach the studio and nothing else.

1. In the Cloudflare dashboard open Zero Trust, Networks, Tunnels, and create a tunnel. Copy its token.
2. Add a public hostname to it: your address, service `HTTP`, URL `web:3000`. Cloudflare adds the DNS record.
3. In `.env`:

   ```sh
   CLOUDFLARE_TUNNEL_TOKEN=...
   MW_ALLOWED_ORIGINS=https://your.address
   MW_COOKIE_SECURE=1
   MW_AI_DAILY_INR=50
   ```

4. `docker compose --profile public up -d`

### On a small server

At its busiest the whole stack was measured at about 2.1 GB, and under 300 MB when nobody is building. It runs on a server with 2 processors, 2 GB of memory and 4 GB of swap: add `COMPOSE_FILE=docker-compose.yml:docker-compose.small.yml` to `.env` and build with `docker compose --parallel 1 build`. Builds take longer there. A design takes about a minute, or two when several people build at once. The live site runs this way. To update it:

```sh
cd ~/matterwright && git pull && docker compose --parallel 1 build && docker compose --profile public up -d
```

Run the tunnel on one machine only: two machines with the same token share the visitors, and they do not share projects.

The site is up while this machine is awake and online. To take it down: `docker compose --profile public stop tunnel`.

With `MW_COOKIE_SECURE=1`, Chrome and Firefox still accept the cookie on `localhost`; Safari does not.

## Growing beyond one machine

The API keeps no design state in memory, so Postgres and the object store can be managed services. Three things need work first: rate limits and live events are per process, the spool is a shared volume, and only one API process may run the orchestrator.

## Backup and restore

Two things hold everything: the database and the object store.

```sh
docker compose exec -T db pg_dump -U matterwright -Fc matterwright > matterwright.dump
docker run --rm -v matterwright_objects:/data:ro -v "$PWD":/out alpine tar czf /out/objects.tgz -C /data .
```

Take the database first. Files are named by their hash and never change, so files added later do no harm.

```sh
docker compose stop api
docker compose exec -T db pg_restore -U matterwright -d matterwright --clean --if-exists < matterwright.dump
docker run --rm -v matterwright_objects:/data -v "$PWD":/in alpine tar xzf /in/objects.tgz -C /data
docker compose up -d api
```

## Database migrations

They run when the API starts, each in its own transaction and under a lock, and are recorded in the `migrations` table. To add one, create the SQL file in `apps/api/src` and append it to `MIGRATIONS` in `db.ts`. Never edit one that has been released. Back up first; there are no automatic down migrations.

## Watching it

`GET /healthz` answers when the API and database work. `GET /api/v1/status`, signed in, shows engines, queue and counters. Logs are JSON lines: `docker compose logs -f api`.

## Enrolling a prototype reviewer

Migration `002-reviewer` starts with no reviewers. Old approvals remain in the database for audit, but lack a package hash and cannot unlock a build. Request a fresh review and a fresh quote. Older physical results without a named operator remain visible and cannot satisfy the gate.

1. Verify the person's identity, control of the named account, qualifications and expiry outside MatterWright. Keep the evidence in a restricted operator record. An account name or an email address alone is insufficient.
2. Use a restricted database console on the server. Bind the following psql variables to the verified account ID, the operator identity, a reference to that record and the real expiry timestamp. Never create a default credential. Confirm exactly one row was inserted.

```sql
INSERT INTO reviewer_credentials (user_id, verified_by, evidence_ref, expires_at)
SELECT id, :'operator', :'evidence_ref', :'expiry'::timestamptz
FROM users
WHERE id = :'reviewer_id' AND NOT guest AND email IS NOT NULL
RETURNING user_id, expires_at;
```

3. A project owner can grant access in **Checks → Reviewer access**. This shares the whole project with the existing account. The reviewer uses a named session through the [API](API.md). The public studio has no login page. A project role alone never qualifies someone.
4. Remove project access in Checks when the work ends. To revoke a credential across projects, record the revocation in the restricted operator log and delete that user's row from `reviewer_credentials`. Expiry or revocation invalidates dependent approvals. For a new qualification, insert a new record with the current verification time and require fresh review. Keep the operator log separate from the app database.
