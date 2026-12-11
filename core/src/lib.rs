pub mod doc_text;
pub mod fixture;
mod assistant_api;
mod date_phrase;
mod project_api;
mod capture_review_api;
pub mod remote;
pub mod store;

#[cfg(test)]
mod trash_api_tests;
#[cfg(test)]
mod capture_review_api_tests;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use serde::Deserialize;
use axum::{Json, Router};
use std::path::PathBuf;
use std::sync::Arc;
use store::{Capture, CaptureStatus, Store};

pub const PORT: u16 = 47321;

#[derive(Clone)]
struct App {
    store: Arc<Store>,
    dir: PathBuf,
}

/// `CAPTURE_TODO_DATA`, else the OS data dir + `capture-todo`.
pub fn data_dir() -> PathBuf {
    std::env::var_os("CAPTURE_TODO_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::data_dir().unwrap_or_else(|| ".".into()).join("capture-todo"))
}

/// Serves `/api/*` on 127.0.0.1:`port`, plus `ui_dir` as static files when given (web mode).
pub async fn serve(dir: PathBuf, ui_dir: Option<PathBuf>, port: u16) -> std::io::Result<()> {
    let mut app = router(dir)?;
    if let Some(ui) = ui_dir {
        app = app.fallback_service(tower_http::services::ServeDir::new(ui));
    }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    axum::serve(listener, app).await
}

pub fn router(dir: PathBuf) -> std::io::Result<Router> {
    std::fs::create_dir_all(dir.join("images"))?;
    let app = App { store: Arc::new(Store::open(&dir)?), dir };
    // The Tauri webview loads the UI from its own origin and calls this server cross-origin.
    let cors = tower_http::cors::CorsLayer::new()
        .allow_origin(
            ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
                .map(HeaderValue::from_static),
        )
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE])
        .allow_headers([header::CONTENT_TYPE]);
    Ok(Router::new()
        .route("/api/state", get(get_state))
        .route("/api/trash", get(get_trash))
        .route("/api/trash/restore", post(restore_trash))
        .route("/api/trash/purge", post(purge_trash))
        .route("/api/config", get(get_config).put(put_config))
        .route("/api/config/test", post(test_config))
        .route("/api/captures", post(post_capture))
        .route("/api/captures/{id}/image", get(capture_image))
        .route("/api/captures/{id}", axum::routing::delete(delete_capture))
        .route("/api/captures/{id}/retry", post(retry_capture))
        .merge(capture_review_api::routes())
        .route("/api/todos", post(add_todo))
        .route("/api/calls", post(add_call))
        .route("/api/calls/{id}", patch(link_call).delete(delete_call))
        .route("/api/todos/{id}/split", post(split_todo))
        .route("/api/assistant/chat", post(assistant_chat))
        .route("/api/todos/{id}", patch(patch_todo).delete(delete_todo))
        .route("/api/todos/{id}/finish", post(finish_todo))
        .route("/api/pending/{id}/resolve", post(resolve_pending))
        .route("/api/reports", axum::routing::put(save_report))
        .route("/api/reports/sources", post(report_sources))
        .merge(project_api::routes())
        .merge(assistant_api::routes())
        .layer(DefaultBodyLimit::max(30 * 1024 * 1024))
        .layer(cors)
        .with_state(app))
}

type ApiResult = Result<Response, (StatusCode, String)>;

fn internal(e: std::io::Error) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

fn mime_for(image: &str) -> &'static str {
    if image.ends_with(".jpg") {
        "image/jpeg"
    } else {
        "image/png"
    }
}

async fn get_state(State(app): State<App>) -> Json<store::Data> {
    Json(app.store.snapshot())
}

async fn get_trash(State(app): State<App>) -> Json<Vec<store::TrashItem>> {
    Json(app.store.trash_items())
}

#[derive(Deserialize)]
struct TrashSelection {
    ids: Vec<String>,
    #[serde(default)]
    confirm: bool,
}

async fn restore_trash(State(app): State<App>, Json(selection): Json<TrashSelection>) -> ApiResult {
    let restored = app.store.restore_trash(&selection.ids).map_err(internal)?;
    Ok(Json(restored).into_response())
}

async fn purge_trash(State(app): State<App>, Json(selection): Json<TrashSelection>) -> ApiResult {
    if !selection.confirm {
        return Err((StatusCode::BAD_REQUEST, "영구 삭제 확인이 필요합니다".into()));
    }
    let count = app.store.purge_trash(&selection.ids).map_err(|e| {
        if e.kind() == std::io::ErrorKind::InvalidInput {
            (StatusCode::CONFLICT, e.to_string())
        } else {
            internal(e)
        }
    })?;
    Ok(Json(serde_json::json!({ "count": count })).into_response())
}

async fn post_capture(State(app): State<App>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let ext = match headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
        Some("image/png") => "png",
        Some("image/jpeg") => "jpg",
        other => return Err((StatusCode::UNSUPPORTED_MEDIA_TYPE, format!("png/jpeg만 지원: {other:?}"))),
    };
    if body.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "빈 이미지".into()));
    }
    let id = store::new_id();
    let image = format!("{id}.{ext}");
    tokio::fs::write(app.dir.join("images").join(&image), &body).await.map_err(internal)?;
    let capture = app.store.create_capture(id, image).map_err(internal)?;
    tokio::spawn(run(app, capture.clone()));
    Ok((StatusCode::CREATED, Json(capture)).into_response())
}

/// The file name comes from the store (server-generated), never from the request.
async fn capture_image(State(app): State<App>, Path(id): Path<String>) -> ApiResult {
    let Some(image) = app.store.capture_image(&id) else {
        return Err((StatusCode::NOT_FOUND, "없는 캡처".into()));
    };
    let bytes = tokio::fs::read(app.dir.join("images").join(&image)).await.map_err(internal)?;
    // Evidence can be permanently deleted: do not retain a year-long browser copy.
    let cache = (header::CACHE_CONTROL, "no-store");
    Ok(([(header::CONTENT_TYPE, mime_for(&image)), cache], bytes).into_response())
}

async fn retry_capture(State(app): State<App>, Path(id): Path<String>) -> ApiResult {
    match app.store.retry(&id).map_err(internal)? {
        Some(capture) => {
            tokio::spawn(run(app, capture.clone()));
            Ok((StatusCode::ACCEPTED, Json(capture)).into_response())
        }
        None => Err((StatusCode::CONFLICT, "없거나 분석 중인 캡처, 확인을 기다리는 캡처는 다시 분석할 수 없습니다. 추출 내용을 먼저 등록하거나 버려주세요.".into())),
    }
}

async fn delete_capture(State(app): State<App>, Path(id): Path<String>) -> ApiResult {
    match app.store.delete_capture(&id).map_err(internal)? {
        true => Ok(StatusCode::NO_CONTENT.into_response()),
        false => Err((StatusCode::CONFLICT, "없거나 분석 중인 캡처는 지울 수 없음".into())),
    }
}

/// What the settings dialog may see: never the token itself.
#[derive(serde::Serialize)]
struct ConfigView {
    has_token: bool,
}

async fn get_config(State(app): State<App>) -> ApiResult {
    let cfg = remote::Config::load(&app.dir).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(ConfigView { has_token: cfg.mcp_token.is_some() }).into_response())
}

#[derive(Deserialize)]
struct ConfigPut {
    mcp_token: Option<String>,
}

async fn put_config(State(app): State<App>, Json(p): Json<ConfigPut>) -> ApiResult {
    remote::Config::save(&app.dir, p.mcp_token).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    get_config(State(app)).await
}

/// Unsaved form values override the stored config, so the dialog can check before saving.
#[derive(Deserialize, Default)]
struct ConfigTest {
    mcp_token: Option<String>,
}

async fn test_config(State(app): State<App>, body: Option<Json<ConfigTest>>) -> ApiResult {
    let t = body.map(|Json(t)| t).unwrap_or_default();
    let mut cfg = remote::Config::load(&app.dir).unwrap_or_default();
    if let Some(token) = t.mcp_token.filter(|t| !t.trim().is_empty()) {
        cfg.mcp_token = Some(token.trim().to_string());
    }
    Ok(Json(remote::probe(&cfg).await).into_response())
}

async fn add_todo(State(app): State<App>, Json(p): Json<store::NewTodo>) -> ApiResult {
    if p.priority > 3 {
        return Err((StatusCode::BAD_REQUEST, "중요도는 0~3".into()));
    }
    if p.parent_id.as_deref().is_some_and(|id| !app.store.has_todo(id)) {
        return Err((StatusCode::BAD_REQUEST, "없는 상위 할일".into()));
    }
    match app.store.add_todo(p.todo, p.priority, p.repeat, p.parent_id).map_err(internal)? {
        Some(store::Added::Todo(t)) => Ok((StatusCode::CREATED, Json(t)).into_response()),
        // Looks like a listed todo: parked for the user to compare, answered with 202.
        Some(store::Added::Held(p)) => Ok((StatusCode::ACCEPTED, Json(serde_json::json!({ "pending": p }))).into_response()),
        None => Err((StatusCode::BAD_REQUEST, "업무내용은 비울 수 없습니다".into())),
    }
}

/// Suggestions only: nothing is written until the user adds the steps they keep.
async fn split_todo(State(app): State<App>, Path(id): Path<String>) -> ApiResult {
    let Some(t) = app.store.snapshot().todos.into_iter().find(|t| t.id == id) else {
        return Err((StatusCode::NOT_FOUND, "없는 할일".into()));
    };
    let cfg = remote::Config::load(&app.dir).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let today = chrono::Local::now().date_naive();
    let steps = remote::split_todo(&cfg, &t.title, t.detail.as_deref(), t.due, today).await.map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
    Ok(Json(serde_json::json!({ "steps": steps })).into_response())
}

#[derive(Deserialize)]
struct ChatRequest {
    character: remote::Character,
    message: String,
    #[serde(default)]
    todo_ids: Vec<String>,
}

/// The character sees only the todos listed in `todo_ids`; `sent` echoes the payload that left the machine.
async fn assistant_chat(State(app): State<App>, Json(r): Json<ChatRequest>) -> ApiResult {
    let message = r.message.trim();
    if message.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "메시지를 입력하세요".into()));
    }
    let todos = app.store.snapshot().todos;
    let mut context: Vec<remote::ContextTodo> = Vec::new();
    for id in &r.todo_ids {
        if let Some(t) = todos.iter().find(|t| &t.id == id).filter(|t| !context.iter().any(|c| c.id == t.id)) {
            context.push(t.into());
        }
    }
    let cfg = remote::Config::load(&app.dir).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let reply = remote::character_chat(&cfg, r.character, message, &context).await.map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
    Ok(Json(serde_json::json!({ "reply": reply, "sent": remote::chat_args(r.character, message, &context) })).into_response())
}

async fn resolve_pending(State(app): State<App>, Path(id): Path<String>, Json(r): Json<store::Resolve>) -> ApiResult {
    match app.store.resolve(&id, r).map_err(internal)? {
        true => Ok(StatusCode::NO_CONTENT.into_response()),
        false => Err((StatusCode::NOT_FOUND, "이미 처리했거나 연결할 할일이 없습니다".into())),
    }
}

async fn patch_todo(State(app): State<App>, Path(id): Path<String>, Json(p): Json<store::TodoPatch>) -> ApiResult {
    if p.priority.is_some_and(|n| n > 3) {
        return Err((StatusCode::BAD_REQUEST, "중요도는 0~3".into()));
    }
    if p.title.as_deref().is_some_and(|t| t.trim().is_empty()) {
        return Err((StatusCode::BAD_REQUEST, "업무내용은 비울 수 없습니다".into()));
    }
    project_api::answer(false, app.store.update_todo(&id, p))
}

async fn finish_todo(State(app): State<App>, Path(id): Path<String>, Json(f): Json<store::Finish>) -> ApiResult {
    if f.follow_ups.iter().any(|n| n.priority > 3) {
        return Err((StatusCode::BAD_REQUEST, "중요도는 0~3".into()));
    }
    match app.store.finish_todo(&id, f).map_err(internal)? {
        true => Ok(StatusCode::NO_CONTENT.into_response()),
        false => Err((StatusCode::NOT_FOUND, "없는 할일".into())),
    }
}

/// The 실시 period and the 예정 period of a weekly report.
#[derive(Deserialize)]
struct Periods {
    start: chrono::NaiveDate,
    end: chrono::NaiveDate,
    planned_start: chrono::NaiveDate,
    planned_end: chrono::NaiveDate,
}

fn checked(p: Periods) -> Result<Periods, (StatusCode, String)> {
    match p.end < p.start || p.planned_end < p.planned_start {
        true => Err((StatusCode::BAD_REQUEST, "끝 날짜가 시작 날짜보다 앞입니다".into())),
        false => Ok(p),
    }
}

async fn report_sources(State(app): State<App>, Json(p): Json<Periods>) -> ApiResult {
    let p = checked(p)?;
    let (done, planned) = app.store.report_items(p.start, p.end, p.planned_end);
    Ok(Json(serde_json::json!({ "done": done, "planned": planned })).into_response())
}

async fn save_report(State(app): State<App>, Json(r): Json<store::Report>) -> ApiResult {
    checked(Periods { start: r.start, end: r.end, planned_start: r.planned_start, planned_end: r.planned_end })?;
    app.store.save_report(r).map_err(internal)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
struct NewCall {
    #[serde(default)]
    who: String,
    #[serde(default)]
    memo: String,
    #[serde(default)]
    todo_id: Option<String>,
}

#[derive(Deserialize)]
struct CallLink {
    todo_id: Option<String>,
}

async fn link_call(State(app): State<App>, Path(id): Path<String>, Json(p): Json<CallLink>) -> ApiResult {
    match app.store.set_call_todo(&id, p.todo_id).map_err(internal)? {
        true => Ok(StatusCode::NO_CONTENT.into_response()),
        false => Err((StatusCode::NOT_FOUND, "없는 메모이거나 없는 할일".into())),
    }
}

async fn add_call(State(app): State<App>, Json(p): Json<NewCall>) -> ApiResult {
    if p.todo_id.as_deref().is_some_and(|id| !app.store.has_todo(id)) {
        return Err((StatusCode::BAD_REQUEST, "없는 할일".into()));
    }
    match app.store.add_call(&p.who, &p.memo, p.todo_id).map_err(internal)? {
        Some(n) => Ok((StatusCode::CREATED, Json(n)).into_response()),
        None => Err((StatusCode::BAD_REQUEST, "통화 상대나 메모를 입력하세요".into())),
    }
}

async fn delete_call(State(app): State<App>, Path(id): Path<String>) -> ApiResult {
    match app.store.delete_call(&id).map_err(internal)? {
        true => Ok(StatusCode::NO_CONTENT.into_response()),
        false => Err((StatusCode::NOT_FOUND, "없는 메모".into())),
    }
}

async fn delete_todo(State(app): State<App>, Path(id): Path<String>) -> ApiResult {
    match app.store.delete_todo(&id).map_err(internal)? {
        true => Ok(StatusCode::NO_CONTENT.into_response()),
        false => Err((StatusCode::NOT_FOUND, "없는 할일".into())),
    }
}

async fn run(app: App, capture: Capture) {
    let outcome = async {
        app.store.set_status(&capture.id, CaptureStatus::Running).map_err(|e| e.to_string())?;
        let bytes = tokio::fs::read(app.dir.join("images").join(&capture.image))
            .await
            .map_err(|e| format!("이미지 읽기 실패: {e}"))?;
        let cfg = remote::Config::load(&app.dir)?;
        let today = chrono::Local::now().date_naive();
        let todos = remote::extract_todos(&cfg, &bytes, mime_for(&capture.image), today).await?;
        app.store.stage_review(&capture.id, todos).map_err(|e| e.to_string())
    }
    .await;
    if let Err(error) = outcome {
        eprintln!("capture {} failed: {error}", capture.id);
        if let Err(e) = app.store.set_status(&capture.id, CaptureStatus::Failed { error }) {
            eprintln!("capture {}: could not record failure: {e}", capture.id);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use axum::body::{to_bytes, Body};
    use axum::http::{header, Request, StatusCode};
    use rmcp::schemars;
    use tower::ServiceExt;

    #[derive(Clone)]
    struct Stub;

    pub(crate) static SOPHIE_REPLY_STARTED: tokio::sync::Notify = tokio::sync::Notify::const_new();
    pub(crate) static SOPHIE_REPLY_CONTINUE: tokio::sync::Notify = tokio::sync::Notify::const_new();

    #[derive(serde::Deserialize, schemars::JsonSchema)]
    struct StubArgs {
        #[serde(default)]
        message: String,
        #[serde(default)]
        title: String,
        #[serde(default)]
        context: Vec<serde_json::Value>,
        #[serde(default)]
        text: String,
        #[serde(default)]
        stage: String,
        #[serde(default)]
        stages: Vec<serde_json::Value>,
    }

    #[rmcp::tool_router(server_handler)]
    impl Stub {
        #[rmcp::tool(description = "split")]
        async fn split_todo(&self, rmcp::handler::server::wrapper::Parameters(a): rmcp::handler::server::wrapper::Parameters<StubArgs>) -> Result<rmcp::model::CallToolResult, String> {
            Ok(rmcp::model::CallToolResult::structured(serde_json::json!({ "steps": [{ "title": format!("{} 준비", a.title), "due": null }, { "title": " ", "due": null }] })))
        }

        #[rmcp::tool(description = "chat")]
        async fn character_chat(&self, rmcp::handler::server::wrapper::Parameters(a): rmcp::handler::server::wrapper::Parameters<StubArgs>) -> Result<rmcp::model::CallToolResult, String> {
            let ids: Vec<_> = a.context.iter().map(|c| c["id"].as_str().unwrap_or_default().to_string()).collect();
            if a.message.contains("응답대기테스트") {
                SOPHIE_REPLY_STARTED.notify_one();
                let _ = tokio::time::timeout(std::time::Duration::from_secs(5), SOPHIE_REPLY_CONTINUE.notified()).await;
            }
            let reply = if a.message.starts_with("당신은 Mozzi의 업무 비서 모찌입니다.") {
                serde_json::json!({ "reply": ids.join(","), "suggestions": [{ "title": "심사지 작성", "detail": "사용자 확인 전 초안", "due": "2026-12-04" }] }).to_string()
            } else { ids.join(",") };
            Ok(rmcp::model::CallToolResult::structured(serde_json::json!({ "reply": reply })))
        }

        /// Names the project after the text's first line and how many characters arrived.
        #[rmcp::tool(description = "draft")]
        async fn draft_project(&self, rmcp::handler::server::wrapper::Parameters(a): rmcp::handler::server::wrapper::Parameters<StubArgs>) -> Result<rmcp::model::CallToolResult, String> {
            let first: String = a.text.lines().next().unwrap_or_default().chars().take(20).collect();
            let name = format!("{first} ({}자)", a.text.chars().count());
            let tasks = serde_json::json!([{ "title": "계획서 제출", "due": "2026-08-31", "detail": null }, { "title": "결과 보고", "due": "27.02." }, { "title": " " }]);
            Ok(rmcp::model::CallToolResult::structured(serde_json::json!({ "name": name, "stages": [{ "name": "일정", "tasks": tasks }], "period": { "start": "2026-08-01", "end": "2027-02-28" } })))
        }

        /// Names its first task after the stage and the characters of document text that arrived; also sends a
        /// blank, a repeat, a bad date, and dates for every task of the stage plus one it does not have.
        #[rmcp::tool(description = "suggest")]
        async fn suggest_tasks(&self, rmcp::handler::server::wrapper::Parameters(a): rmcp::handler::server::wrapper::Parameters<StubArgs>) -> Result<rmcp::model::CallToolResult, String> {
            let have = a.stages.iter().find(|s| s["name"] == a.stage.as_str()).map(|s| s["tasks"].as_array().cloned().unwrap_or_default()).unwrap_or_default();
            let mut dues: Vec<_> = have.iter().filter(|t| t["due"].is_null()).map(|t| serde_json::json!({ "title": t["title"], "due": "2026-12-15" })).collect();
            dues.push(serde_json::json!({ "title": "없는 업무", "due": "2026-12-15" }));
            let first = format!("{} 점검 ({}자, 기존 {}개)", a.stage, a.text.chars().count(), have.len());
            Ok(rmcp::model::CallToolResult::structured(serde_json::json!({
                "tasks": [{ "title": first, "due": "2026-12-20", "detail": null }, { "title": " ", "due": null }, { "title": format!(" {first} "), "due": null }, { "title": "결과 보고", "due": "12/31", "detail": "학과별" }],
                "dues": dues,
            })))
        }
    }

    /// A server with `split_todo`, `character_chat`, `draft_project` and `suggest_tasks` but not the older tools, shared by
    /// every test in the process.
    pub(crate) fn stub_server() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                tokio::runtime::Runtime::new().unwrap().block_on(async {
                    let mcp = rmcp::transport::streamable_http_server::StreamableHttpService::new(|| Ok(Stub), rmcp::transport::streamable_http_server::session::local::LocalSessionManager::default().into(), Default::default());
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    tx.send(listener.local_addr().unwrap().port()).unwrap();
                    axum::serve(listener, axum::Router::new().nest_service("/mcp", mcp)).await.unwrap();
                })
            });
            std::env::set_var("MCP_URL", format!("http://127.0.0.1:{}/mcp", rx.recv().unwrap()));
        });
    }

    fn json_req(method: &str, uri: &str, body: serde_json::Value) -> Request<Body> {
        Request::builder().method(method).uri(uri).header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap()
    }

    async fn state(app: &axum::Router) -> serde_json::Value {
        serde_json::from_str(&send(app, Request::get("/api/state").body(Body::empty()).unwrap()).await.1).unwrap()
    }

    async fn add(app: &axum::Router, body: serde_json::Value) -> String {
        let (s, b) = send(app, json_req("POST", "/api/todos", body)).await;
        assert_eq!(s, StatusCode::CREATED, "{b}");
        serde_json::from_str::<serde_json::Value>(&b).unwrap()["id"].as_str().unwrap().to_string()
    }

    async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, String) {
        let res = app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        (status, String::from_utf8(to_bytes(res.into_body(), usize::MAX).await.unwrap().to_vec()).unwrap())
    }

    fn put(body: &str) -> Request<Body> {
        Request::put("/api/config").header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap()
    }

    #[tokio::test]
    async fn config_round_trips_and_never_returns_the_token() {
        let dir = std::env::temp_dir().join(format!("ct-cfg-{}", super::store::new_id()));
        let app = super::router(dir.clone()).unwrap();
        let get = || Request::get("/api/config").body(Body::empty()).unwrap();

        // An older config.json may still carry the server address; it is ignored.
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), r#"{"mcp_url":"https://old.example/mcp"}"#).unwrap();

        let (s, body) = send(&app, put(r#"{"mcp_token":"s3cret-tok"}"#)).await;
        assert_eq!(s, StatusCode::OK, "{body}");
        let (_, body) = send(&app, get()).await;
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap(), serde_json::json!({"has_token":true}));
        assert!(!body.contains("s3cret-tok"), "GET must not leak the token");

        send(&app, put(r#"{"mcp_token":"  "}"#)).await;
        assert_eq!(super::remote::Config::load(&dir).unwrap().mcp_token.as_deref(), Some("s3cret-tok"), "blank token keeps the stored one");
        assert!(!std::fs::read_to_string(dir.join("config.json")).unwrap().contains("mcp_url"), "save drops the old address");
    }

    #[tokio::test]
    async fn capture_image_serves_stored_bytes_and_404s_unknown() {
        let dir = std::env::temp_dir().join(format!("ct-api-{}", super::store::new_id()));
        let app = super::router(dir).unwrap();
        let png = b"\x89PNG\r\n\x1a\nfake".to_vec();
        let res = app
            .clone()
            .oneshot(
                Request::post("/api/captures")
                    .header(header::CONTENT_TYPE, "image/png")
                    .body(Body::from(png.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let created: serde_json::Value = serde_json::from_slice(&to_bytes(res.into_body(), usize::MAX).await.unwrap()).unwrap();
        let id = created["id"].as_str().unwrap();

        let res = app.clone().oneshot(Request::get(format!("/api/captures/{id}/image")).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(to_bytes(res.into_body(), usize::MAX).await.unwrap(), png, "served bytes match upload");

        for uri in ["/api/captures/nope/image", "/api/captures/..%2Fstore.json/image"] {
            let res = app.clone().oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(res.status(), StatusCode::NOT_FOUND, "{uri}");
        }
    }

    #[tokio::test]
    async fn split_returns_suggestions_and_writes_nothing() {
        stub_server();
        let app = super::router(std::env::temp_dir().join(format!("ct-split-{}", super::store::new_id()))).unwrap();
        let id = add(&app, serde_json::json!({ "title": "보고서" })).await;
        let before = state(&app).await;
        let (s, body) = send(&app, Request::post(format!("/api/todos/{id}/split")).body(Body::empty()).unwrap()).await;
        assert_eq!(s, StatusCode::OK, "{body}");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap(), serde_json::json!({ "steps": [{ "title": "보고서 준비", "due": null }] }), "blank steps are dropped");
        assert_eq!(state(&app).await, before, "the store is untouched");
        let (s, _) = send(&app, Request::post("/api/todos/nope/split").body(Body::empty()).unwrap()).await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn chat_sends_only_the_listed_todos_and_echoes_what_was_sent() {
        stub_server();
        let app = super::router(std::env::temp_dir().join(format!("ct-chat-{}", super::store::new_id()))).unwrap();
        let a = add(&app, serde_json::json!({ "title": "보고서" })).await;
        let b = add(&app, serde_json::json!({ "title": "교육 이수" })).await;
        let c = add(&app, serde_json::json!({ "title": "회의 자료" })).await;

        let req = serde_json::json!({ "character": "sophie", "message": " 힘내라고 해줘 ", "todo_ids": [c, a, "nope", a] });
        let (s, body) = send(&app, json_req("POST", "/api/assistant/chat", req)).await;
        assert_eq!(s, StatusCode::OK, "{body}");
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["reply"], format!("{c},{a}"), "the server saw the listed todos once each, in order");
        let titles: Vec<_> = v["sent"]["context"].as_array().unwrap().iter().map(|t| t["title"].as_str().unwrap()).collect();
        assert_eq!(titles, ["회의 자료", "보고서"]);
        assert!(!body.contains(&b) && !body.contains("교육 이수"), "an unlisted todo never appears");
        assert_eq!((v["sent"]["character"].as_str(), v["sent"]["message"].as_str()), (Some("sophie"), Some("힘내라고 해줘")));

        let none = serde_json::json!({ "character": "eaty", "message": "안녕" });
        let (_, body) = send(&app, json_req("POST", "/api/assistant/chat", none)).await;
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap()["sent"]["context"], serde_json::json!([]), "no ids, no context");
        for bad in [serde_json::json!({ "character": "bob", "message": "x" }), serde_json::json!({ "character": "norty", "message": "  " })] {
            let (s, _) = send(&app, json_req("POST", "/api/assistant/chat", bad)).await;
            assert!(s.is_client_error(), "{s}");
        }
    }

    #[tokio::test]
    async fn a_server_without_the_tool_gets_a_plain_korean_message() {
        stub_server();
        let cfg = super::remote::Config::default();
        let today = chrono::NaiveDate::from_ymd_opt(2026, 11, 2).unwrap();
        let err = super::remote::extract_todos(&cfg, b"x", "image/png", today).await.unwrap_err();
        assert_eq!(err, super::remote::UNSUPPORTED);
    }

    #[tokio::test]
    async fn calls_link_to_todos_over_http() {
        let app = super::router(std::env::temp_dir().join(format!("ct-call-{}", super::store::new_id()))).unwrap();
        let t = add(&app, serde_json::json!({ "title": "견적 회신" })).await;
        let child = add(&app, serde_json::json!({ "title": "견적 초안", "parent_id": t })).await;
        let (s, _) = send(&app, json_req("POST", "/api/todos", serde_json::json!({ "title": "x", "parent_id": "nope" }))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let (s, _) = send(&app, json_req("POST", "/api/calls", serde_json::json!({ "who": "김", "todo_id": "nope" }))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);

        let (s, body) = send(&app, json_req("POST", "/api/calls", serde_json::json!({ "who": "김과장", "memo": "견적", "todo_id": t }))).await;
        assert_eq!(s, StatusCode::CREATED, "{body}");
        let call = serde_json::from_str::<serde_json::Value>(&body).unwrap();
        assert_eq!(call["todo_id"], t.as_str());
        let uri = format!("/api/calls/{}", call["id"].as_str().unwrap());
        let (s, _) = send(&app, json_req("PATCH", &uri, serde_json::json!({ "todo_id": null }))).await;
        assert_eq!(s, StatusCode::NO_CONTENT);
        let st = state(&app).await;
        assert_eq!(st["calls"][0]["todo_id"], serde_json::Value::Null);
        let parent = st["todos"].as_array().unwrap().iter().find(|x| x["id"] == t.as_str()).unwrap();
        let kinds: Vec<_> = parent["history"].as_array().unwrap().iter().map(|c| c["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["split", "call_linked"]);
        assert_eq!(parent["history"][0]["child_ids"], serde_json::json!([child]));
        let (s, _) = send(&app, json_req("PATCH", "/api/calls/nope", serde_json::json!({ "todo_id": null }))).await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }
}
