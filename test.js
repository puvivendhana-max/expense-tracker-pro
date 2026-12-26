// End-to-end checks. Run with: npm test
// Uses a throwaway SQLite file, so your real data is never touched.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const DB = path.join(os.tmpdir(), `capstone-test-${Date.now()}.db`);
const PORT = 3997;
const base = `http://localhost:${PORT}`;
let server;
let failed = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = async () => {
  server = spawn("node", ["server.js"], { env: { ...process.env, PORT, DB_PATH: DB, DATABASE_URL: "" }, stdio: "ignore" });
  await sleep(1500);
};
const stop = async () => { server.kill(); await sleep(300); };
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed++; };

// A tiny browser: remembers the session cookie between calls
function client() {
  let cookie = "";
  return async (method, p, body) => {
    const res = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.startsWith("token=;") ? "" : set.split(";")[0];
    return res;
  };
}

const good = { title: "Lunch", amount: 120.5, categoryId: 1, spentOn: "2026-12-20", note: "thali" };

(async () => {
  await start();
  const anon = client(), a = client(), b = client();

  // --- Sign-in rules ---
  let r = await anon("GET", "/api/expenses");
  check("Expenses without signing in -> 401", r.status === 401);
  r = await anon("POST", "/api/register", { email: "not-an-email", password: "longenough1" });
  check("Register with bad email -> 400", r.status === 400);
  r = await anon("POST", "/api/register", { email: "a@example.com", password: "short" });
  check("Register with short password -> 400", r.status === 400);
  r = await a("POST", "/api/register", { email: "Asha@Example.com", password: "asha-password-1" });
  check("Register user A -> 201 and signed in", r.status === 201 && (await a("GET", "/api/me")).status === 200);
  r = await anon("POST", "/api/register", { email: "asha@example.com", password: "another-pass-1" });
  check("Register same email again -> 409", r.status === 409);
  r = await anon("POST", "/api/login", { email: "asha@example.com", password: "wrong-password" });
  check("Login with wrong password -> 401", r.status === 401);
  r = await anon("POST", "/api/login", { email: "nobody@example.com", password: "whatever-123" });
  check("Login with unknown email -> 401", r.status === 401);

  // --- User A creates data ---
  r = await a("POST", "/api/expenses", good);
  const created = await r.json();
  check("User A creates an expense -> 201", r.status === 201 && created.amount === 120.5);
  r = await a("POST", "/api/expenses", { ...good, amount: -5 });
  check("Invalid expense is rejected -> 400", r.status === 400);

  // --- User B must not see or touch A's data ---
  await b("POST", "/api/register", { email: "bala@example.com", password: "bala-password-1" });
  r = await b("GET", "/api/expenses");
  check("User B's list is empty (cannot see A's data)", (await r.json()).length === 0);
  r = await b("GET", `/api/expenses/${created.id}`);
  check("User B reading A's expense -> 404", r.status === 404);
  r = await b("PUT", `/api/expenses/${created.id}`, { ...good, title: "Hacked" });
  check("User B editing A's expense -> 404", r.status === 404);
  r = await b("DELETE", `/api/expenses/${created.id}`);
  check("User B deleting A's expense -> 404", r.status === 404);
  r = await b("GET", "/api/summary");
  check("User B's total is 0", (await r.json()).total === 0);
  r = await a("GET", `/api/expenses/${created.id}`);
  check("A's expense is still intact", (await r.json()).title === "Lunch");

  // --- Update, restart, persistence ---
  r = await a("PUT", `/api/expenses/${created.id}`, { ...good, title: "Dinner" });
  check("User A edits own expense -> 200", r.status === 200 && (await r.json()).title === "Dinner");

  await stop();
  await start();
  const a2 = client();
  r = await a2("POST", "/api/login", { email: "asha@example.com", password: "asha-password-1" });
  check("Login after restart -> 200", r.status === 200);
  r = await a2("GET", "/api/expenses");
  const after = await r.json();
  check("Data survives a restart", after.length === 1 && after[0].title === "Dinner");

  // --- Logout ---
  r = await a2("POST", "/api/logout");
  check("Logout -> 204 and access ends", r.status === 204 && (await a2("GET", "/api/me")).status === 401);

  // --- Delete ---
  const a3 = client();
  await a3("POST", "/api/login", { email: "asha@example.com", password: "asha-password-1" });
  r = await a3("DELETE", `/api/expenses/${created.id}`);
  check("User A deletes own expense -> 204", r.status === 204);

  await stop();

  // --- Passwords are hashed in the database ---
  const Database = require("better-sqlite3");
  const db = new Database(DB, { readonly: true });
  const users = db.prepare("SELECT email, password_hash FROM users").all();
  db.close();
  check("Passwords are stored as bcrypt hashes, not plain text",
    users.length === 2 && users.every((u) => u.password_hash.startsWith("$2") && !u.password_hash.includes("password")));

  for (const f of [DB, DB + "-wal", DB + "-shm"]) fs.rmSync(f, { force: true });
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
})();
