use chrono::NaiveDate;
use rmcp::model::{CallToolRequestParams, CallToolResult};
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::ServiceExt;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(240);
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const RETRY_AFTER: Duration = Duration::from_secs(8);
/// Fixed server; users only ever enter a token. `MCP_URL` overrides it for local development.
const MCP_URL: &str = "https://capture-mcp.146.56.113.33.sslip.io/mcp";

fn mcp_url() -> String {
    nonempty(std::env::var("MCP_URL").ok()).unwrap_or_else(|| MCP_URL.into())
}

/// Shown when the server has no tool for a feature, so the UI can say so instead of a raw protocol error.
pub const UNSUPPORTED: &str = "서버가 아직 이 기능을 지원하지 않습니다";

/// Servers word a missing tool differently ("tool not found", "Unknown tool: x", "Method not found").
fn missing_tool(msg: &str) -> bool {
    let m = msg.to_lowercase();
    ["unknown tool", "no such tool", "tool not found", "method not found"].iter().any(|p| m.contains(p))
}

/// Connection errors quote the URL; the address is not meant to reach the screen.
fn redact(e: impl std::fmt::Display) -> String {
    redact_url(&mcp_url(), e.to_string())
}

fn redact_url(url: &str, e: String) -> String {
    let host = reqwest::Url::parse(url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
    let s = e.replace(url, "서버");
    if host.is_empty() { s } else { s.replace(&host, "서버") }
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct ExtractedTodo {
    pub title: String,
    pub due: Option<NaiveDate>,
    /// 발신자(업무지시자). Missing from servers older than this field.
    #[serde(default)]
    pub sender: Option<String>,
    /// 제출방법(보고방법).
    #[serde(default)]
    pub method: Option<String>,
    /// 담당자(문의처).
    #[serde(default)]
    pub contact: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Config {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_token: Option<String>,
}

fn nonempty(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn read_file(data_dir: &Path) -> Result<Config, String> {
    match std::fs::read(data_dir.join("config.json")) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("config.json 형식 오류: {e}")),
        Err(_) => Ok(Config::default()),
    }
}

impl Config {
    /// Token from `config.json` in the data dir, then `MCP_TOKEN` env.
    /// Read per job so a saved token takes effect without a restart.
    pub fn load(data_dir: &Path) -> Result<Self, String> {
        let file = read_file(data_dir)?;
        Ok(Config {
            mcp_token: nonempty(file.mcp_token).or_else(|| nonempty(std::env::var("MCP_TOKEN").ok())),
        })
    }

    /// Writes `config.json` atomically. A missing or blank token keeps the stored one.
    /// An unreadable config.json is replaced: the settings dialog is how the user repairs it.
    pub fn save(data_dir: &Path, mcp_token: Option<String>) -> Result<(), String> {
        let mut file = read_file(data_dir).unwrap_or_default();
        if let Some(token) = nonempty(mcp_token) {
            file.mcp_token = Some(token);
        }
        let path = data_dir.join("config.json");
        let tmp = path.with_extension("json.tmp");
        let bytes = serde_json::to_vec_pretty(&file).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| format!("config.json 저장 실패: {e}"))
    }

    fn transport(&self) -> Result<StreamableHttpClientTransport<reqwest::Client>, String> {
        let mut cfg = StreamableHttpClientTransportConfig::with_uri(mcp_url());
        if let Some(token) = &self.mcp_token {
            cfg = cfg.auth_header(token.clone());
        }
        Ok(StreamableHttpClientTransport::from_config(cfg))
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Probe {
    Ok { tools: Vec<String> },
    Unauthorized,
    Unreachable { error: String },
}

/// MCP initialize + tools/list, the same handshake a capture starts with.
pub async fn probe(cfg: &Config) -> Probe {
    let run = async {
        let transport = cfg.transport().map_err(|error| Probe::Unreachable { error })?;
        let client = ().serve(transport).await.map_err(|e| {
            // ponytail: rmcp reports a challenge-less 401 only as text ("unexpected server response: HTTP 401 …").
            let full = redact(e);
            let error = full.split_once("] error: ").map_or(full.as_str(), |(_, rest)| rest).trim().to_string();
            match ["HTTP 401", "HTTP 403", "Auth required", "Insufficient scope"].iter().any(|m| error.contains(m)) {
                true => Probe::Unauthorized,
                false => Probe::Unreachable { error },
            }
        })?;
        let tools = client.list_all_tools().await.map_err(|e| Probe::Unreachable { error: redact(e) });
        let _ = client.cancel().await;
        Ok::<_, Probe>(Probe::Ok { tools: tools?.into_iter().map(|t| t.name.to_string()).collect() })
    };
    match tokio::time::timeout(PROBE_TIMEOUT, run).await {
        Ok(Ok(p) | Err(p)) => p,
        Err(_) => Probe::Unreachable { error: format!("시간 초과 ({}초)", PROBE_TIMEOUT.as_secs()) },
    }
}

#[derive(Deserialize)]
struct Payload {
    todos: Vec<ExtractedTodo>,
}

/// structuredContent first, then any text block holding the same JSON.
fn parse_payload<T: serde::de::DeserializeOwned>(r: CallToolResult, what: &str) -> Result<T, String> {
    let texts: Vec<&str> = r.content.iter().filter_map(|c| c.as_text()).map(|t| t.text.as_str()).collect();
    if r.is_error == Some(true) {
        let msg = texts.join(" ");
        return Err(if missing_tool(&msg) { UNSUPPORTED.into() } else { format!("서버 오류: {msg}") });
    }
    if let Some(v) = r.structured_content {
        return serde_json::from_value::<T>(v).map_err(|e| format!("응답 형식 오류: {e}"));
    }
    let mut last_err = format!("응답에 {what} 없음");
    for t in texts {
        match serde_json::from_str::<T>(t) {
            Ok(p) => return Ok(p),
            Err(e) => last_err = format!("응답 형식 오류: {e}"),
        }
    }
    Err(last_err)
}

pub fn parse_result(r: CallToolResult) -> Result<Vec<ExtractedTodo>, String> {
    parse_payload::<Payload>(r, "todos").map(|p| p.todos)
}

fn call_error(e: impl std::fmt::Display) -> String {
    match missing_tool(&e.to_string()) {
        true => UNSUPPORTED.into(),
        false => format!("MCP 호출 실패: {}", redact(e)),
    }
}

// ponytail: one MCP session per call; pool a client if calls get frequent.
async fn call_tool(cfg: &Config, tool: &'static str, args: serde_json::Value) -> Result<CallToolResult, String> {
    let transport = cfg.transport()?;
    let call = async {
        let client = ()
            .serve(transport)
            .await
            .map_err(|e| format!("MCP 연결 실패: {}", redact(e)))?;
        let params = CallToolRequestParams::new(tool).with_arguments(args.as_object().cloned().unwrap_or_default());
        let result = client.call_tool(params).await.map_err(call_error);
        let _ = client.cancel().await;
        result
    };
    tokio::time::timeout(TIMEOUT, call)
        .await
        .map_err(|_| format!("시간 초과 ({}초)", TIMEOUT.as_secs()))?
}

pub async fn extract_todos(
    cfg: &Config,
    image: &[u8],
    mime_type: &str,
    today: NaiveDate,
) -> Result<Vec<ExtractedTodo>, String> {
    use base64::Engine;
    let args = serde_json::json!({
        "image_base64": base64::engine::general_purpose::STANDARD.encode(image),
        "mime_type": mime_type,
        "today": today.format("%Y-%m-%d").to_string(),
    });
    parse_result(call_tool(cfg, "extract_todos", args).await?)
}

/// One todo the weekly report is written from.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReportItem {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<NaiveDate>,
}

/// One sentence per line of the 실시항목 and 예정항목 boxes. A section the server leaves out has none.
#[derive(Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ReportDraft {
    pub done: Vec<String>,
    pub planned: Vec<String>,
}

/// `done_span` is the 실시 period, `planned_span` the 예정 period.
pub async fn draft_report(cfg: &Config, done_span: (NaiveDate, NaiveDate), planned_span: (NaiveDate, NaiveDate), done: &[ReportItem], planned: &[ReportItem]) -> Result<ReportDraft, String> {
    let args = serde_json::json!({
        "start": done_span.0, "end": done_span.1,
        "planned_start": planned_span.0, "planned_end": planned_span.1,
        "done": done, "planned": planned,
    });
    let result = match call_tool(cfg, "draft_weekly_report", args.clone()).await {
        // A draft saves nothing, so sending it again is safe. A server restart drops calls in flight (#45).
        // The wait lets a restarting server come back up.
        Err(e) if dropped(&e) => {
            tokio::time::sleep(RETRY_AFTER).await;
            call_tool(cfg, "draft_weekly_report", args).await
        }
        r => r,
    };
    parse_payload(result.map_err(|e| if dropped(&e) { DROPPED.into() } else { e })?, "done/planned")
}

pub const DROPPED: &str = "AI 서버와 연결이 끊겼습니다. 잠시 뒤 다시 시도해 주세요";

/// The connection failed or broke before an answer came. A server error, a refusal such as HTTP 403 or a timeout is not this.
fn dropped(e: &str) -> bool {
    e.contains("error sending request")
}

/// One suggested step of a todo. Suggestions are never stored until the user adopts them.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SplitStep {
    pub title: String,
    #[serde(default)]
    pub due: Option<NaiveDate>,
}

#[derive(Deserialize)]
struct SplitPayload {
    steps: Vec<SplitStep>,
}

pub async fn split_todo(cfg: &Config, title: &str, detail: Option<&str>, due: Option<NaiveDate>, today: NaiveDate) -> Result<Vec<SplitStep>, String> {
    let args = serde_json::json!({ "title": title, "detail": detail, "due": due, "today": today });
    let mut steps = parse_payload::<SplitPayload>(call_tool(cfg, "split_todo", args).await?, "steps")?.steps;
    steps.retain(|s| !s.title.trim().is_empty());
    Ok(steps)
}

/// A project suggested from a plan document, and what the user sends back after editing it.
/// Nothing is stored until the user confirms.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ProjectDraft {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub stages: Vec<DraftStage>,
    /// The project's period, as the document states it (or as the user set it before confirming). An
    /// older server sends none.
    #[serde(default, deserialize_with = "lenient_period")]
    pub period: Option<DraftPeriod>,
}

/// Each end may be unknown.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DraftPeriod {
    #[serde(default, deserialize_with = "lenient_date")]
    pub start: Option<NaiveDate>,
    #[serde(default, deserialize_with = "lenient_date")]
    pub end: Option<NaiveDate>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DraftStage {
    pub name: String,
    #[serde(default)]
    pub tasks: Vec<DraftTask>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DraftTask {
    pub title: String,
    /// A date the server got wrong is dropped; the task stays.
    #[serde(default, deserialize_with = "lenient_date")]
    pub due: Option<NaiveDate>,
    #[serde(default)]
    pub detail: Option<String>,
    /// Set only by the user's confirmed draft, never by the AI.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
}

fn lenient_period<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<DraftPeriod>, D::Error> {
    let v = Option::<serde_json::Value>::deserialize(d)?;
    Ok(v.and_then(|v| serde_json::from_value(v).ok()))
}

fn lenient_date<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<NaiveDate>, D::Error> {
    let v = Option::<serde_json::Value>::deserialize(d)?;
    Ok(v.as_ref().and_then(|v| v.as_str()).and_then(|s| NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok()))
}

impl ProjectDraft {
    /// Trimmed, without blank stages or tasks.
    fn tidy(self) -> Self {
        let stages = self.stages.into_iter().filter_map(|s| {
            let tasks = s.tasks.into_iter().filter_map(|t| Some(DraftTask { title: nonempty(Some(t.title))?, due: t.due, detail: nonempty(t.detail), done: false })).collect();
            Some(DraftStage { name: nonempty(Some(s.name))?, tasks })
        });
        ProjectDraft { name: self.name.trim().to_string(), stages: stages.collect(), period: self.period }
    }
}

pub async fn draft_project(cfg: &Config, text: &str, filename: &str, today: NaiveDate) -> Result<ProjectDraft, String> {
    let args = serde_json::json!({ "text": text, "filename": filename, "today": today });
    Ok(parse_payload::<ProjectDraft>(call_tool(cfg, "draft_project", args).await?, "name/stages")?.tidy())
}

/// A task already in the stage, as the AI sees it.
#[derive(Debug, Clone, Serialize)]
pub struct StageTask {
    pub title: String,
    pub due: Option<NaiveDate>,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct StageView {
    pub name: String,
    pub tasks: Vec<StageTask>,
}

/// A task the AI suggests adding to a stage. Never stored until the user adopts it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SuggestedTask {
    pub title: String,
    #[serde(default, deserialize_with = "lenient_date")]
    pub due: Option<NaiveDate>,
    #[serde(default)]
    pub detail: Option<String>,
}

/// A due date the AI suggests for an existing task that has none, named by that task's title.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SuggestedDue {
    pub title: String,
    #[serde(default, deserialize_with = "lenient_date")]
    pub due: Option<NaiveDate>,
}

#[derive(Debug, Default, Deserialize)]
pub struct Suggestions {
    #[serde(default)]
    pub tasks: Vec<SuggestedTask>,
    #[serde(default)]
    pub dues: Vec<SuggestedDue>,
}

/// More than this is noise, whatever the server sends.
const MAX_SUGGESTED: usize = 5;

impl Suggestions {
    /// Trimmed, without blank titles, bad dates or repeats, at most `MAX_SUGGESTED` tasks.
    fn tidy(self) -> Self {
        let mut seen = std::collections::HashSet::new();
        let tasks = self
            .tasks
            .into_iter()
            .filter_map(|t| Some(SuggestedTask { title: nonempty(Some(t.title))?, due: t.due, detail: nonempty(t.detail) }))
            .filter(|t| seen.insert(t.title.clone()))
            .take(MAX_SUGGESTED)
            .collect();
        let mut seen = std::collections::HashSet::new();
        let dues = self
            .dues
            .into_iter()
            .filter_map(|d| Some(SuggestedDue { title: nonempty(Some(d.title))?, due: Some(d.due?) }))
            .filter(|d| seen.insert(d.title.clone()))
            .collect();
        Suggestions { tasks, dues }
    }
}

/// `text` is the project's source document text, empty when it has none.
pub async fn suggest_tasks(cfg: &Config, project: &str, stages: &[StageView], stage: &str, text: &str, today: NaiveDate) -> Result<Suggestions, String> {
    let args = serde_json::json!({ "project": project, "stages": stages, "stage": stage, "text": text, "today": today });
    Ok(parse_payload::<Suggestions>(call_tool(cfg, "suggest_tasks", args).await?, "tasks/dues")?.tidy())
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Character {
    Eaty,
    Norty,
    Weaty,
    Sophie,
}

/// The slice of a todo a character may see. Built only from todos the user listed.
#[derive(Debug, Clone, Serialize)]
pub struct ContextTodo {
    pub id: String,
    pub title: String,
    pub due: Option<NaiveDate>,
    pub detail: Option<String>,
    pub done: bool,
    pub in_progress: bool,
    pub done_note: Option<String>,
    pub history: Vec<crate::store::Change>,
}

impl From<&crate::store::Todo> for ContextTodo {
    fn from(t: &crate::store::Todo) -> Self {
        ContextTodo {
            id: t.id.clone(),
            title: t.title.clone(),
            due: t.due,
            detail: t.detail.clone(),
            done: t.done,
            in_progress: t.started_at.is_some() && !t.done,
            done_note: t.done_note.clone(),
            history: t.history.clone(),
        }
    }
}

/// Exactly what `character_chat` sends, so the UI can show what left the machine.
pub fn chat_args(character: Character, message: &str, context: &[ContextTodo]) -> serde_json::Value {
    serde_json::json!({ "character": character, "message": message, "context": context })
}

#[derive(Deserialize)]
struct ChatPayload {
    reply: String,
}

pub async fn character_chat(cfg: &Config, character: Character, message: &str, context: &[ContextTodo]) -> Result<String, String> {
    let args = chat_args(character, message, context);
    parse_payload::<ChatPayload>(call_tool(cfg, "character_chat", args).await?, "reply").map(|p| p.reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rmcp::model::ContentBlock;
    use serde_json::json;

    #[test]
    fn only_a_broken_connection_counts_as_dropped() {
        assert!(dropped("MCP 호출 실패: Transport send error: error sending request for url (https://서버/mcp)"));
        assert!(dropped("MCP 연결 실패: Send message error Transport [x] error: Client error: error sending request for url (http://서버/mcp), when send initialize request"));
        assert!(!dropped("MCP 연결 실패: Send message error Transport [x] error: unexpected server response: HTTP 403 Forbidden"));
        assert!(!dropped("시간 초과 (240초)"));
        assert!(!dropped("서버 오류: codex exited 1"));
        assert!(!dropped(UNSUPPORTED));
    }

    #[test]
    fn errors_never_show_the_server_address() {
        let e = format!("error sending request for url ({MCP_URL}): dns error for {}", "capture-mcp.146.56.113.33.sslip.io");
        let shown = redact_url(MCP_URL, e);
        assert!(!shown.contains("146.56"), "{shown}");
    }

    #[test]
    fn parses_structured_content() {
        let r = CallToolResult::structured(json!({"todos": [
            {"title": "보고서 제출", "due": "2026-11-05", "detail": "팀장 결재"},
            {"title": "교육 이수", "due": null, "detail": null}
        ]}));
        let todos = parse_result(r).unwrap();
        assert_eq!(todos.len(), 2);
        assert_eq!(todos[0].due, NaiveDate::from_ymd_opt(2026, 11, 5));
        assert_eq!(todos[1].due, None);
    }

    #[test]
    fn falls_back_to_text_json() {
        let r = CallToolResult::success(vec![
            ContentBlock::text("분석 결과"),
            ContentBlock::text(r#"{"todos":[{"title":"회의","due":null,"detail":null}]}"#),
        ]);
        assert_eq!(parse_result(r).unwrap()[0].title, "회의");
    }

    #[test]
    fn a_draft_may_leave_out_an_empty_section() {
        let r = CallToolResult::structured(json!({"planned": ["보고서 작성 예정"]}));
        let d: ReportDraft = parse_payload(r, "done/planned").unwrap();
        assert_eq!(d, ReportDraft { done: vec![], planned: vec!["보고서 작성 예정".into()] });
    }

    #[test]
    fn rejects_malformed_and_error_results() {
        let bad_date = CallToolResult::structured(json!({"todos": [{"title": "x", "due": "11/05", "detail": null}]}));
        assert!(parse_result(bad_date).unwrap_err().contains("응답 형식 오류"));
        assert!(parse_result(CallToolResult::structured(json!({"items": []}))).is_err());
        assert!(parse_result(CallToolResult::success(vec![ContentBlock::text("not json")])).is_err());
        let err = CallToolResult::error(vec![ContentBlock::text("codex 실패")]);
        assert!(parse_result(err).unwrap_err().contains("codex 실패"));
    }

    #[test]
    fn a_missing_tool_reads_as_unsupported_but_other_failures_do_not() {
        for msg in ["tool not found", "Unknown tool: split_todo", "Method not found"] {
            assert_eq!(parse_result(CallToolResult::error(vec![ContentBlock::text(msg)])).unwrap_err(), UNSUPPORTED, "{msg}");
            assert_eq!(call_error(msg), UNSUPPORTED, "{msg}");
        }
        assert!(call_error("connection reset").starts_with("MCP 호출 실패"));
        for msg in ["file not found", "extract tool: template not found"] {
            let e = parse_result(CallToolResult::error(vec![ContentBlock::text(msg)])).unwrap_err();
            assert!(e.starts_with("서버 오류"), "{e}");
        }
    }

    #[test]
    fn a_project_draft_drops_blanks_and_bad_dates_but_keeps_the_task() {
        let r = CallToolResult::structured(json!({ "name": " AX브릿지 ", "stages": [
            { "name": "예산 계획", "tasks": [
                { "title": " 예산 계획서 제출 ", "due": "2026-08-31", "detail": " " },
                { "title": "결과 보고", "due": "27.02.", "detail": "결과보고서" },
                { "title": "  ", "due": "2026-09-01", "detail": null }
            ]},
            { "name": " ", "tasks": [{ "title": "빈 단계의 업무", "due": null }] },
            { "name": "정산" }
        ]}));
        let d = parse_payload::<ProjectDraft>(r, "name/stages").unwrap().tidy();
        let task = |title: &str, due, detail: Option<&str>| DraftTask { title: title.into(), due, detail: detail.map(Into::into), done: false };
        assert_eq!(
            d,
            ProjectDraft {
                name: "AX브릿지".into(),
                period: None,
                stages: vec![
                    DraftStage { name: "예산 계획".into(), tasks: vec![task("예산 계획서 제출", NaiveDate::from_ymd_opt(2026, 8, 31), None), task("결과 보고", None, Some("결과보고서"))] },
                    DraftStage { name: "정산".into(), tasks: vec![] },
                ]
            }
        );
    }

    #[test]
    fn a_draft_period_tolerates_a_missing_field_a_bad_date_and_a_bad_shape() {
        let period = |v: serde_json::Value| parse_payload::<ProjectDraft>(CallToolResult::structured(json!({ "name": "a", "stages": [], "period": v })), "name/stages").unwrap().period;
        let day = |m, d| NaiveDate::from_ymd_opt(2026, m, d);
        assert_eq!(period(json!({ "start": "2026-08-01", "end": "2027-02-28" })), Some(DraftPeriod { start: day(8, 1), end: NaiveDate::from_ymd_opt(2027, 2, 28) }));
        assert_eq!(period(json!({ "start": "2026-08-01", "end": "later" })), Some(DraftPeriod { start: day(8, 1), end: None }));
        assert_eq!(period(json!({ "start": null, "end": null })), Some(DraftPeriod::default()));
        assert_eq!(period(json!("2026")), None, "a period of the wrong shape is no period");
        let old = parse_payload::<ProjectDraft>(CallToolResult::structured(json!({ "name": "a", "stages": [] })), "name/stages").unwrap();
        assert_eq!(old.period, None, "an older server sends none");
    }

    #[test]
    fn suggestions_drop_blanks_repeats_and_bad_dates_and_keep_the_task() {
        let r = CallToolResult::structured(json!({
            "tasks": [
                { "title": " 증빙 안내 ", "due": "2026-12-20", "detail": " " },
                { "title": "증빙 안내", "due": null, "detail": null },
                { "title": "  ", "due": null, "detail": null },
                { "title": "결과 보고", "due": "12/31", "detail": "학과별" },
                { "title": "c" }, { "title": "d" }, { "title": "e" }, { "title": "f" }
            ],
            "dues": [{ "title": "취합", "due": "2026-12-15" }, { "title": "취합", "due": "2026-12-16" }, { "title": "회의", "due": "곧" }]
        }));
        let s = parse_payload::<Suggestions>(r, "tasks/dues").unwrap().tidy();
        let titles: Vec<_> = s.tasks.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(titles, ["증빙 안내", "결과 보고", "c", "d", "e"], "blank and repeated titles go, five at most");
        assert_eq!((s.tasks[0].due, s.tasks[0].detail.clone()), (NaiveDate::from_ymd_opt(2026, 12, 20), None));
        assert_eq!((s.tasks[1].due, s.tasks[1].detail.as_deref()), (None, Some("학과별")));
        assert_eq!(s.dues, vec![SuggestedDue { title: "취합".into(), due: NaiveDate::from_ymd_opt(2026, 12, 15) }], "a due with no valid date is no suggestion");
    }

    #[test]
    fn chat_args_carry_the_character_message_and_context() {
        let ctx = [ContextTodo { id: "a".into(), title: "보고".into(), due: None, detail: None, done: false, in_progress: true, done_note: None, history: vec![] }];
        let v = chat_args(Character::Norty, "독촉해줘", &ctx);
        assert_eq!((v["character"].as_str(), v["message"].as_str(), v["context"][0]["in_progress"].as_bool()), (Some("norty"), Some("독촉해줘"), Some(true)));
    }
}
