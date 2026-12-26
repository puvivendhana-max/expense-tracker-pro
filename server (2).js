const express = require("express");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const path = require("path");
const { query, ready, usePg } = require("./db");

const app = express();
const PORT = process.env.PORT || 3000;
const PROD = process.env.NODE_ENV === "production";

if (PROD && !process.env.JWT_SECRET) {
  console.error("JWT_SECRET must be set in production.");
  process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET || "dev-only-secret-change-me";
const COOKIE = "token";
const WEEK = 7 * 24 * 60 * 60 * 1000;

app.set("trust proxy", 1); // the host (Render) sits behind a proxy
app.use(helmet());
app.use(express.json({ limit: "20kb" }));
app.use(cookieParser());

const send = (file) => (req, res) => res.sendFile(path.join(__dirname, file));
app.get("/", send("index.html"));
app.get("/style.css", send("style.css"));
app.get("/app.js", send("app.js"));

// ---------------- Authentication ----------------
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10); // keeps login timing similar for unknown emails

function setSession(res, userId) {
  const token = jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: "7d" });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: PROD, maxAge: WEEK });
}

function requireAuth(req, res, next) {
  try {
    req.userId = Number(jwt.verify(req.cookies[COOKIE], JWT_SECRET).sub);
    next();
  } catch {
    res.status(401).json({ error: "Please sign in." });
  }
}

// Allow only 10 failed logins per IP every 15 minutes
const fails = new Map();
function tooManyFails(ip) {
  const f = fails.get(ip);
  return f && f.reset > Date.now() && f.count >= 10;
}
function recordFail(ip) {
  const f = fails.get(ip);
  if (!f || f.reset <= Date.now()) fails.set(ip, { count: 1, reset: Date.now() + 15 * 60 * 1000 });
  else f.count++;
}

function checkCredentials(body) {
  if (typeof body !== "object" || body === null) return { error: "Request body must be a JSON object." };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = body.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };
  if (typeof password !== "string" || password.length < 8) return { error: "Password must be at least 8 characters." };
  if (Buffer.byteLength(password) > 72) return { error: "Password must be at most 72 bytes." };
  return { email, password };
}

app.post("/api/register", async (req, res, next) => {
  try {
    const c = checkCredentials(req.body);
    if (c.error) return res.status(400).json({ error: c.error });
    if ((await query("SELECT id FROM users WHERE email = ?", [c.email])).length) {
      return res.status(409).json({ error: "An account with this email already exists." });
    }
    const hash = await bcrypt.hash(c.password, 10); // only the hash is ever stored
    const [user] = await query("INSERT INTO users (email, password_hash) VALUES (?, ?) RETURNING id", [c.email, hash]);
    setSession(res, user.id);
    res.status(201).json({ email: c.email });
  } catch (e) { next(e); }
});

app.post("/api/login", async (req, res, next) => {
  try {
    if (tooManyFails(req.ip)) return res.status(429).json({ error: "Too many failed attempts. Try again in 15 minutes." });
    const c = checkCredentials(req.body);
    const [user] = c.error ? [] : await query("SELECT id, password_hash FROM users WHERE email = ?", [c.email]);
    const ok = await bcrypt.compare(c.password || "", user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) {
      recordFail(req.ip);
      return res.status(401).json({ error: "Invalid email or password." });
    }
    setSession(res, user.id);
    res.json({ email: c.email });
  } catch (e) { next(e); }
});

app.post("/api/logout", (req, res) => {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: "lax", secure: PROD });
  res.status(204).send();
});

app.get("/api/me", requireAuth, async (req, res, next) => {
  try {
    const [user] = await query("SELECT email FROM users WHERE id = ?", [req.userId]);
    if (!user) return res.status(401).json({ error: "Please sign in." });
    res.json({ email: user.email });
  } catch (e) { next(e); }
});

// ---------------- Expenses (always scoped to the signed-in user) ----------------
const SELECT = `
  SELECT e.id, e.title, e.amount_paise AS paise, e.category_id AS "categoryId",
         c.name AS category, e.spent_on AS "spentOn", e.note
  FROM expenses e JOIN categories c ON c.id = e.category_id`;

const shape = (r) => ({
  id: Number(r.id), title: r.title, amount: Number(r.paise) / 100,
  categoryId: Number(r.categoryId), category: r.category, spentOn: r.spentOn, note: r.note,
});

const getOne = async (id, userId) =>
  (await query(`${SELECT} WHERE e.id = ? AND e.user_id = ?`, [id, userId])).map(shape)[0];

function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

async function validate(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "Request body must be a JSON object." };
  const { title, amount, categoryId, spentOn, note } = body;
  if (typeof title !== "string" || title.trim() === "" || title.trim().length > 80) return { error: "title is required and must be 1 to 80 characters." };
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 10000000) return { error: "amount must be a number greater than 0 and at most 1,00,00,000." };
  const paise = Math.round(amount * 100);
  if (Math.abs(paise / 100 - amount) > 1e-9) return { error: "amount can have at most 2 decimal places." };
  if (!Number.isInteger(categoryId) || !(await query("SELECT 1 AS ok FROM categories WHERE id = ?", [categoryId])).length) return { error: "categoryId must be the id of an existing category." };
  if (typeof spentOn !== "string" || !isRealDate(spentOn)) return { error: "spentOn must be a real date in YYYY-MM-DD format." };
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 200)) return { error: "note must be text of at most 200 characters." };
  const cleanNote = typeof note === "string" && note.trim() !== "" ? note.trim() : null;
  return { value: [title.trim(), paise, categoryId, spentOn, cleanNote] };
}

const parseId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

app.get("/api/categories", requireAuth, async (req, res, next) => {
  try { res.json((await query("SELECT id, name FROM categories ORDER BY id")).map((c) => ({ id: Number(c.id), name: c.name }))); }
  catch (e) { next(e); }
});

app.get("/api/summary", requireAuth, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT c.name AS category, SUM(e.amount_paise) AS paise
       FROM expenses e JOIN categories c ON c.id = e.category_id
       WHERE e.user_id = ? GROUP BY c.id, c.name ORDER BY paise DESC`, [req.userId]);
    const byCategory = rows.map((r) => ({ category: r.category, total: Number(r.paise) / 100 }));
    const total = Math.round(byCategory.reduce((s, r) => s + r.total * 100, 0)) / 100;
    res.json({ total, byCategory });
  } catch (e) { next(e); }
});

app.get("/api/expenses", requireAuth, async (req, res, next) => {
  try {
    let sql = `${SELECT} WHERE e.user_id = ?`;
    const params = [req.userId];
    if (req.query.category !== undefined) {
      const id = parseId(req.query.category);
      if (!id) return res.status(400).json({ error: "category must be a category id." });
      sql += " AND e.category_id = ?";
      params.push(id);
    }
    res.json((await query(`${sql} ORDER BY e.spent_on DESC, e.id DESC`, params)).map(shape));
  } catch (e) { next(e); }
});

app.get("/api/expenses/:id", requireAuth, async (req, res, next) => {
  try {
    const row = await getOne(parseId(req.params.id), req.userId);
    if (!row) return res.status(404).json({ error: "Expense not found." });
    res.json(row);
  } catch (e) { next(e); }
});

app.post("/api/expenses", requireAuth, async (req, res, next) => {
  try {
    const { error, value } = await validate(req.body);
    if (error) return res.status(400).json({ error });
    const [row] = await query(
      "INSERT INTO expenses (user_id, title, amount_paise, category_id, spent_on, note) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      [req.userId, ...value]);
    res.status(201).location(`/api/expenses/${row.id}`).json(await getOne(Number(row.id), req.userId));
  } catch (e) { next(e); }
});

app.put("/api/expenses/:id", requireAuth, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id || !(await getOne(id, req.userId))) return res.status(404).json({ error: "Expense not found." });
    const { error, value } = await validate(req.body);
    if (error) return res.status(400).json({ error });
    await query(
      "UPDATE expenses SET title = ?, amount_paise = ?, category_id = ?, spent_on = ?, note = ? WHERE id = ? AND user_id = ?",
      [...value, id, req.userId]);
    res.json(await getOne(id, req.userId));
  } catch (e) { next(e); }
});

app.delete("/api/expenses/:id", requireAuth, async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    const gone = id ? await query("DELETE FROM expenses WHERE id = ? AND user_id = ? RETURNING id", [id, req.userId]) : [];
    if (!gone.length) return res.status(404).json({ error: "Expense not found." });
    res.status(204).send();
  } catch (e) { next(e); }
});

app.use((req, res) => res.status(404).json({ error: "Route not found." }));

app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON in request body." });
  console.error(err);
  res.status(500).json({ error: "Something went wrong on the server." });
});

if (require.main === module) {
  ready
    .then(() => app.listen(PORT, () => console.log(`Running at http://localhost:${PORT} (${usePg ? "PostgreSQL" : "SQLite"})`)))
    .catch((e) => { console.error("Could not start:", e.message); process.exit(1); });
}

module.exports = app;
