import test from "node:test";
import assert from "node:assert/strict";
import { FakeFile, validSrt, wavBytes, m4aBytes, languageFiles } from "./helpers/fake-file.js";
import { scanWatch, previewWatch } from "../lib/watch-folder.js";

function fixture() {
  const session = { videoId:"video-A", channelId:"channel-A", sources:["Arabic"], labels:["Arabic"], baseline:[], results:{} };
  const page = { ...session, ok:true };
  const rows = [], files = [], calls = [], observed = new Map();
  let now = 100;
  const io = {
    now:()=>now, inspect:async()=>({page,rows}), files:async()=>files, save:async()=>{},
    process:async(target,component,file)=>{ calls.push([target.targetLanguage,component,file.name]); return {outcome:"complete"}; }
  };
  return {session,page,rows,files,calls,io,scan:async(step=5000)=>{now+=step;return scanWatch(session,io,observed);}};
}
test("late Arabic SRT and audio publish once each; other languages and temporary files are ignored",async()=>{
  const f=fixture();await f.scan();
  f.files.push(new FakeFile("Arabic.srt",validSrt()),new FakeFile("French.srt",validSrt()),new FakeFile(".media-1.tmp","data"));
  await f.scan();assert.equal(f.calls.length,0);await f.scan();await f.scan();
  f.files.push(new FakeFile("Arabic - audio.wav",wavBytes()));
  await f.scan();await f.scan(65000);await f.scan(65000);
  assert.deepEqual(f.calls,[["Arabic","subtitle","Arabic.srt"],["Arabic","audio","Arabic - audio.wav"]]);
  // Simulate panel reopening with a fresh observation map and persisted ledger.
  const restored=structuredClone(f.session);const observations=new Map();
  await scanWatch(restored,f.io,observations);await scanWatch(restored,{...f.io,now:()=>f.io.now()+6000},observations);
  assert.equal(f.calls.length,2);
});
test("wrong channel/video, visible work, baseline, and ambiguous formats never publish",async()=>{
  const f=fixture();
  f.files.push(new FakeFile("Arabic.srt",validSrt()),new FakeFile("Arabic - audio.m4a",m4aBytes()),new FakeFile("Arabic - audio.wav",wavBytes()));
  f.page.videoId="other";await assert.rejects(f.scan(),/paused/);f.page.videoId=f.session.videoId;
  f.page.channelId="other";await assert.rejects(f.scan(),/paused/);f.page.channelId=f.session.channelId;
  f.session.baseline=["Arabic.srt"];await f.scan();assert.match(await f.scan(),/Duplicate/);
  f.session.baseline=[];f.rows.push({language:"Arabic",subtitle:"Published",audio:"Processing"});await f.scan();
  f.session.format=".wav";await f.scan();assert.equal(f.calls.length,0);
});
test("interrupted operation is never silently replayed",async()=>{
  const f=fixture();f.files.push(new FakeFile("Arabic.srt",validSrt()));await f.scan();
  f.io.process=async()=>{throw Error("interrupted")};await assert.rejects(f.scan(),/interrupted/);
  await assert.rejects(f.scan(),/Review/);f.rows.push({language:"Arabic",subtitle:"Published"});await f.scan();
  assert.equal(Object.values(f.session.results)[0].outcome,"skipped");
});

test("all mode starts empty and discovers later languages with one-to-many destinations", async () => {
  const f = fixture();
  Object.assign(f.session, { mode: "all", sources: [], labels: ["Arabic", "Spanish", "Spanish (United States)"] });
  await f.scan();
  f.files.push(new FakeFile("Spanish (United States).srt", validSrt()), new FakeFile("English.srt", validSrt()));
  await f.scan(); await f.scan(); await f.scan(65000);
  f.files.push(new FakeFile("Arabic - audio.wav", wavBytes()));
  await f.scan(); await f.scan(65000); await f.scan(65000);
  assert.deepEqual(f.calls.map(([language, component]) => [language, component]),
    [["Spanish", "subtitle"], ["Spanish (United States)", "subtitle"], ["Arabic", "audio"]]);
});

test("unsupported new language is held without blocking supported arrivals", async () => {
  const f = fixture();
  f.session.mode = "all";
  f.files.push(new FakeFile("Unmapped.srt", validSrt()), new FakeFile("Arabic.srt", validSrt()));
  await f.scan(); await f.scan();
  assert.match(await f.scan(), /Unmapped/);
  assert.deepEqual(f.calls, [["Arabic", "subtitle", "Arabic.srt"]]);
});

test("retry targets the exact blocked file and never replays a recovered or visible upload", async () => {
  const f = fixture();
  const key = JSON.stringify(["Arabic", "subtitle"]);
  f.files.push(new FakeFile("Arabic.srt", validSrt()), new FakeFile("Arabic - audio.wav", wavBytes()));
  const observations = new Map();
  const retry = () => scanWatch(f.session, f.io, observations, key);
  f.session.results[key] = {language:"Arabic", component:"subtitle", file:"Arabic.srt", outcome:"blocked"};
  const start = f.io.now();
  await retry();
  f.io.now = () => start + 10000;
  await retry(); await retry();
  assert.deepEqual(f.calls, [["Arabic","subtitle","Arabic.srt"]]);
  for (const [component, state, file] of [["audio","Processing... 95%","Arabic - audio.wav"], ["subtitle","1 Published","Arabic.srt"]]) {
    const id = JSON.stringify(["Arabic",component]);
    f.session.results[id] = {language:"Arabic", component, file, outcome:"blocked"};
    f.rows.splice(0, f.rows.length, {language:"Arabic", [component]:state});
    f.page.videoId = "wrong";
    await assert.rejects(scanWatch(f.session,f.io,observations,id), /bound tab/);
    f.page.videoId = f.session.videoId;
    await scanWatch(f.session,f.io,observations,id);
    assert.equal(f.session.results[id].outcome,"skipped");
  }
  assert.equal(f.calls.length,1);
});

test("repeat scans and an unsuccessful explicit retry preserve the same blocked incident", async () => {
  const f = fixture(); const key = JSON.stringify(["Arabic","subtitle"]);
  f.io.process = async () => ({outcome:"blocked", message:"Existing draft"});
  f.files.push(new FakeFile("Arabic.srt",validSrt()));
  await f.scan(); await f.scan(); const id = f.session.issues[key].id;
  await f.scan(65000);
  const obs = new Map();
  await scanWatch(f.session,f.io,obs,key); await f.scan(65000);
  await scanWatch(f.session,f.io,obs,key);
  assert.equal(f.session.issues[key].id,id);
});

test("thumbnail waits for late metadata and reopening skips completed work", async () => {
  const f = fixture();
  const assets = languageFiles("Arabic");
  const payloads = [];
  f.io.process = async (target, component) => {
    payloads.push([component, target.source.title, target.source.description]);
    return {outcome:"complete"};
  };
  f.files.push(assets[3], assets[1]);
  await f.scan(); await f.scan(); await f.scan(65000);
  f.files.push(assets[0], assets[2]);
  await f.scan(); await f.scan(65000); await f.scan(65000);
  assert.deepEqual(payloads.map(p => p[0]), ["subtitle", "metadata", "audio"]);
  f.rows.push({language:"Arabic",metadata:"Published"});
  await f.scan(65000);
  assert.deepEqual(payloads.map(p => p[0]), ["subtitle", "metadata", "audio", "thumbnail"]);
  assert.deepEqual(payloads[1], ["metadata","Translated title","Translated description"]);
  await scanWatch(structuredClone(f.session), f.io, new Map());
  assert.equal(payloads.length,4);
});

test("invalid metadata is held without preventing a good SRT, and preview reconciles each Studio component", async () => {
  const f = fixture();
  f.files.push(...languageFiles("Arabic"));
  f.files[0] = new FakeFile("Arabic - metadata.json","null");
  await f.scan(); await f.scan();
  assert.equal(f.calls[0][1],"subtitle");
  const rows = [{language:"Arabic", subtitle:"1 Published", audio:"Processing", thumbnail:"Draft"}];
  const preview = await previewWatch(f.files,"",["Arabic"],rows,{});
  assert.deepEqual(preview.map(r => [r[1],r[3]]), [["metadata","Hold"],["subtitle","Skip"],["audio","Skip"],["thumbnail","Review"]]);
  assert.equal((await previewWatch(languageFiles("Arabic"),"",["Arabic"],[],{},["Arabic"]))[0][3],"Review");
});

test("existing baseline excludes metadata and thumbnail unless opted in, and published items are never replayed", async () => {
  const f = fixture();
  const [metadata,,,thumbnail] = languageFiles("Arabic");
  f.files.push(metadata, thumbnail); f.session.baseline = [metadata.name, thumbnail.name];
  await f.scan(); await f.scan(); assert.equal(f.calls.length,0);
  f.rows.push({language:"Arabic",metadata:"Published",thumbnail:"Published"});
  f.session.baseline = []; await f.scan(); await f.scan();
  assert.deepEqual(Object.values(f.session.results).map(r=>r.outcome),["skipped","skipped"]);
  assert.equal(f.calls.length,0);
});

test("published audio filter lets audio through first and releases pending translations once", async () => {
  const f = fixture();
  f.session.requirePublishedAudio = true;
  f.files.push(...languageFiles("Arabic"));
  const preview = await previewWatch(f.files, "", f.session.labels, [], {}, [], true);
  for (const [, component, , decision] of preview) {
    assert.equal(decision, component === "audio" ? "Add" : "Wait");
  }
  await f.scan();
  await f.scan();
  f.rows.push({ language: "Arabic" });
  for (const audio of ["–", "Draft", "Processing", "Processing 100%", "Unpublished", "Not published"]) {
    f.rows[0].audio = audio;
    assert.match(await f.scan(65000), /Waiting for published audio: Arabic/);
  }
  assert.deepEqual(f.calls.map(call => call[1]), ["audio"]);
  f.rows[0].audio = "Published";
  await f.scan(65000);
  f.rows[0].metadata = "Published";
  for (let i = 0; i < 5; i++) await f.scan(65000);
  assert.deepEqual(f.calls.map(call => call[1]).sort(), ["audio", "metadata", "subtitle", "thumbnail"]);
});

test("thumbnail alone waits independently for each destination across restart", async () => {
  const f = fixture();
  Object.assign(f.session, { mode: "all", labels: ["French", "French (France)"], requirePublishedAudio: true });
  f.files.push(languageFiles("French")[3]);
  f.rows.push({ language: "French (France)", audio: "Published", metadata: "Published" });
  await f.scan();
  await f.scan();
  await f.scan(65000);
  assert.deepEqual(f.calls.map(call => call[0]), ["French (France)"]);
  const restored = structuredClone(f.session);
  const observed = new Map();
  await scanWatch(restored, f.io, observed);
  f.rows.push({ language: "French", audio: "Published", metadata: "Published" });
  await scanWatch(restored, { ...f.io, now: () => f.io.now() + 65000 }, observed);
  assert.deepEqual(f.calls.map(call => call[0]), ["French (France)", "French"]);
});

test("audio status change during preparation leaves no interrupted upload", async () => {
  const f = fixture();
  f.session.requirePublishedAudio = true;
  f.files.push(languageFiles("Arabic")[3]);
  f.rows.push({ language: "Arabic", audio: "Published", metadata: "Published" });
  await f.scan();
  const process = f.io.process;
  f.io.process = async () => ({ outcome: "waiting-audio" });
  assert.match(await f.scan(), /Waiting for published audio/);
  assert.deepEqual(f.session.results, {});
  f.io.process = process;
  await f.scan();
  assert.equal(f.calls.length, 1);
});

test("watch ranks ready audio, picks up late Persian and leaves unlisted languages last", async () => {
  const f = fixture();
  Object.assign(f.session, { mode: "all", audioFirst: true, labels: ["Afrikaans", "Arabic", "Hindi", "Persian"] });
  f.files.push(...["Afrikaans", "Arabic", "Hindi"].map(name => languageFiles(name)[2]), languageFiles("Persian")[1]);
  await f.scan();
  await f.scan();
  assert.deepEqual(f.session.upNext, ["Arabic · audio", "Afrikaans · audio", "Persian · subtitle"]);
  f.files.push(languageFiles("Persian")[2]);
  await f.scan();
  await f.scan(65000);
  await f.scan(25000);
  assert.equal(f.calls.length, 2, "lower priority subtitle cannot jump the cooldown");
  for (let i = 0; i < 3; i++) await f.scan(65000);
  assert.deepEqual(f.calls.map(([name, component]) => [name, component]), [
    ["Hindi", "audio"], ["Persian", "audio"], ["Arabic", "audio"],
    ["Afrikaans", "audio"], ["Persian", "subtitle"]
  ]);
});

test("custom order, default order and original order agree with watch preview", async () => {
  for (const [order, expected] of [
    [undefined, ["Persian", "Hindi", "Arabic"]],
    [["Hindi", "Arabic", "Persian"], ["Hindi", "Arabic", "Persian"]],
    [[], ["Arabic", "Hindi", "Persian"]]
  ]) {
    const f = fixture();
    Object.assign(f.session, { mode: "all", labels: expected, order, audioFirst: false });
    f.files.push(...expected.map(name => languageFiles(name)[2]));
    const preview = await previewWatch(f.files, "", expected, [], {}, [], false, f.session);
    assert.deepEqual(preview.map(row => row[0]), expected);
    await f.scan();
    for (let i = 0; i < 3; i++) await f.scan(65000);
    assert.deepEqual(f.calls.map(call => call[0]), expected);
  }
});

test("published Spanish assets outrank French audio in completion mode", async () => {
  const f = fixture();
  const spanish = "Spanish (United States)";
  Object.assign(f.session, { mode: "all", labels: ["Spanish", spanish, "French", "French (France)"],
    completeFirst: true, audioFirst: true, requirePublishedAudio: true });
  f.files.push(...languageFiles(spanish).filter((_, i) => i !== 2), languageFiles("French")[2]);
  f.rows.push({ language: spanish, audio: "Published" });
  const report = await previewWatch(f.files, "", f.session.labels, f.rows, {}, [], true, f.session);
  assert.deepEqual(report.filter(r => r[3] === "Add").map(r => r[1]),
    ["metadata", "subtitle", "audio", "audio"]);
  await f.scan();
  await f.scan(65000);
  f.rows[0].metadata = "Published";
  for (let i = 0; i < 3; i++) await f.scan(65000);
  assert.deepEqual(f.calls.map(([name, component]) => [name, component]), [
    [spanish, "metadata"], [spanish, "subtitle"], [spanish, "thumbnail"], ["French", "audio"]
  ]);
});

test("processing higher-ranked audio lets other audio through until publication", async () => {
  const f = fixture();
  Object.assign(f.session, { mode: "all", labels: ["Persian", "Hindi", "Arabic"],
    completeFirst: true, audioFirst: true, requirePublishedAudio: true });
  f.files.push(languageFiles("Persian")[3], languageFiles("Hindi")[2], languageFiles("Arabic")[2]);
  f.rows.push({ language: "Persian", audio: "Processing 90%", metadata: "Published" });
  await f.scan(); await f.scan();
  f.rows[0].audio = "Published";
  await f.scan(65000);
  assert.deepEqual(f.calls.map(call => call[0]), ["Hindi", "Persian"]);
});

test("short cooldown applies only before translation assets, across and within languages", async () => {
  for (const [index, different, enabled, wait] of [
    [0, false, true, 6667], [1, false, true, 6667], [3, false, true, 6667],
    [3, true, true, 20000], [2, false, true, 20000], [2, true, true, 60000],
    [1, false, false, 20000], [0, true, false, 60000]
  ]) {
    const f = fixture();
    if (index === 3) f.rows.push({language:"Arabic", metadata:"Published"});
    f.session.shortCooldown = enabled;
    f.files.push(languageFiles("Arabic")[index]);
    await f.scan();
    f.session.last = { target: different ? "Hindi::Hindi" : "Arabic::Arabic", finishedAt: f.io.now() };
    let wake;
    f.io.wakeAfter = ms => { wake = ms; };
    await f.scan(wait - 1);
    assert.equal(f.calls.length, 0);
    assert.equal(wake, enabled && index !== 2 ? 1 : undefined);
    await f.scan(1);
    assert.equal(f.calls.length, 1);
  }
});

test("credited Studio confirmation time still yields one third of the normal cooldown", async () => {
  for (const [shortCooldown, wait] of [[false, 9000], [true, 3000]]) {
    const f = fixture();
    f.session.shortCooldown = shortCooldown;
    f.files.push(languageFiles("Arabic")[1]);
    await f.scan();
    await f.scan(2500);
    f.session.last = { target: "Arabic::Arabic", finishedAt: f.io.now(), at: f.io.now() - 2000 };
    await f.scan(wait - 1);
    assert.equal(f.calls.length, 0);
    await f.scan(1);
    assert.equal(f.calls.length, 1);
  }
});

test("thumbnail requires live title publication even with a saved metadata result", async () => {
  const f = fixture();
  f.files.push(languageFiles("Arabic")[3]);
  f.session.results[JSON.stringify(["Arabic", "metadata"])] = {outcome:"complete"};
  f.rows.push({language:"Arabic", audio:"Published"});
  await f.scan();
  for (const metadata of ["–", "Draft", "Unpublished", "Not published"]) {
    f.rows[0].metadata = metadata;
    assert.match(await f.scan(), /Waiting for published translated title/);
    const report = await previewWatch(f.files, "", f.session.labels, f.rows, f.session.results);
    assert.equal(report[0][3], "Wait");
  }
  assert.equal(f.calls.length, 0);
  f.rows[0].metadata = "Published";
  const process = f.io.process;
  f.io.process = async () => ({outcome:"waiting-title"});
  assert.match(await f.scan(), /Waiting for published translated title/);
  f.io.process = process;
  await f.scan();
  await f.scan();
  assert.equal(f.calls.length, 1);
});
