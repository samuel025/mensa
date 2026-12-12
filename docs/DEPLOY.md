# Hosting the app

The web app is static; the backend is a small Node server that needs a running process.
Both read the live preprod desk from `deployments/preprod.json`, so no keys are involved.

**Backend (Render).** New Web Service from the repository, using `render.yaml`
(Node 22.13 or later, because it uses `node:sqlite`, which older 22.x releases lack; the build uses `npm install`, not `npm ci`, because the lock file was written by a newer npm than the one Render ships). Optional environment variable
`KOIOS_TOKEN` raises the chain provider's rate limit; it stays on the server.
Set `DATABASE_URL` to a Postgres connection string (we use a free Neon database) so that
desks, names, requests and payments in progress survive restarts. It is a secret: set it in
Render's dashboard only. Without it the server uses a file in `/tmp`, which is empty after
every restart.

**Frontend (Vercel).** Import the repository with the project root at the repository
root (the app imports shared code from `off-chain/`, so the root directory must not be
set to `frontend`). `vercel.json` has the install and build commands. Set one environment
variable: `VITE_API_URL` = the backend's URL, without a trailing slash.

Changes need a wallet sign-in by one of the desk's own people; reading is open to anyone
who knows a desk's wallet address. It is a demo host, so do not use it for a real treasury
(see [`SECURITY.md`](SECURITY.md)).
