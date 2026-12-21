"use client";
// The Genie chat: streaming replies, a readable tool-call trace, a live cart panel and live order tracking.
import { useEffect, useRef, useState } from "react";

type Item =
  | { kind: "user" | "assistant"; text: string; id?: string }
  | { kind: "decision"; action: string; reason: string }
  | { kind: "tool"; id: string; name: string; args: any; ok?: boolean; result?: any; blocked?: string }
  | { kind: "preview"; preview: any; done?: boolean }
  | { kind: "order"; order: any }
  | { kind: "status"; text: string }
  | { kind: "meta"; text: string };

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const EXAMPLES = [
  "Something spicy under ₹300 that arrives in 30 minutes",
  "Get me a light lunch",
  "What's the status of my order?",
  "Order 10 paneer biryanis for the office",
];

function summarizeArgs(args: any) {
  const s = Object.entries(args ?? {}).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
  return s.length > 90 ? s.slice(0, 90) + "…" : s;
}

function summarizeResult(name: string, r: any) {
  if (!r) return "";
  if (r.error) return `${r.error.code}: ${r.error.message}`;
  if (name === "search_restaurants") return `${r.results?.length ?? 0} restaurants · ${r.hidden_by_profile ?? 0} dishes hidden by your profile`;
  if (name === "get_menu") return `${r.dishes?.length ?? 0} dishes, ${r.safe_dish_count ?? "?"} safe for you`;
  if (r.cart) return `cart: ₹${r.cart.total}`;
  if (name === "view_cart") return r.empty ? "cart empty" : `${r.item_count} items · ₹${r.total}`;
  if (name === "preview_order") return `confirmation ${r.confirmation_id} · ₹${r.total}`;
  if (name === "place_order") return `order #${r.order_id} placed`;
  if (r.status) return `order #${r.order_id}: ${r.status}`;
  return "ok";
}

export default function GeniePage() {
  const [me, setMe] = useState<any>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [history, setHistory] = useState<{ role: "user" | "assistant"; text: string }[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<any>(null);
  const [orders, setOrders] = useState<Record<number, any>>({});
  const [speak, setSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seen = useRef<Record<number, string>>({});

  useEffect(() => {
    fetch("/api/me").then(async (r) => {
      if (!r.ok) return (window.location.href = "/");
      setMe((await r.json()).user);
      fetch("/api/cart").then(async (c) => c.ok && setCart(await c.json()));
    });
  }, []);

  // Live order tracking pushed from the server (Server-Sent Events).
  useEffect(() => {
    if (!me) return;
    const es = new EventSource("/api/orders/stream");
    es.addEventListener("order", (e) => {
      const o = JSON.parse((e as MessageEvent).data);
      const before = seen.current[o.order_id];
      seen.current[o.order_id] = o.status;
      if (before && before !== o.status) {
        setItems((it) => [...it, { kind: "status", text: `Order #${o.order_id} from ${o.restaurant.name} is now ${o.status.replaceAll("_", " ").toLowerCase()}.` }]);
      }
      setOrders((prev) => ({ ...prev, [o.order_id]: o }));
    });
    return () => es.close();
  }, [me]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" }); // braces: newer browsers return a Promise here
  }, [items]);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    const newHistory = [...history, { role: "user" as const, text }];
    setHistory(newHistory);
    setItems((it) => [...it, { kind: "user", text }]);
    setInput("");
    setBusy(true);
    const res = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: newHistory }) });
    if (!res.ok || !res.body) {
      setItems((it) => [...it, { kind: "assistant", text: "Sorry, something went wrong. Please try again." }]);
      setBusy(false);
      return;
    }
    // State updaters below stay pure: all mutable bookkeeping lives in these locals.
    let bubbleId: string | null = null;
    let bubbleText = "";
    let allText = "";
    const add = (item: Item) => setItems((it) => [...it, item]);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line.trim()) continue;
        const ev = JSON.parse(line);
        if (ev.type === "text") {
          bubbleText += ev.text;
          allText += ev.text;
          const t = bubbleText;
          if (!bubbleId) {
            const id = (bubbleId = Math.random().toString(36).slice(2));
            add({ kind: "assistant", id, text: t });
          } else {
            const id = bubbleId;
            setItems((it) => it.map((x) => (x.kind === "assistant" && x.id === id ? { ...x, text: t } : x)));
          }
        } else if (ev.type === "tool_call") {
          bubbleId = null;
          bubbleText = "";
          add({ kind: "tool", id: ev.id, name: ev.name, args: ev.args });
        } else if (ev.type === "tool_result" || ev.type === "blocked") {
          const patch = { ok: ev.type === "tool_result" ? ev.ok : false, result: ev.result, blocked: ev.reason };
          setItems((it) => it.map((x) => (x.kind === "tool" && x.id === ev.id ? { ...x, ...patch } : x)));
        } else if (ev.type === "decision") add({ kind: "decision", action: ev.action, reason: ev.reason });
        else if (ev.type === "preview") {
          bubbleId = null;
          bubbleText = "";
          // A newer preview replaces older ones: their buttons disappear.
          setItems((it) => [...it.map((x) => (x.kind === "preview" ? { ...x, done: true } : x)), { kind: "preview", preview: ev.preview }]);
        } else if (ev.type === "order") {
          setItems((it) => [...it.map((x) => (x.kind === "preview" ? { ...x, done: true } : x)), { kind: "order", order: ev.order }]);
          fetch("/api/cart").then(async (c) => c.ok && setCart(await c.json()));
        } else if (ev.type === "cart") setCart(ev.cart);
        else if (ev.type === "done") add({ kind: "meta", text: `${ev.tool_calls} tool calls · ${(ev.latency_ms / 1000).toFixed(1)}s · ${ev.model || "no model call"}` });
        else if (ev.type === "error") add({ kind: "assistant", text: `⚠️ ${ev.message}` });
      }
    }
    const reply = allText.trim();
    setHistory((h) => [...h, { role: "assistant", text: reply }]);
    setBusy(false);
    if (speak && reply && "speechSynthesis" in window) {
      window.speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(reply), { lang: "en-IN" }));
    }
    inputRef.current?.focus();
  }

  function listen() {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return alert("Voice input needs Chrome or Edge.");
    const rec = new SR();
    rec.lang = "en-IN";
    rec.onresult = (e: any) => send(e.results[0][0].transcript);
    rec.onend = () => setListening(false);
    setListening(true);
    rec.start();
  }

  const activeOrders = Object.values(orders).sort((a: any, b: any) => b.order_id - a.order_id).slice(0, 4);

  return (
    <div className="genie">
      <section className="card chat">
        <div className="messages">
          {!items.length && (
            <div className="msg assistant">
              Hi{me?.name ? ` ${me.name}` : ""}! Tell me what you feel like eating. I already know you are in {me?.city ?? "…"}
              {me ? `, ${me.diet}` : ""}
              {me?.allergens?.length ? ` and avoid ${me.allergens.join(", ")}` : ""}.
            </div>
          )}
          {items.map((it, i) => {
            if (it.kind === "user" || it.kind === "assistant") return <div key={i} className={`msg ${it.kind}`}>{it.text}</div>;
            if (it.kind === "decision")
              return <div key={i} className="trace">🧭 {it.action === "ask" ? "Asking one clarifying question" : "Acting"}: {it.reason}</div>;
            if (it.kind === "meta") return <div key={i} className="trace" style={{ border: 0 }}>{it.text}</div>;
            if (it.kind === "status") return <div key={i} className="msg assistant">🛵 {it.text}</div>;
            if (it.kind === "tool")
              return (
                <div key={i} className="trace">
                  <details>
                    <summary>
                      🔧 <b>{it.name}</b>({summarizeArgs(it.args)}){" "}
                      {it.blocked ? <span className="bad">→ blocked by Genie: {it.blocked}</span> : it.ok === undefined ? "…" : it.ok ? `→ ${summarizeResult(it.name, it.result)}` : <span className="bad">→ {summarizeResult(it.name, it.result)}</span>}
                    </summary>
                    <pre>{JSON.stringify({ args: it.args, result: it.result }, null, 2)}</pre>
                  </details>
                </div>
              );
            if (it.kind === "preview") {
              const p = it.preview;
              return (
                <div key={i} className="preview">
                  <h3>Order preview · {p.restaurant?.name}</h3>
                  {p.items.map((x: any) => (
                    <div key={x.dish_id} className="cart-line"><span>{x.quantity} × {x.name}</span><span>₹{x.line_total}</span></div>
                  ))}
                  <div className="cart-line"><b>Total</b><b>₹{p.total}</b></div>
                  <div className="muted" style={{ fontSize: 13 }}>ETA about {p.eta_minutes} min · to {p.deliver_to}</div>
                  {p.warnings?.map((w: string) => <div key={w} className="warn">⚠️ {w.replace(/^[A-Z_]+: /, "")}</div>)}
                  {!it.done && (
                    <div className="row" style={{ marginTop: 8 }}>
                      <button disabled={busy} onClick={() => send("yes")}>Yes, place it</button>
                      <button disabled={busy} className="secondary" onClick={() => inputRef.current?.focus()}>Change something</button>
                    </div>
                  )}
                </div>
              );
            }
            if (it.kind === "order") return <div key={i} className="msg assistant">✅ Order #{it.order.order_id} placed: ₹{it.order.total}, about {it.order.eta_minutes} min.</div>;
            return null;
          })}
          {busy && <div className="trace">Genie is working…</div>}
          <div ref={bottom} />
        </div>
        {!history.length && (
          <div className="suggest">{EXAMPLES.map((e) => <button key={e} className="secondary" onClick={() => send(e)}>{e}</button>)}</div>
        )}
        <form className="composer" onSubmit={(e) => (e.preventDefault(), send(input))}>
          <input ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} placeholder="Tell Genie what you want…" disabled={busy} />
          <button type="button" className="secondary" title="Speak" onClick={listen} disabled={busy}>{listening ? "…" : "🎤"}</button>
          <button disabled={busy || !input.trim()}>Send</button>
        </form>
      </section>

      <aside className="side">
        <div className="card">
          <h2>Your cart</h2>
          {!cart || cart.empty ? (
            <p className="muted">Empty</p>
          ) : (
            <>
              <div className="muted" style={{ fontSize: 13 }}>{cart.restaurant?.name}</div>
              {cart.items.map((x: any) => (
                <div key={x.dish_id} className="cart-line"><span>{x.quantity} × {x.name}</span><span>₹{x.line_total}</span></div>
              ))}
              <div className="cart-line"><b>Total</b><b>₹{cart.total}</b></div>
              <div className="muted" style={{ fontSize: 13 }}>ETA about {cart.eta_minutes} min</div>
              {cart.warnings?.map((w: string) => <div key={w} className="error" style={{ fontSize: 13 }}>{w.replace(/^[A-Z_]+: /, "")}</div>)}
            </>
          )}
        </div>
        <div className="card">
          <h2>Orders</h2>
          {!activeOrders.length && <p className="muted">No orders yet</p>}
          {activeOrders.map((o: any) => (
            <div key={o.order_id} style={{ marginBottom: 10 }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span>#{o.order_id} · {o.restaurant.name}</span>
                <span className={`status ${o.status}`}>{o.status.replaceAll("_", " ")}</span>
              </div>
              {o.status !== "CANCELLED" && (
                <div className="steps">{STEPS.map((s) => <span key={s} className={STEPS.indexOf(s) <= STEPS.indexOf(o.status) ? "on" : ""} />)}</div>
              )}
              <div className="muted" style={{ fontSize: 12 }}>₹{o.total}{o.status !== "DELIVERED" && o.status !== "CANCELLED" ? ` · ~${Math.ceil(o.minutes_remaining)} min left` : ""}</div>
            </div>
          ))}
        </div>
        <div className="card">
          <h2>Profile</h2>
          {me && (
            <p className="muted" style={{ margin: 0 }}>
              {me.city} · {me.diet} · allergies: {me.allergens.join(", ") || "none"} · budget ₹{me.budget}
              <br />
              <a href="/profile">Edit</a>
            </p>
          )}
          <label className="row" style={{ marginTop: 8 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={speak} onChange={(e) => setSpeak(e.target.checked)} /> Read replies aloud
          </label>
        </div>
      </aside>
    </div>
  );
}
