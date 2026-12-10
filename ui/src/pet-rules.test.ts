import assert from "node:assert/strict";
import { CLICK_ACTION, clickNag, forEnabled, reactions } from "./pet-rules.ts";
import { CHARACTER_LABEL, DEFAULT_LOOKS, parsePet, shadeOf } from "./pet-settings.ts";

const todo = (id: string, o: Record<string, unknown> = {}) =>
  ({ id, title: `t-${id}`, due: null, done: false, done_at: null, parent_id: null, created_at: `2026-01-0${id.length}`, ...o }) as never;
const TODAY = "2026-11-30";
const none = () => new Set<string>();
const withoutSuggestions = (rs: ReturnType<typeof reactions>) => rs.filter((r) => !r.key.startsWith("date:") && !r.key.startsWith("week:"));
const lines = (rs: ReturnType<typeof reactions>, c: string) => rs.filter((r) => r.character === c).map((r) => r.line);

assert.deepEqual(reactions(null, [todo("a", { done: true })], TODAY, none()), [], "first poll never celebrates an already-done todo");

const finished = withoutSuggestions(reactions(
  [todo("a", { due: "2026-12-01" }), todo("b", { due: "2026-12-05" }), todo("c", { due: "2026-12-02" })],
  [todo("a", { due: "2026-12-01", done: true }), todo("b", { due: "2026-12-05" }), todo("c", { due: "2026-12-02" })],
  TODAY,
  none(),
));
assert.equal(finished.length, 2);
assert.deepEqual(lines(finished, "weaty"), ['좋아, 다음! "t-c"'], "mint hae-jji points at the earliest-due open todo");
assert.equal(lines(finished, "sophie").length, 1, "sophie cheers once");
assert.deepEqual(finished.find((r) => r.character === "weaty")?.todoIds, ["c"], "next-work bubble targets the named next task, not the completed ID in its reaction key");
assert.deepEqual(finished.find((r) => r.character === "sophie")?.todoIds, ["a"], "a celebration opens the task that was completed");

const lastOne = reactions([todo("a")], [todo("a", { done: true })], TODAY, none());
assert.deepEqual(lines(lastOne, "weaty"), ["좋아, 다음!"], "no next todo, no title");
assert.deepEqual(lastOne.find((r) => r.character === "weaty")?.todoIds, [], "a generic no-next reaction has no invented target");

const overdueSet = [todo("o", { due: "2026-11-29" }), todo("kid", { due: "2026-11-01", parent_id: "o" }), todo("fine", { due: TODAY }), todo("d", { due: "2026-11-01", done: true })];
const nag = withoutSuggestions(reactions(overdueSet, overdueSet, TODAY, none()));
assert.deepEqual(nag.map((r) => r.key), [`overdue:o:${TODAY}`], "only top-level, open, past-due todos nag");
assert.equal(nag[0].character, "norty");
assert.deepEqual(nag[0].todoIds, ["o"], "overdue bubble opens the overdue original rather than its child or another task");
assert.deepEqual(withoutSuggestions(reactions(overdueSet, overdueSet, TODAY, new Set([`overdue:o:${TODAY}`]))), [], "a nag already seen today stays quiet");
assert.ok(reactions(overdueSet, overdueSet, "2026-12-01", new Set([`overdue:o:${TODAY}`])).some((r) => r.key === "overdue:o:2026-12-01"), "it comes back the next day");

const many = Array.from({ length: 6 }, (_, i) => todo(`m${i}`, { due: `2026-11-0${i + 1}` }));
assert.equal(withoutSuggestions(reactions(many, many, TODAY, none())).length, 3, "a backlog nags a few at a time");

const crowded = [todo("x1", { due: "2026-12-03" }), todo("x2", { due: "2026-12-03" }), todo("x3", { due: "2026-12-03" }), todo("x4", { due: "2026-12-03", done: true })];
const busy = withoutSuggestions(reactions(crowded, crowded, TODAY, none()));
assert.equal(busy.length, 1);
assert.match(busy[0].line, /12\/03.*3개.*업무 집중/);
assert.ok(!busy[0].line.includes("충돌"));
assert.deepEqual(busy[0].todoIds, ["x1", "x2", "x3"], "a busy-day bubble includes exactly the open tasks represented by its count");
const far = [todo("y1", { due: "2026-12-20" }), todo("y2", { due: "2026-12-20" }), todo("y3", { due: "2026-12-20" })];
assert.deepEqual(withoutSuggestions(reactions(far, far, TODAY, none())), [], "beyond 7 days is not crowded yet");
const two = [todo("z1", { due: "2026-12-03" }), todo("z2", { due: "2026-12-03" })];
assert.deepEqual(withoutSuggestions(reactions(two, two, TODAY, none())), [], "two is not crowded");

const everyone = reactions([todo("a")], [todo("a", { done: true })], TODAY, none());
assert.deepEqual(forEnabled(everyone, { eaty: true, norty: true, weaty: false, sophie: true }).map((r) => r.character), ["sophie"], "a disabled character says nothing");
assert.deepEqual(forEnabled(everyone, { eaty: false, norty: false, weaty: false, sophie: false }), []);

const dflt = { visible: true, characters: { eaty: true, norty: true, weaty: true, sophie: true }, extras: { miniGlyphs: false, chat: false, split: false }, looks: DEFAULT_LOOKS };
assert.deepEqual(parsePet(null), dflt, "a fresh install shows the pets");
assert.equal(parsePet('{"visible":false}').visible, false, "a user who hid the pets keeps them hidden");
assert.deepEqual(parsePet("{not json"), dflt, "corrupt storage falls back to the default");
assert.deepEqual(parsePet('{"visible":true,"characters":{"norty":false,"eaty":"x"}}'), { ...dflt, visible: true, characters: { eaty: true, norty: false, weaty: true, sophie: true } });
assert.equal(parsePet('{"visible":true,"characters":{"eaty":true,"norty":true,"sophie":false}}').characters.weaty, true, "settings saved before weaty existed turn her on");

const MON = "2026-11-30";
const TUE = "2026-12-01";
const working = [todo("w1", { started_at: "2026-11-29T01:00:00Z", title: "옛 일" }), todo("w2", { started_at: "2026-11-30T01:00:00Z", title: "보고서" }), todo("w3", { started_at: "2026-11-30T02:00:00Z", done: true })];
const doing = reactions(working, working, TUE, none()).filter((r) => r.key.startsWith("doing:"));
assert.deepEqual(doing.map((r) => r.line), ['지금은 "보고서" 하는 중'], "hae-jji names the newest started, still-open todo, once");
assert.deepEqual(doing[0].todoIds, ["w2"], "in-progress bubble opens the named current task");
assert.equal(doing[0].character, "weaty", "the mint character owns work in progress");
assert.deepEqual(reactions(working, working, TUE, new Set([doing[0].key])).filter((r) => r.key.startsWith("doing:")), [], "not again the same day");
assert.equal(reactions(working, working, "2026-12-02", new Set([doing[0].key])).filter((r) => r.key.startsWith("doing:")).length, 1, "again tomorrow");

const loose = [todo("u1", { title: "첫째" }), todo("u2", { title: "둘째" }), todo("kid", { parent_id: "u1" }), todo("d", { due: "2026-12-02" }), todo("d2", { due: "2026-12-02" }), todo("d3", { due: "2026-12-03", done: true })];
const ask = reactions(loose, loose, TUE, none()).filter((r) => r.character === "weaty");
assert.equal(ask.length, 1, "one date question per poll");
assert.equal(ask[0].line, '"첫째" 마감이 없네요. 12/03쯤 어때요?', "the emptiest weekday, not a crowded one");
assert.deepEqual(ask[0].todoIds, ["u1"], "suggested-date bubble opens the undated task, not another task on the suggested date");
assert.equal(reactions(loose, loose, "2026-12-04", none()).filter((r) => r.character === "weaty")[0].line.includes("12/07"), true, "a Friday skips the weekend");
const second = reactions(loose, loose, TUE, new Set([ask[0].key])).filter((r) => r.character === "weaty");
assert.match(second[0].line, /둘째/, "next poll asks about the next todo");
assert.deepEqual(second[0].todoIds, ["u2"], "advancing the suggestion also advances its target ID");

const week = [todo("m1", { due: "2026-11-30" }), todo("m2", { due: "2026-12-06" }), todo("m3", { due: "2026-12-07" }), todo("m4", { due: "2026-12-02", done: true })];
assert.deepEqual(lines(reactions(week, week, MON, none()), "weaty"), ["이번 주 마감 2개"], "Monday summarizes the open todos due Mon to Sun");
assert.deepEqual(reactions(week, week, MON, none()).find((r) => r.key === `week:${MON}`)?.todoIds, ["m1", "m2"], "weekly summary excludes next-week and completed tasks");
assert.deepEqual(reactions(week, week, MON, new Set([`week:${MON}`])), [], "once per Monday");
assert.deepEqual(lines(reactions(week, week, TUE, none()), "weaty"), [], "no weekly line on other days");
assert.deepEqual(lines(reactions([todo("z", { due: "2026-12-20" })], [todo("z", { due: "2026-12-20" })], MON, none()), "weaty"), [], "nothing due this week, nothing to say");
assert.deepEqual(parsePet('{"extras":{"miniGlyphs":true,"chat":"yes"}}').extras, { miniGlyphs: true, chat: false, split: false }, "extras turn on only with a real true");
assert.deepEqual(parsePet('{"extras":5,"characters":null}'), dflt, "wrong shapes fall back");
const styled = parsePet('{"looks":{"eaty":{"body":"#ABCDEF","eyes":"happy","mouth":"open","accessories":["ribbon","hat","crown","hat"]},"norty":{"body":"red","eyes":"x","mouth":3,"accessories":null},"weaty":"junk"}}').looks;
assert.deepEqual(styled.eaty, { body: "#abcdef", eyes: "happy", mouth: "open", accessories: ["hat", "ribbon"] }, "valid parts are kept; accessories are worn together, once each, in drawing order");
assert.deepEqual(styled.norty, DEFAULT_LOOKS.norty, "invalid parts fall back one by one");
assert.deepEqual([styled.weaty, styled.sophie], [DEFAULT_LOOKS.weaty, DEFAULT_LOOKS.sophie], "missing or junk looks fall back");
const legacy = parsePet('{"looks":{"eaty":{"accessory":"glasses"},"norty":{"accessory":"none"}}}').looks;
assert.deepEqual([legacy.eaty.accessories, legacy.norty.accessories], [["glasses"], []], "a look saved with one accessory still loads");
assert.equal(shadeOf("#ffffff"), "#d1d1d1");
assert.deepEqual(CHARACTER_LABEL, { eaty: "담찌", norty: "마찌", weaty: "해찌", sophie: "모찌" }, "renamed characters retain their saved internal identities");
console.log("pet-rules ok");

const first = () => 0;
const last = (n: number) => n - 1;
const pool = [todo("x", { due: "2026-12-05" }), todo("y", { done: true }), todo("z", { parent_id: "x" }), todo("w", { due: "2026-11-01" })];
assert.deepEqual(clickNag(pool, TODAY, first), { character: "norty", key: "click:norty", line: '"t-x" 아직이야? 빨리 해.', todoIds: ["x"] }, "norty names an open top-level todo in its blunt voice");
assert.deepEqual(clickNag(pool, TODAY, last).todoIds, ["w"], "done todos and subtasks are never picked");
assert.equal(clickNag(pool, TODAY, last).line, '"t-w" 기한 지났잖아. 지금 당장!', "an overdue pick gets the overdue line");
assert.deepEqual(clickNag([todo("y", { done: true })], TODAY, first), { character: "norty", key: "click:norty", line: "남은 일이 없네. 인정.", todoIds: [] }, "nothing left means a shrug and no target");
assert.deepEqual(CLICK_ACTION, { eaty: "open", norty: "nag", weaty: "weekly", sophie: "chat" }, "eaty opens the app, weaty opens the weekly report, sophie opens chat, norty nags");
