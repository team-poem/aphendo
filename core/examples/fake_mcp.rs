//! Stand-in for the remote codex MCP server: `cargo run -p core --example fake_mcp`.
//! Serves `extract_todos`, `draft_weekly_report`, `split_todo`, `character_chat`, `draft_project` and `suggest_tasks` on
//! http://127.0.0.1:8787/mcp (or FAKE_PORT), requires `Bearer devtoken`, waits FAKE_DELAY seconds (default 3),
//! and returns fixed todos dated off `today`, each report item's title turned into a sentence, or a project
//! built from the schedule rows of a document.
use axum::{extract::Request, http::StatusCode, middleware::Next, response::Response};
use chrono::{Duration, NaiveDate};
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::CallToolResult;
use rmcp::transport::streamable_http_server::{session::local::LocalSessionManager, StreamableHttpService};
use rmcp::{schemars, tool, tool_router};

#[derive(Clone)]
struct Fake;

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct Args {
    image_base64: String,
    mime_type: String,
    today: String,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct Item {
    title: String,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct ReportArgs {
    done: Vec<Item>,
    planned: Vec<Item>,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct SplitArgs {
    title: String,
    due: Option<String>,
    today: String,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct ChatArgs {
    character: String,
    message: String,
    context: Vec<serde_json::Value>,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct SuggestArgs {
    stages: Vec<serde_json::Value>,
    stage: String,
    #[serde(default)]
    text: String,
    today: String,
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct DraftArgs {
    text: String,
    filename: String,
    today: String,
}

/// The end of a schedule cell as a date: year (2 or 4 digits), month, and day if given.
fn loose_date(cell: &str) -> Option<NaiveDate> {
    let end = cell.rsplit('~').next()?.trim();
    if !end.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let nums: Vec<&str> = end.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()).take(3).collect();
    let year = match nums.first()?.len() {
        2 => 2000 + nums[0].parse::<i32>().ok()?,
        4 => nums[0].parse().ok()?,
        _ => return None,
    };
    let month: u32 = nums.get(1)?.parse().ok()?;
    match nums.get(2).and_then(|d| d.parse().ok()) {
        Some(day) => NaiveDate::from_ymd_opt(year, month, day),
        None => NaiveDate::from_ymd_opt(year + month as i32 / 12, month % 12 + 1, 1)?.pred_opt(),
    }
}

/// The 운영기간 or 사업기간 line ("2026년 08월 ~ 2027년 02월"): the first day of the first month to the last day
/// of the last month. Any other text gives none, as the real server does when the document states no period.
fn period_of(text: &str) -> Option<(NaiveDate, NaiveDate)> {
    let line = text.lines().find(|l| l.contains("운영기간") || l.contains("사업기간"))?;
    let nums: Vec<i32> = line.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()).filter_map(|s| s.parse().ok()).collect();
    let [y1, m1, y2, m2] = nums[..4.min(nums.len())] else { return None };
    let start = NaiveDate::from_ymd_opt(y1, m1 as u32, 1)?;
    let end = NaiveDate::from_ymd_opt(y2 + m2 / 12, (m2 % 12) as u32 + 1, 1)?.pred_opt()?;
    Some((start, end))
}

async fn fake_delay() {
    let delay = std::env::var("FAKE_DELAY").ok().and_then(|s| s.parse().ok()).unwrap_or(3);
    tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
}

#[tool_router(server_handler)]
impl Fake {
    #[tool(description = "Split a todo into 3-5 steps.")]
    async fn split_todo(&self, Parameters(a): Parameters<SplitArgs>) -> Result<CallToolResult, String> {
        let today = NaiveDate::parse_from_str(&a.today, "%Y-%m-%d").map_err(|e| e.to_string())?;
        let due = a.due.map(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").map_err(|e| e.to_string())).transpose()?;
        fake_delay().await;
        const STEPS: [&str; 5] = ["범위 확인", "자료 모으기", "초안 작성", "검토 받기", "마무리 제출"];
        let n = 3 + a.title.chars().count() % 3;
        let steps: Vec<_> = STEPS[..n]
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let due = due.map(|d| (d - Duration::days((n - 1 - i) as i64)).max(today));
                serde_json::json!({ "title": format!("{} {s}", a.title), "due": due })
            })
            .collect();
        Ok(CallToolResult::structured(serde_json::json!({ "steps": steps })))
    }

    #[tool(description = "Reply as a character about the given todos.")]
    async fn character_chat(&self, Parameters(a): Parameters<ChatArgs>) -> Result<CallToolResult, String> {
        let (name, line) = match a.character.as_str() {
            "eaty" => ("이티", "바로 시작해요"),
            "norty" => ("노티", "마감 잊지 마세요"),
            "weaty" => ("웨티", "순서부터 잡아볼까요"),
            "sophie" => ("쏘피", "정말 잘하고 있어요"),
            other => return Err(format!("unknown character: {other}")),
        };
        fake_delay().await;
        let reply = format!("{name}: \"{}\" 말씀이군요. 할 일 {}개를 봤어요. {line}!", a.message, a.context.len());
        Ok(CallToolResult::structured(serde_json::json!({ "reply": reply })))
    }

    /// Each table row shaped "항목 | 일정 | 내용" whose 일정 cell reads as a date ("26.08.31.", "26.09.~2026.12.",
    /// "27년 02월") becomes a stage with one task due that day, or the month's last day.
    #[tool(description = "Draft a project with stages and tasks from a plan document's text.")]
    async fn draft_project(&self, Parameters(a): Parameters<DraftArgs>) -> Result<CallToolResult, String> {
        NaiveDate::parse_from_str(&a.today, "%Y-%m-%d").map_err(|e| e.to_string())?;
        fake_delay().await;
        let rows: Vec<Vec<&str>> = a.text.lines().map(|l| l.split(" | ").map(str::trim).collect()).collect();
        let name = rows
            .iter()
            .flatten()
            .find(|c| c.contains("계획") && c.chars().count() < 60)
            .map(|c| c.to_string())
            .unwrap_or_else(|| a.filename.rsplit_once('.').map_or(a.filename.clone(), |(stem, _)| stem.to_string()));
        let stages: Vec<_> = rows
            .iter()
            .filter(|r| r.len() >= 3)
            .filter_map(|r| {
                let due = loose_date(r[1])?;
                let title = r[2].trim_start_matches(['·', '-', ' ']).split(" -").next().unwrap_or_default().trim();
                let title = if title.is_empty() { r[0] } else { title };
                Some(serde_json::json!({ "name": r[0], "tasks": [{ "title": title, "due": due, "detail": format!("일정: {}", r[1]) }] }))
            })
            .collect();
        let period = period_of(&a.text).map(|(start, end)| serde_json::json!({ "start": start, "end": end }));
        Ok(CallToolResult::structured(serde_json::json!({ "name": name, "stages": stages, "period": period })))
    }

    /// Three new tasks for the stage (the first dated, the second named after the document's size, the third a
    /// repeat of an existing task so the app's duplicate check shows), and a date two weeks out for every
    /// undated task of the stage.
    #[tool(description = "Suggest tasks and due dates for one stage of a project.")]
    async fn suggest_tasks(&self, Parameters(a): Parameters<SuggestArgs>) -> Result<CallToolResult, String> {
        let today = NaiveDate::parse_from_str(&a.today, "%Y-%m-%d").map_err(|e| e.to_string())?;
        let have = a.stages.iter().find(|s| s["name"] == a.stage.as_str()).and_then(|s| s["tasks"].as_array().cloned()).ok_or("unknown stage")?;
        fake_delay().await;
        let d = |days: i64| (today + Duration::days(days)).format("%Y-%m-%d").to_string();
        let dues: Vec<_> = have.iter().filter(|t| t["due"].is_null()).map(|t| serde_json::json!({ "title": t["title"], "due": d(14) })).collect();
        let grounded = if a.text.is_empty() { "문서 없음".to_string() } else { format!("문서 {}자 기준", a.text.chars().count()) };
        let repeat = have.first().map(|t| t["title"].clone()).unwrap_or_else(|| "회의록 정리".into());
        Ok(CallToolResult::structured(serde_json::json!({
            "tasks": [
                { "title": format!("{} 안내문 발송", a.stage), "due": d(7), "detail": null },
                { "title": format!("{} 담당자 확인", a.stage), "due": null, "detail": grounded },
                { "title": repeat, "due": null, "detail": null }
            ],
            "dues": dues,
        })))
    }

    #[tool(description = "Draft weekly report sentences.")]
    async fn draft_weekly_report(&self, Parameters(a): Parameters<ReportArgs>) -> Result<CallToolResult, String> {
        fake_delay().await;
        let lines = |items: Vec<Item>, end: &str| items.into_iter().map(|i| format!("{} {end}", i.title)).collect::<Vec<_>>();
        Ok(CallToolResult::structured(serde_json::json!({ "done": lines(a.done, "완료"), "planned": lines(a.planned, "예정") })))
    }

    #[tool(description = "Extract todos from a screenshot.")]
    async fn extract_todos(&self, Parameters(a): Parameters<Args>) -> Result<CallToolResult, String> {
        let today = NaiveDate::parse_from_str(&a.today, "%Y-%m-%d").map_err(|e| e.to_string())?;
        if a.image_base64.is_empty() || !a.mime_type.starts_with("image/") {
            return Err("bad image".into());
        }
        fake_delay().await;
        let d = |days: i64| (today + Duration::days(days)).format("%Y-%m-%d").to_string();
        let n = a.image_base64.len() % 2;
        Ok(CallToolResult::structured(serde_json::json!({ "todos": [
            { "title": "정보보안 서약서 제출", "due": d(-1), "detail": "인사팀 메일 회신" },
            { "title": "연말정산 서류 업로드", "due": d(0), "detail": "홈택스 PDF" },
            { "title": "부서 워크숍 참석 여부 회신", "due": d(2), "due_time": "14:00", "detail": null },
            { "title": format!("법정의무교육 이수 ({n})"), "due": d(20), "detail": "온라인 4시간" },
            { "title": "사내 동호회 신청", "due": null, "detail": null }
        ]})))
    }
}

async fn require_token(req: Request, next: Next) -> Result<Response, StatusCode> {
    match req.headers().get("authorization").and_then(|v| v.to_str().ok()) {
        Some("Bearer devtoken") => Ok(next.run(req).await),
        _ => Err(StatusCode::UNAUTHORIZED),
    }
}

#[tokio::main]
async fn main() {
    let mcp = StreamableHttpService::new(|| Ok(Fake), LocalSessionManager::default().into(), Default::default());
    let app = axum::Router::new()
        .nest_service("/mcp", mcp)
        .layer(axum::middleware::from_fn(require_token));
    let port: u16 = std::env::var("FAKE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8787);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    println!("fake MCP on http://127.0.0.1:{port}/mcp");
    axum::serve(listener, app).await.unwrap();
}
