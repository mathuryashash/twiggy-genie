"use client";
// Landing page: what Twiggy Genie is, plus log in / sign up.
import { useEffect, useState } from "react";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

export default function Home() {
  const [me, setMe] = useState<any>(undefined);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [form, setForm] = useState<Record<string, string>>({ email: "priya@twiggy.demo", password: "twiggy-demo", city: "Bengaluru", diet: "veg", allergens: "", budget: "500", name: "", address: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/me").then(async (r) => setMe(r.ok ? (await r.json()).user : null));
  }, []);

  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const body =
      mode === "login"
        ? { email: form.email, password: form.password }
        : { ...form, allergens: form.allergens.split(",").map((s) => s.trim()).filter(Boolean), budget: Number(form.budget) };
    const r = await fetch(`/api/auth/${mode}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json();
    setBusy(false);
    if (!r.ok) return setError([data.error, ...(data.issues ?? [])].join(" · "));
    window.location.href = "/genie";
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setMe(null);
  }

  return (
    <div className="grid2" style={{ alignItems: "start" }}>
      <section>
        <h1>Order food by just saying what you want.</h1>
        <p className="muted">
          Twiggy delivers in Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. Tell <b>Genie</b> something like
          “something spicy under ₹300 in 30 minutes, no peanuts, I’m vegetarian” and it finds it, shows you the cart and
          waits for your yes.
        </p>
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Safe by design</h3>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li>Dishes with your allergens or outside your diet are never added, by Genie or by any other assistant.</li>
            <li>Nothing is ordered without a preview and your “yes”. Above ₹2,000 Genie asks again.</li>
            <li>Instructions hidden in restaurant descriptions are ignored.</li>
          </ul>
        </div>
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Use it from Claude, Cursor or any MCP client</h3>
          <p style={{ margin: 0 }}>
            Twiggy runs a remote MCP server at <code>/mcp</code>. Get a personal token on the <a href="/connect">Connect page</a>.
          </p>
        </div>
      </section>

      <section className="card">
        {me === undefined ? (
          <p className="muted">Loading…</p>
        ) : me ? (
          <>
            <h2>Hi {me.name || me.email}</h2>
            <p className="muted">
              {me.city} · {me.diet} · allergies: {me.allergens.join(", ") || "none"} · budget ₹{me.budget}
            </p>
            <div className="row">
              <a href="/genie"><button>Chat with Genie</button></a>
              <button className="secondary" onClick={logout}>Log out</button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <div className="row" style={{ marginBottom: 6 }}>
              <button type="button" className={mode === "login" ? "" : "secondary"} onClick={() => setMode("login")}>Log in</button>
              <button type="button" className={mode === "signup" ? "" : "secondary"} onClick={() => setMode("signup")}>Sign up</button>
            </div>
            {mode === "login" && (
              <p className="muted" style={{ fontSize: 13 }}>
                Demo accounts (password <code>twiggy-demo</code>): <code>priya@twiggy.demo</code> (veg, peanut allergy, Bengaluru) ·{" "}
                <code>arjun@twiggy.demo</code> (non-veg, shellfish allergy, Mumbai)
              </p>
            )}
            <label>Email</label>
            <input value={form.email} onChange={set("email")} type="email" required />
            <label>Password {mode === "signup" && "(8+ characters)"}</label>
            <input value={form.password} onChange={set("password")} type="password" required />
            {mode === "signup" && (
              <>
                <label>Name</label>
                <input value={form.name} onChange={set("name")} />
                <label>Delivery address</label>
                <input value={form.address} onChange={set("address")} placeholder="Flat, street, area" />
                <div className="grid2" style={{ gap: 10 }}>
                  <div>
                    <label>City</label>
                    <select value={form.city} onChange={set("city")}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
                  </div>
                  <div>
                    <label>Diet</label>
                    <select value={form.diet} onChange={set("diet")}>
                      <option value="veg">Vegetarian</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="jain">Jain</option>
                      <option value="nonveg">Non-veg</option>
                    </select>
                  </div>
                </div>
                <label>Allergies (comma separated: dairy, gluten, soy, peanut, tree nut, egg, shellfish)</label>
                <input value={form.allergens} onChange={set("allergens")} placeholder="peanut, dairy" />
                <label>Default budget per order (₹)</label>
                <input value={form.budget} onChange={set("budget")} type="number" min={50} />
              </>
            )}
            {error && <p className="error">{error}</p>}
            <button style={{ marginTop: 14 }} disabled={busy}>{mode === "login" ? "Log in" : "Create account"}</button>
          </form>
        )}
      </section>
    </div>
  );
}
