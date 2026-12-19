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
// 비서앱이 'ext:<가족코드>' 에 써 주는 읽기 전용 일정(놀자·기념일·우리가족 일정표)을 가족 일정에 합쳐 내보낸다.
// 저장은 따로 하므로 어느 쪽이 써도 서로 덮어쓰지 않는다.
const EXT_ID = "sec:";
// 행사 앱(github.io/fest)에서 ✅ 고른 행사는 'fest:<가족코드>' 에 { picks, rev, updated } 로 둔다.
// 가족스케줄에는 'fest:<행사id>' 읽기 전용 일정으로, 비서앱은 같은 KV 를 바로 읽는다.
const FEST_ID = "fest:";
const FEST_COLOR = "#a78bfa";
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
const cut = (s, n) => String(s ?? "").slice(0, n);
export function festEvent(f) {
  const d1 = f.day || f.start, d2 = f.day || f.end || f.start;
  return {
    id: FEST_ID + f.id, date: d1, endDate: d2, time: "", endTime: "", title: "🎪 " + f.title,
    memo: [f.place || f.addr, f.day ? `행사 기간 ${f.start} ~ ${f.end}` : "", f.url].filter(Boolean).join("\n"),
    memberId: null, cal: "행사", color: FEST_COLOR,
  };
}
// 행사 앱이 보낸 값 → 저장할 꼴(글자 수 제한, 날짜 확인)
export function cleanPick(p) {
  if (!p || !p.id || !p.title || !isDate(p.start)) return null;
  const end = isDate(p.end) && p.end >= p.start ? p.end : p.start;
  const day = isDate(p.day) ? p.day : "";
  return {
    id: cut(p.id, 80), title: cut(p.title, 200), start: p.start, end, ...(day ? { day } : {}),
    cat: cut(p.cat, 10), region: cut(p.region, 10), addr: cut(p.addr, 200), place: cut(p.place, 200),
    url: /^https?:\/\//.test(p.url || "") ? cut(p.url, 500) : "", image: /^https?:\/\//.test(p.image || "") ? cut(p.image, 500) : "",
    free: p.free === 1 ? 1 : p.free === 0 ? 0 : null, at: Date.now(),
  };
}
async function pub(env, code, d) {
  const [x, f] = await Promise.all([env.SCHED.get("ext:" + code, "json"), env.SCHED.get("fest:" + code, "json")]);
  const fe = (f?.picks || []).map(festEvent);
  return {
    exists: true, members: d.members, events: [...d.events, ...(x?.events || []), ...fe], festPicks: f?.picks || [],
    rev: `${d.rev}.${x?.rev ?? 0}.${f?.rev ?? 0}`, updated: Math.max(d.updated || 0, x?.updated || 0, f?.updated || 0),
  };
}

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
      return json(await pub(env, code, d));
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
      if (/Event$/.test(op) && (String(p.id || "").startsWith(EXT_ID) || String(p.id || "").startsWith(FEST_ID))) return json({ error: "read_only" }, 403);
      // ✅ 행사 고르기/풀기 — 가족 일정('sched:')은 건드리지 않고 'fest:' 칸만
      if (op === "pickFest" || op === "unpickFest") {
        if (!raw) return json({ error: "no_family" }, 404);
        const fk = "fest:" + code, cur = (await env.SCHED.get(fk, "json")) || { picks: [] };
        let picks = cur.picks.filter((x) => x.id !== String(p.id || ""));
        if (op === "pickFest") {
          const c = cleanPick(p);
          if (!c) return json({ error: "bad_pick" }, 400);
          const old = cur.picks.find((x) => x.id === c.id);
          picks.push(old ? { ...c, at: old.at } : c);
          if (picks.length > 200) return json({ error: "too_many" }, 400);
        }
        picks.sort((a, b) => ((a.day || a.start) < (b.day || b.start) ? -1 : 1));
        const t = Date.now();
        await env.SCHED.put(fk, JSON.stringify({ picks, rev: Math.max(t, (cur.rev || 0) + 1), updated: t }));
        return json(await pub(env, code, d));
      }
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
      return json(await pub(env, code, d));
    }

    return json({ error: "method_not_allowed" }, 405);
  },
};
