const $ = (id) => document.getElementById(id);
const form = $("form"), list = $("list");
let editingId = null;
let mode = "login"; // or "register"
let categoriesLoaded = false;

const money = (n) => "₹" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

class AuthError extends Error {}

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/login")) throw new AuthError("Please sign in.");
  if (!res.ok) throw new Error(data.error || "Request failed.");
  return data;
}

// ---------- Views ----------
function showAuth() {
  $("auth").hidden = false;
  $("app").hidden = true;
  $("userbar").hidden = true;
}

async function showApp(email) {
  $("who").textContent = email;
  $("userbar").hidden = false;
  $("auth").hidden = true;
  $("app").hidden = false;
  $("spentOn").value = today();
  if (!categoriesLoaded) {
    for (const c of await api("/api/categories")) {
      $("categoryId").add(new Option(c.name, c.id));
      $("filter").add(new Option(c.name, c.id));
    }
    categoriesLoaded = true;
  }
  await refresh();
}

function setMode(m) {
  mode = m;
  const reg = m === "register";
  $("auth-title").textContent = reg ? "Create an account" : "Sign in";
  $("auth-submit").textContent = reg ? "Create account" : "Sign in";
  $("switch").textContent = reg ? "I already have an account" : "Create an account";
  $("password").autocomplete = reg ? "new-password" : "current-password";
  $("hint").hidden = !reg;
  $("auth-error").textContent = "";
}

// ---------- Sign in / sign up ----------
$("switch").addEventListener("click", () => setMode(mode === "login" ? "register" : "login"));

$("auth-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("auth-error").textContent = "";
  try {
    const user = await api(mode === "register" ? "/api/register" : "/api/login", {
      method: "POST",
      body: JSON.stringify({ email: $("email").value, password: $("password").value }),
    });
    $("password").value = "";
    await showApp(user.email);
  } catch (err) {
    $("auth-error").textContent = err.message;
  }
});

$("logout").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" });
  resetForm();
  list.replaceChildren();
  setMode("login");
  showAuth();
});

// ---------- Expenses ----------
function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

async function refresh() {
  const filter = $("filter").value;
  try {
    const [items, sum] = await Promise.all([
      api(filter ? `/api/expenses?category=${filter}` : "/api/expenses"),
      api("/api/summary"),
    ]);
    $("total").textContent = money(sum.total);
    $("breakdown").replaceChildren(
      ...sum.byCategory.map((r) => {
        const s = document.createElement("span");
        s.textContent = `${r.category}: ${money(r.total)}`;
        return s;
      })
    );
    $("empty").hidden = items.length > 0;
    list.replaceChildren(...items.map(renderItem));
  } catch (err) {
    handle(err);
  }
}

function handle(err) {
  if (err instanceof AuthError) { setMode("login"); showAuth(); $("auth-error").textContent = "Your session ended. Please sign in again."; }
  else $("error").textContent = err.message;
}

function renderItem(e) {
  const li = document.createElement("li");
  li.className = "item";
  const name = Object.assign(document.createElement("div"), { className: "name", textContent: e.title });
  const amt = Object.assign(document.createElement("div"), { className: "amt", textContent: money(e.amount) });
  const meta = Object.assign(document.createElement("div"), {
    className: "meta",
    textContent: `${e.category} · ${e.spentOn}` + (e.note ? ` · ${e.note}` : ""),
  });
  const btns = document.createElement("div");
  btns.className = "btns";
  const edit = Object.assign(document.createElement("button"), { className: "link", textContent: "Edit" });
  edit.onclick = () => startEdit(e);
  const del = Object.assign(document.createElement("button"), { className: "link del", textContent: "Delete" });
  del.onclick = () => removeExpense(e);
  btns.append(edit, del);
  li.append(name, amt, meta, btns);
  return li;
}

function startEdit(e) {
  editingId = e.id;
  $("title").value = e.title;
  $("amount").value = e.amount;
  $("spentOn").value = e.spentOn;
  $("categoryId").value = e.categoryId;
  $("note").value = e.note || "";
  $("form-title").textContent = "Edit expense";
  $("save").textContent = "Save changes";
  $("cancel").hidden = false;
  $("error").textContent = "";
  form.scrollIntoView({ behavior: "smooth", block: "start" });
  $("title").focus();
}

function resetForm() {
  editingId = null;
  form.reset();
  $("spentOn").value = today();
  $("form-title").textContent = "Add an expense";
  $("save").textContent = "Add expense";
  $("cancel").hidden = true;
  $("error").textContent = "";
}

async function removeExpense(e) {
  if (!confirm(`Delete "${e.title}"?`)) return;
  try {
    await api(`/api/expenses/${e.id}`, { method: "DELETE" });
    if (editingId === e.id) resetForm();
    await refresh();
  } catch (err) {
    handle(err);
  }
}

form.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("error").textContent = "";
  const body = {
    title: $("title").value,
    amount: $("amount").value === "" ? null : Number($("amount").value),
    categoryId: Number($("categoryId").value),
    spentOn: $("spentOn").value,
    note: $("note").value,
  };
  try {
    if (editingId) await api(`/api/expenses/${editingId}`, { method: "PUT", body: JSON.stringify(body) });
    else await api("/api/expenses", { method: "POST", body: JSON.stringify(body) });
    resetForm();
    await refresh();
  } catch (err) {
    handle(err);
  }
});

$("cancel").addEventListener("click", resetForm);
$("filter").addEventListener("change", refresh);

// ---------- Start: am I already signed in? ----------
(async function init() {
  setMode("login");
  try {
    const me = await api("/api/me");
    await showApp(me.email);
  } catch {
    showAuth();
  }
})();
