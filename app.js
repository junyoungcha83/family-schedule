// 가족스케줄 — 클라이언트. Cloudflare Worker(KV)와 가족코드+비번으로 동기화.
// ⚠️ 배포 후 아래 API 를 본인 Worker 주소로 교체하세요. (localStorage 'fs:api' 로도 덮어쓰기 가능)
const API = localStorage.getItem("fs:api") || "https://family-schedule-api.junyoung-cha83.workers.dev";

const PALETTE = ["#38bdf8", "#fb7185", "#34d399", "#fbbf24", "#a78bfa", "#f97316", "#22d3ee", "#e879f9"];
const WD = ["일", "월", "화", "수", "목", "금", "토"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TAB_COLORS = ["#fde68a", "#a7e3d6", "#fbcfe0", "#b9e8a4", "#a9dcec", "#c7aef0"];

const $ = (s) => document.querySelector(s);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2));
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => ymd(new Date());

let state = { code: "", pw: "", members: [], events: [], rev: -1 };
let view = new Date(); view.setDate(1);
let selDate = todayStr();
let editingEventId = null;
let evMember = null;     // 일정 모달에서 선택된 담당자 id
let viewMode = "cal";    // 'cal' | 'list'
let showPast = false;    // 목록 뷰: 지난 일정 펼침
let pollTimer = null;    // 20초 자동 동기화

// ── 로컬 저장 ──
const saveCreds = () => { localStorage.setItem("fs:code", state.code); localStorage.setItem("fs:pw", state.pw); };
const cacheData = () => localStorage.setItem("fs:data:" + state.code, JSON.stringify({ members: state.members, events: state.events, rev: state.rev }));
const loadCache = (c) => { try { return JSON.parse(localStorage.getItem("fs:data:" + c) || "null"); } catch { return null; } };

// ── API ──
async function apiGet() {
  const u = `${API}/?code=${encodeURIComponent(state.code)}&pw=${encodeURIComponent(state.pw)}`;
  const r = await fetch(u, { cache: "no-store" });
  return { status: r.status, ...(await r.json()) };
}
async function apiOp(op, payload) {
  const r = await fetch(API, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: state.code, pw: state.pw, op, payload }),
  });
  const j = await r.json().catch(() => ({}));
  if (r.ok && Array.isArray(j.events)) {
    state.members = j.members; state.events = j.events; state.rev = j.rev;
    cacheData(); render(); setSync(true);
  }
  return { status: r.status, ...j };
}

// ── 입장 ──
const obMsg = (t, cls = "") => { const e = $("#obMsg"); e.textContent = t; e.className = "ob-msg " + cls; };
async function tryJoin(code, pw) {
  code = code.trim().toLowerCase();
  if (!code || !pw) return obMsg("가족 코드와 비밀번호를 입력하세요.", "err");
  state.code = code; state.pw = pw;
  obMsg("확인 중…");
  let res;
  try { res = await apiGet(); } catch { return obMsg("연결 실패 — 네트워크/Worker 주소 확인.", "err"); }
  if (res.status === 401) return obMsg("비밀번호가 틀렸습니다.", "err");
  if (res.exists === false) {
    if (!confirm(`'${code}' 가족이 아직 없어요.\n이 코드/비밀번호로 새로 만들까요?`)) return obMsg("");
    const r = await apiOp("init", { members: [] });
    if (r.status !== 200) return obMsg("생성 실패 — 다시 시도하세요.", "err");
    return enterApp();
  }
  if (res.exists) { state.members = res.members; state.events = res.events; state.rev = res.rev; return enterApp(); }
  obMsg("알 수 없는 응답.", "err");
}
function enterApp() {
  saveCreds(); cacheData();
  $("#onboard").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#curCode").textContent = state.code;
  setView(localStorage.getItem("fs:view") || "cal");   // 마지막 본 탭 복원(내부에서 render)
  setSync(true); startPoll();
}

// ── 동기화 ──
function setSync(ok) {
  const e = $("#sync");
  e.textContent = ok ? "동기화 " + new Date().toLocaleTimeString("ko", { hour: "2-digit", minute: "2-digit" }) : "오프라인";
  e.classList.toggle("off", !ok);
}
async function refresh() {
  try {
    const res = await apiGet();
    if (res.status === 200 && res.exists && res.rev !== state.rev) {
      state.members = res.members; state.events = res.events; state.rev = res.rev; cacheData(); render();
    }
    setSync(res.status === 200);
  } catch { setSync(false); }
}
function startPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(refresh, 20000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
}

// ── 달력 ──
const isExt = (e) => /^(sec|fest):/.test(String(e.id));   // 비서앱(네이버 달력)·행사 앱(✅ 고른 행사)에서 온 읽기 전용 일정
const endOf = (e) => (e.endDate && e.endDate > e.date ? e.endDate : e.date);
const nextDay = (s) => { const d = new Date(s + "T00:00"); d.setDate(d.getDate() + 1); return ymd(d); };
const md = (s) => `${+s.slice(5, 7)}/${+s.slice(8)}`;
const evColor = (e) => memberById(e.memberId)?.color || e.color || "#8aa0b6";
const memberById = (id) => state.members.find((m) => m.id === id);
function eventsByDate() {
  const map = {};
  for (const e of state.events) {
    // 여러 날 일정은 날마다 넣기(둘째 날부터는 시각 대신 '계속')
    let d = e.date;
    for (let i = 0; i < 366 && (i === 0 || d <= endOf(e)); i++, d = nextDay(d))
      (map[d] = map[d] || []).push(i ? { ...e, time: "", cont: true } : e);
  }
  for (const k in map) map[k].sort((a, b) => (a.time || (a.cont ? "00" : "99")).localeCompare(b.time || (b.cont ? "00" : "99")));
  return map;
}
// 월 탭(Jan~Dec) — 누르면 보고 있는 해의 그 달로
function renderMonths() {
  const box = $("#months"), y = view.getFullYear(), cur = view.getMonth();
  box.innerHTML = MONTHS.map((t, i) => `<button data-m="${i}" class="mt${i === cur ? " on" : ""}" style="background:${TAB_COLORS[i % TAB_COLORS.length]}">${t}</button>`).join("");
  box.querySelectorAll(".mt").forEach((b) => (b.onclick = () => { view = new Date(y, +b.dataset.m, 1); render(); }));
}
function setView(mode) {
  viewMode = mode;
  localStorage.setItem("fs:view", mode);
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.dataset.view === mode));
  const isList = mode === "list";
  $("#calCard").classList.toggle("hidden", isList);
  $("#calendar").classList.toggle("hidden", isList);
  $("#listView").classList.toggle("hidden", !isList);
  $("#prevM").classList.toggle("hidden", isList);
  $("#nextM").classList.toggle("hidden", isList);
  if (isList) $("#dayPanel").classList.add("hidden");
  render();
}

function render() {
  if (viewMode === "list") {
    $("#title").textContent = "다가오는 일정";
    renderList();
    return;
  }
  $("#title").textContent = `${view.getFullYear()}.${view.getMonth() + 1}`;
  if (!$("#weekrow").children.length)
    $("#weekrow").innerHTML = WD.map((d, i) => `<div class="${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${d}</div>`).join("");
  renderMonths();
  renderCalendar();
  renderDayPanel();
}

// ── 목록 뷰: 시간순 ──
function ddayLabel(date, today) {
  const diff = Math.round((new Date(date + "T00:00") - new Date(today + "T00:00")) / 86400000);
  if (diff === 0) return "오늘";
  if (diff === 1) return "내일";
  if (diff === -1) return "어제";
  return diff > 0 ? `D-${diff}` : `D+${-diff}`;
}
function evRow(e) {
  const mem = memberById(e.memberId);
  const c = evColor(e), tag = mem?.name || e.cal;
  const row = document.createElement("div");
  row.className = "evrow"; row.style.borderLeftColor = c;
  row.innerHTML = `<div class="ebody"><div class="en">${esc(e.title)}</div>
      ${endOf(e) !== e.date ? `<div class="emeta">${md(e.date)} ~ ${md(e.endDate)}</div>` : ""}
      ${e.memo ? `<div class="emeta">${esc(e.memo)}</div>` : ""}</div>
    <span class="et">${e.time || (e.cont ? "계속" : "종일")}</span>
    ${tag ? `<span class="who" style="background:${c}">${esc(tag)}</span>` : ""}`;
  row.onclick = () => String(e.id).startsWith("fest:")
    ? (confirm(`'${e.title}' 은(는) 행사 앱에서 ✅ 고른 행사예요.\n행사 앱에서 자세히 보거나 고르기를 풀 수 있어요. 행사 앱을 열까요?`) && window.open("https://junyoungcha83.github.io/fest/#" + encodeURIComponent(e.id.slice(5)), "_blank", "noopener"))
    : isExt(e)
    ? alert(`'${e.title}' 은(는) 네이버 달력(${e.cal})에서 자동으로 온 일정이에요.\n고치거나 지우려면 네이버 캘린더에서 바꿔 주세요. 한 시간 안에 여기에도 반영돼요.`)
    : openEvent(e);
  return row;
}
function renderGroups(box, list, today) {
  let cur = null, group = null;
  for (const e of list) {
    if (e.date !== cur) {
      cur = e.date;
      const d = new Date(e.date + "T00:00");
      const h = document.createElement("div");
      h.className = "lv-date" + (e.date === today ? " todayh" : "");
      h.innerHTML = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})<span class="lv-dday">${ddayLabel(e.date, today)}</span>`;
      box.appendChild(h);
      group = document.createElement("div"); group.className = "lv-group"; box.appendChild(group);
    }
    group.appendChild(evRow(e));
  }
}
function renderList() {
  const box = $("#listView"); box.innerHTML = "";
  const add = document.createElement("button");
  add.className = "btn primary"; add.style.cssText = "width:100%;margin:2px 0 4px;";
  add.textContent = "＋ 일정 추가";
  add.onclick = () => openEvent(null);
  box.appendChild(add);

  const evs = [...state.events].sort((a, b) => (a.date + (a.time || "99")).localeCompare(b.date + (b.time || "99")));
  const today = todayStr();
  const seen = new Set(); // 매년 반복(생일 등)은 다가오는 한 번만
  const upcoming = evs.filter((e) => endOf(e) >= today && !(e.series && (seen.has(e.series) || !seen.add(e.series))));
  const past = evs.filter((e) => endOf(e) < today);

  if (!evs.length) { box.insertAdjacentHTML("beforeend", `<div class="lv-empty">등록된 일정이 없어요.<br>＋ 일정 추가로 만들어 보세요.</div>`); return; }
  if (upcoming.length) renderGroups(box, upcoming, today);
  else box.insertAdjacentHTML("beforeend", `<div class="lv-empty">다가오는 일정이 없어요.</div>`);

  if (past.length) {
    const btn = document.createElement("button");
    btn.className = "lv-past";
    btn.textContent = showPast ? `▲ 지난 일정 ${past.length}개 숨기기` : `▼ 지난 일정 ${past.length}개 보기`;
    btn.onclick = () => { showPast = !showPast; renderList(); };
    box.appendChild(btn);
    if (showPast) renderGroups(box, past.slice().reverse(), today);
  }
}
function renderCalendar() {
  const cal = $("#calendar"); cal.innerHTML = "";
  const y = view.getFullYear(), m = view.getMonth();
  const first = new Date(y, m, 1);
  const start = new Date(first); start.setDate(1 - first.getDay()); // 그 주 일요일부터
  const byDate = eventsByDate();
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    const ds = ymd(d), dow = d.getDay();
    const cell = document.createElement("div");
    cell.className = "cell" + (d.getMonth() !== m ? " oth" : "") + (dow === 0 ? " sun" : dow === 6 ? " sat" : "")
      + (ds === todayStr() ? " today" : "") + (ds === selDate ? " sel" : "");
    cell.innerHTML = `<span class="dn">${d.getDate()}</span>`;
    const evs = byDate[ds] || [];
    evs.slice(0, 3).forEach((e) => {
      const c = evColor(e);
      const div = document.createElement("div");
      div.className = "ev"; div.style.background = c;
      div.textContent = e.title + (e.time ? " " + e.time : "");
      cell.appendChild(div);
    });
    if (evs.length > 3) { const mo = document.createElement("div"); mo.className = "more"; mo.textContent = `+${evs.length - 3}`; cell.appendChild(mo); }
    cell.onclick = () => { selDate = ds; openDay(); render(); };
    cal.appendChild(cell);
  }
  // 오른쪽 아래 큰 월 숫자 — 마지막 칸이 비어 있으면 진하게, 일정과 겹치면 옅게
  const last = cal.lastElementChild, big = $("#bigMonth");
  big.textContent = m + 1;
  big.classList.toggle("faint", !last.classList.contains("oth") || last.querySelector(".ev,.more") != null);
}

// ── 하루 패널 ──
function openDay() { $("#dayPanel").classList.remove("hidden"); }
function renderDayPanel() {
  if ($("#dayPanel").classList.contains("hidden")) return;
  const d = new Date(selDate + "T00:00");
  $("#dpDate").textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
  const list = $("#dpList"); list.innerHTML = "";
  const evs = (eventsByDate()[selDate] || []);
  if (!evs.length) { list.innerHTML = `<div class="dp-empty">일정이 없어요.<br>＋ 일정 추가로 만들어 보세요.</div>`; return; }
  for (const e of evs) list.appendChild(evRow(e));
}

// ── 일정 추가/수정 ──
function openEvent(ev) {
  editingEventId = ev?.id || null;
  $("#evTitle").textContent = ev ? "일정 수정" : "일정 추가";
  $("#evName").value = ev?.title || "";
  $("#evDate").value = ev?.date || selDate;
  $("#evTime").value = ev?.time || "";
  $("#evMemo").value = ev?.memo || "";
  evMember = ev?.memberId || null;
  renderEvMembers();
  $("#evDelete").classList.toggle("hidden", !ev);
  $("#eventModal").classList.remove("hidden");
}
function renderEvMembers() {
  const box = $("#evMembers"); box.innerHTML = "";
  const mk = (id, name, color) => {
    const b = document.createElement("button");
    b.className = "chip" + (evMember === id ? " on" : "");
    b.textContent = name;
    if (evMember === id && color) b.style.background = color;
    b.onclick = () => { evMember = (evMember === id ? null : id); renderEvMembers(); };
    box.appendChild(b);
  };
  mk(null, "공용", null);
  state.members.forEach((m) => mk(m.id, m.name, m.color));
}
async function saveEvent() {
  const title = $("#evName").value.trim();
  if (!title) return alert("제목을 입력하세요.");
  const ev = {
    id: editingEventId || uid(),
    date: $("#evDate").value || selDate,
    time: $("#evTime").value || "",
    title, memo: $("#evMemo").value.trim(),
    memberId: evMember,
  };
  selDate = ev.date;
  $("#eventModal").classList.add("hidden");
  await apiOp("upsertEvent", ev);
  if (viewMode === "cal") openDay();
}
async function deleteEvent() {
  if (!editingEventId) return;
  if (!confirm("이 일정을 삭제할까요?")) return;
  $("#eventModal").classList.add("hidden");
  await apiOp("deleteEvent", { id: editingEventId });
}

// ── 구성원 ──
function renderMembers() {
  const box = $("#memList"); box.innerHTML = "";
  if (!state.members.length) box.innerHTML = `<div class="muted small">아직 구성원이 없어요. 아래에서 추가하세요.</div>`;
  state.members.forEach((m) => {
    const row = document.createElement("div");
    row.className = "mem-row";
    row.innerHTML = `<span class="mem-dot" style="background:${m.color}"></span><span class="mn">${esc(m.name)}</span>
      <button class="del" title="삭제">삭제</button>`;
    row.querySelector(".del").onclick = async () => { if (confirm(`'${m.name}' 삭제?`)) await apiOp("deleteMember", { id: m.id }); renderMembers(); };
    box.appendChild(row);
  });
}
async function addMember() {
  const name = $("#memName").value.trim();
  if (!name) return;
  const color = $("#memColor").value || PALETTE[state.members.length % PALETTE.length];
  $("#memName").value = "";
  await apiOp("upsertMember", { id: uid(), name, color });
  $("#memColor").value = PALETTE[state.members.length % PALETTE.length];
  renderMembers();
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ── 이벤트 바인딩 ──
$("#obJoin").onclick = () => tryJoin($("#obCode").value, $("#obPw").value);
$("#obPw").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#obJoin").click(); });

document.querySelectorAll(".tab").forEach((t) => (t.onclick = () => setView(t.dataset.view)));
$("#prevM").onclick = () => { view.setMonth(view.getMonth() - 1); render(); };
$("#nextM").onclick = () => { view.setMonth(view.getMonth() + 1); render(); };
// 새로고침: 서버 일정 바로 받기 + 앱 새 버전 확인(있으면 받아서 다시 열기)
$("#btnRefresh").onclick = async () => {
  const b = $("#btnRefresh");
  if (b.classList.contains("spin")) return;
  b.classList.add("spin");
  const t0 = Date.now();
  await refresh();
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.update();
      if (reg.installing || reg.waiting) { setTimeout(() => location.reload(), 600); return; }
    }
  } catch {}
  setTimeout(() => b.classList.remove("spin"), Math.max(0, 500 - (Date.now() - t0)));
};
$("#btnToday").onclick = () => { const t = new Date(); view = new Date(t.getFullYear(), t.getMonth(), 1); selDate = todayStr(); render(); };
$("#dpAdd").onclick = () => openEvent(null);
$("#dpClose").onclick = () => { $("#dayPanel").classList.add("hidden"); render(); };
$("#evSave").onclick = saveEvent;
$("#evDelete").onclick = deleteEvent;
document.querySelectorAll("[data-close-ev]").forEach((b) => (b.onclick = () => $("#eventModal").classList.add("hidden")));

$("#btnMembers").onclick = () => { renderMembers(); $("#memberModal").classList.remove("hidden"); };
$("#memAdd").onclick = addMember;
document.querySelectorAll("[data-close-mem]").forEach((b) => (b.onclick = () => $("#memberModal").classList.add("hidden")));

$("#btnMenu").onclick = () => $("#menuModal").classList.remove("hidden");
document.querySelectorAll("[data-close-menu]").forEach((b) => (b.onclick = () => $("#menuModal").classList.add("hidden")));
$("#btnReload").onclick = () => { refresh(); $("#menuModal").classList.add("hidden"); };
$("#btnShare").onclick = async () => {
  const txt = `[가족스케줄] 같이 봐요!\n앱: ${location.origin}${location.pathname}\n가족 코드: ${state.code}\n비밀번호: ${state.pw}`;
  try { await navigator.clipboard.writeText(txt); alert("공유 문구를 복사했어요. 가족에게 보내세요."); }
  catch { prompt("아래 문구를 복사해 가족에게 보내세요:", txt); }
};
$("#btnLeave").onclick = () => {
  if (!confirm("이 기기에서 로그아웃할까요? (일정은 서버에 남아있어요)")) return;
  localStorage.removeItem("fs:code"); localStorage.removeItem("fs:pw");
  location.reload();
};
// 오버레이 바깥 탭 닫기
document.querySelectorAll(".overlay").forEach((ov) => ov.addEventListener("click", (e) => { if (e.target === ov) ov.classList.add("hidden"); }));

// ── 시작 ──
(async () => {
  const code = localStorage.getItem("fs:code"), pw = localStorage.getItem("fs:pw");
  if (code && pw) {
    state.code = code; state.pw = pw;
    const cached = loadCache(code);
    if (cached) { state.members = cached.members || []; state.events = cached.events || []; state.rev = cached.rev ?? -1; }
    enterApp();   // 캐시로 즉시 표시 → 백그라운드 동기화
    refresh();
  }
})();
