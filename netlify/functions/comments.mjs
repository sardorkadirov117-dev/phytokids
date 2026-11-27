// Отзывы Antimetil — хранятся во встроенном хранилище Netlify (Netlify Blobs).
// Никаких внешних баз и настроек не нужно.
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const MAX_SHOW = 100;   // сколько последних отзывов показывать
const MAX_KEEP = 1000;  // сколько хранить максимум
const MIN_DELAY = 30;   // секунд между отзывами с одного адреса

const json = (code, data) =>
  new Response(JSON.stringify(data), {
    status: code,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

export default async (req, context) => {
  const store = getStore({ name: "comments", consistency: "strong" });
  const data = (await store.get("all", { type: "json" })) || { comments: [], ips: {} };
  if (!data.ips) data.ips = {};

  // ---------- Чтение ----------
  if (req.method === "GET") {
    const list = data.comments.slice(0, MAX_SHOW).map(({ id, name, text, rating, created }) => ({
      id, name, text, rating, created,               // ключ удаления наружу не отдаём
    }));
    return json(200, { comments: list });
  }
  if (req.method !== "POST") return json(405, { error: "method" });

  let body;
  try { body = await req.json(); } catch { return json(400, { error: "bad request" }); }

  // ---------- Добавление ----------
  if (body.action === "add") {
    const name = String(body.name || "").trim();
    const text = String(body.text || "").trim();
    const rating = parseInt(body.rating, 10);
    if (!name || !text || name.length > 50 || text.length > 1000 || !(rating >= 1 && rating <= 5)) {
      return json(400, { error: "invalid" });
    }

    const now = Math.floor(Date.now() / 1000);
    const ip = sha(context.ip || req.headers.get("x-nf-client-connection-ip") || "");
    if (data.ips[ip] && now - data.ips[ip] < MIN_DELAY) return json(429, { error: "too fast" });
    for (const k of Object.keys(data.ips)) if (now - data.ips[k] > 3600) delete data.ips[k];
    data.ips[ip] = now;

    const id = crypto.randomBytes(8).toString("hex");
    const key = crypto.randomBytes(16).toString("hex");   // секретный ключ удаления — получает только автор
    const comment = { id, name, text, rating, created: now };
    data.comments.unshift({ ...comment, keyHash: sha(key) });
    data.comments = data.comments.slice(0, MAX_KEEP);
    await store.setJSON("all", data);
    return json(200, { comment, deleteKey: key });
  }

  // ---------- Удаление (только с ключом автора) ----------
  if (body.action === "delete") {
    const i = data.comments.findIndex((c) => c.id === String(body.id || ""));
    if (i === -1) return json(404, { error: "not found" });
    const given = Buffer.from(sha(body.key || ""));
    const stored = Buffer.from(data.comments[i].keyHash);
    if (given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) {
      return json(403, { error: "not yours" });
    }
    data.comments.splice(i, 1);
    await store.setJSON("all", data);
    return json(200, { ok: true });
  }

  return json(400, { error: "unknown action" });
};

export const config = { path: "/api/comments" };
