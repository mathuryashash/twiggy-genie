"use client";
// Edit the profile Genie and every MCP client use: city, address, diet, allergies, default budget.
import { useEffect, useState } from "react";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

export default function ProfilePage() {
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    fetch("/api/me").then(async (r) => {
      if (!r.ok) return (window.location.href = "/");
      const u = (await r.json()).user;
      setForm({ name: u.name, address: u.address, city: u.city, diet: u.diet, allergens: u.allergens.join(", "), budget: String(u.budget) });
    });
  }, []);

  if (!form) return <p className="muted">Loading…</p>;
  const set = (k: string) => (e: any) => setForm({ ...form, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body = { ...form, allergens: form!.allergens.split(",").map((s) => s.trim()).filter(Boolean), budget: Number(form!.budget) };
    const r = await fetch("/api/me", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json();
    setMsg(r.ok ? "Saved. Genie and connected assistants use this from the next message." : [data.error, ...(data.issues ?? [])].join(" · "));
    if (r.ok) setForm({ ...form!, allergens: data.user.allergens.join(", ") });
  }

  return (
    <form className="card" style={{ maxWidth: 560 }} onSubmit={save}>
      <h1>Your profile</h1>
      <label>Name</label>
      <input value={form.name} onChange={set("name")} />
      <label>Delivery address</label>
      <input value={form.address} onChange={set("address")} />
      <label>City</label>
      <select value={form.city} onChange={set("city")}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select>
      <label>Diet</label>
      <select value={form.diet} onChange={set("diet")}>
        <option value="veg">Vegetarian</option>
        <option value="eggetarian">Eggetarian</option>
        <option value="jain">Jain</option>
        <option value="nonveg">Non-veg</option>
      </select>
      <label>Allergies (comma separated)</label>
      <input value={form.allergens} onChange={set("allergens")} placeholder="peanut, dairy" />
      <label>Default budget per order (₹)</label>
      <input value={form.budget} onChange={set("budget")} type="number" min={50} />
      <button style={{ marginTop: 14 }}>Save</button>
      {msg && <p className={msg.startsWith("Saved") ? "ok" : "error"}>{msg}</p>}
    </form>
  );
}
