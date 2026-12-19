# 가족스케줄 (Family Schedule)

가족이 **같은 일정을 함께 보고 수정**하는 PWA. 각자 폰에 "홈 화면에 추가"로 앱처럼 설치.
**가족 코드 + 비밀번호**를 아는 사람은 누구나 입장·수정 가능(시간표 앱과 동일 모델).

- 프론트: 빌드 없는 정적 PWA(HTML/CSS/JS) → GitHub Pages
- 동기화: Cloudflare Worker + KV (가족코드별 버킷, 비번 게이트, 이벤트 단위 op)
- 화면: 월 달력 + 날짜별 일정, 구성원별 이름·색 구분

## 구조
```
index.html / app.js / styles.css   프론트(달력·일정·구성원·동기화)
sw.js / manifest.webmanifest        PWA(오프라인 셸·설치)
icon.svg / icon-maskable.svg        아이콘
worker/src/index.js                 동기화 API(Cloudflare Worker)
worker/wrangler.toml                Worker 설정(KV 바인딩)
```

## 배포 (한 번만)

### 1) 동기화 Worker 배포
```sh
cd worker
npx wrangler kv namespace create SCHED      # 출력된 id 복사
#  wrangler.toml 의 id = "PUT_KV_NAMESPACE_ID_HERE" 를 그 id 로 교체
npx wrangler deploy                          # 배포 후 https://family-schedule-api.<서브도메인>.workers.dev 출력
```

### 2) 프론트에 Worker 주소 연결
`app.js` 상단의
```js
const API = localStorage.getItem("fs:api") || "https://family-schedule-api.CHANGE-ME.workers.dev";
```
의 주소를 1)에서 받은 **본인 Worker 주소**로 교체.

### 3) GitHub Pages 배포
이 폴더를 GitHub 저장소로 올리고 Settings → Pages → Branch: main / root 로 활성화.
배포 URL(예: `https://<id>.github.io/family-schedule/`)이 가족이 접속할 주소.

## 사용
1. 앱 접속 → **가족 코드**(예: `cha-family`)와 **비밀번호** 입력 → 처음이면 "새로 만들기".
2. 👥 로 가족 구성원 추가(이름·색).
3. 날짜 탭 → ＋ 일정 추가(제목·시간·담당·메모).
4. ⋯ → "코드·비번 공유 문구 복사" 로 가족에게 전달 → 가족이 같은 코드/비번으로 입장하면 **같은 일정 공유**.
5. 각 폰에서 "홈 화면에 추가" 하면 앱처럼 사용. 20초마다·앱 전환 시 자동 동기화.

## 비서앱 자동 연동 (읽기 전용)
비서앱(my-ai-secretary)이 네이버 달력 **놀자·기념일·우리가족 일정표**를 매시 KV `ext:<가족코드>` 에 써 주고,
Worker 가 읽을 때 가족 일정(`sched:<가족코드>`)과 합칩니다. id 가 `sec:` 로 시작하며 이 앱에서는 수정·삭제할 수 없습니다.
보낼 달력은 비서앱 `api/src/family.js` 의 `FAMILY_CALS` 에서 바꿉니다.

## 보안 메모 (정직하게)
- 비밀번호는 Worker에서 **SHA-256 해시로만 저장**(평문 저장 안 함).
- 다만 이건 **가족 단위 가벼운 잠금**입니다. 코드+비번을 아는 사람은 전부 보고 수정 가능(설계 의도).
  민감정보는 넣지 마세요. 강한 보안(개인 계정·암호화)이 필요하면 별도 설계 필요.
- 데이터는 Cloudflare KV에 저장. `wrangler.toml` 의 KV id 는 공개돼도 무방(접근은 비번 게이트).

## 행사 앱 ✅ 고른 행사 (읽기 전용)
행사 앱(github.io/fest)에서 ✓ 로 고른 행사는 POST `pickFest`·`unpickFest`(가족코드·비번 필요)로 KV `fest:<가족코드>` 에 `{ picks, rev, updated }` 로 저장됩니다.
Worker 가 읽을 때 `fest:<행사id>` 종일 일정(보라색, '행사')으로 합치고 `festPicks` 로도 내보냅니다. 갈 날(`day`)이 있으면 그 날만, 없으면 행사 기간 전체.
이 앱에서는 수정·삭제할 수 없고(누르면 행사 앱 열기), 비서앱은 같은 KV 를 직접 읽어 달력·홈·행사 화면에 보여 줍니다.
