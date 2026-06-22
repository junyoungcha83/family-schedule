// 가족스케줄 동기화 API — Cloudflare Worker + KV
// 가족코드(code)로 버킷 구분, 비밀번호(pw)로 읽기/쓰기 게이트.
// 이벤트/구성원은 '단위 op'로 갱신 → 동시 편집 시 통째 덮어쓰기 방지.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS },
  });
}

async function sha(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("famsched:" + s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const norm = (s) => (s || "").trim().toLowerCase();
const pub = (d) => ({ exists: true, members: d.members, events: d.events, rev: d.rev, updated: d.updated });

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(req.url);

    // ── 읽기 ──
    if (req.method === "GET") {
      const code = norm(url.searchParams.get("code"));
      const pw = url.searchParams.get("pw") || "";
      if (!code) return json({ error: "code_required" }, 400);
      const raw = await env.SCHED.get("sched:" + code);
      if (!raw) return json({ exists: false });
      const d = JSON.parse(raw);
      if (d.passHash && d.passHash !== (await sha(pw))) return json({ error: "bad_password" }, 401);
      return json(pub(d));
    }

    // ── 쓰기(op 단위) ──
    if (req.method === "POST") {
      let body;
      try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
      const code = norm(body.code);
      const pw = body.pw || "";
      const op = body.op;
      if (!code || !op) return json({ error: "code_op_required" }, 400);

      const key = "sched:" + code;
      const raw = await env.SCHED.get(key);
      let d = raw ? JSON.parse(raw) : null;

      if (!d) {
        // 첫 사용 → 가족 생성(이 비번이 가족 비번이 됨)
        d = { passHash: await sha(pw), members: [], events: [], rev: 0, updated: Date.now() };
      } else if (d.passHash && d.passHash !== (await sha(pw))) {
        return json({ error: "bad_password" }, 401);
      }

      const p = body.payload || {};
      switch (op) {
        case "init":
          if (Array.isArray(p.members) && !d.members.length) d.members = p.members;
          break;
        case "upsertEvent": {
          if (!p.id) return json({ error: "id_required" }, 400);
          const i = d.events.findIndex((e) => e.id === p.id);
          if (i >= 0) d.events[i] = { ...d.events[i], ...p };
          else d.events.push(p);
          break;
        }
        case "deleteEvent":
          d.events = d.events.filter((e) => e.id !== p.id);
          break;
        case "upsertMember": {
          if (!p.id) return json({ error: "id_required" }, 400);
          const i = d.members.findIndex((m) => m.id === p.id);
          if (i >= 0) d.members[i] = { ...d.members[i], ...p };
          else d.members.push(p);
          break;
        }
        case "deleteMember":
          d.members = d.members.filter((m) => m.id !== p.id);
          break;
        default:
          return json({ error: "unknown_op" }, 400);
      }

      d.rev = (d.rev || 0) + 1;
      d.updated = Date.now();
      await env.SCHED.put(key, JSON.stringify(d));
      return json(pub(d));
    }

    return json({ error: "method_not_allowed" }, 405);
  },
};
