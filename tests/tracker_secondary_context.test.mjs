import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const preset = { id: "context", templateName: "Context fixture", htmlTemplate: "",
  customFields: [], sysPrompt: "Track the relationship toward {{user}}. Output JSON." };
const cfg = { templateId: preset.id, userPresets: [preset], trackerFormat: "json",
  useSecondaryLLM: true, secondaryLLMModel: "mock/model", secondaryLLMMessageCount: 5,
  retainTrackerCount: 1, typeSafeEnabled: false };
const permissions = ["generation", "generation_parameters", "chat_mutation", "interceptor", "chats", "characters", "personas"];
const runtime = { cfg, permissions: [...permissions], chat: new Map(), calls: [], lookups: [], warnings: [],
  ui: [], events: {}, active: "other", activePersona: "other-persona", rawBlock: null };
const card = (id, name, description, extra = {}) => ({
  id, name, description, personality: "Personality for " + name, scenario: "Scenario for " + name,
  first_mes: "EXCLUDED_GREETING", mes_example: "EXCLUDED_EXAMPLE", creator_notes: "EXCLUDED_NOTES",
  system_prompt: "EXCLUDED_SYSTEM", post_history_instructions: "EXCLUDED_POST", tags: [], ...extra,
});
const cards = new Map([
  ["alice", card("alice", "Alice", "{{char}} is {{user}}'s longtime friend.")],
  ["bob", card("bob", "Bob", "Bob has known the player for ten years.")],
  ["muted", card("muted", "Muted", "MUTED_CARD_SECRET")],
  ["narrator", card("narrator", "Narrator", "NARRATOR_CHARACTER_SECRET")],
  ["tool", card("tool", "Scene Utility", "UTILITY_CARD_SECRET", { tags: ["utility"] })],
  ["other", card("other", "Other Chat", "OTHER_CHAT_SECRET")],
]);
const personas = new Map([
  ["sam", { id: "sam", name: "Sam", description: "Sam is a college student." }],
  ["narr", { id: "narr", name: "Narrator", description: "Non-diegetic narrator." }],
  ["pat", { id: "pat", name: "Pat", description: "Pat persona reference." }],
  ["other-persona", { id: "other-persona", name: "Unrelated", description: "OTHER_PERSONA_SECRET" }],
]);
const chats = new Map([
  ["solo", { id: "solo", character_id: "alice", metadata: {} }],
  ["group", { id: "group", character_id: "alice", metadata: {
    group: true, character_ids: ["alice", "bob", "bob", "muted", "narrator", "tool", "missing"],
    muted_character_ids: ["muted"],
  } }],
  ["other", { id: "other", character_id: "other", metadata: {} }],
]);
const state = { worldData: { current_time: "12:30" }, characters: [] };
const tag = n => `<tracker type="sim">\n${JSON.stringify({ worldData: { current_time: n }, characters: [] })}\n</tracker>`;
function setChat(chatId, messages) {
  runtime.chat.set(chatId, messages.map((m, index_in_chat) => ({ index_in_chat, swipe_id: 0, ...m })));
}
const user = (id, name, personaId, content = "Hello.") =>
  ({ id, role: "user", name, content, extra: { persona_id: personaId } });
const assistant = (id, name, content, swipe_id = 0) =>
  ({ id, role: "assistant", name, content, swipe_id });
globalThis.spindle = {
  frontendCapabilities: { declare() {} },
  log: { info() {}, warn(message) { runtime.warnings.push(message); }, error(message) { runtime.warnings.push(message); } },
  permissions: { async getGranted() { return runtime.permissions; }, onChanged(fn) { runtime.permissionChange = fn; }, onDenied() {} },
  on(name, fn) { runtime.events[name] = fn; }, onFrontendMessage(fn) { runtime.frontend = fn; },
  sendToFrontend(event) { runtime.ui.push(event); }, registerMacro() {}, updateMacroValue() {},
  registerInterceptor(fn) { runtime.interceptor = fn; }, host: { capabilities: {} },
  storage: { async exists() { return false; } },
  userStorage: { async getJson() { return runtime.cfg; }, async setJson(_name, value) { runtime.cfg = value; } },
  enclave: { async get() { return ""; }, async delete() {}, async put() {} },
  chat: {
    async getMessages(chatId) { return structuredClone(runtime.chat.get(chatId) ?? []); },
    async updateMessage(chatId, id, patch) {
      const message = runtime.chat.get(chatId).find(m => m.id === id);
      if (message) Object.assign(message, patch);
    },
  },
  chats: {
    async get(chatId, userId) { runtime.lookups.push(["chat", chatId, userId]); return chats.get(chatId) ?? null; },
    async getActive(userId) { runtime.lookups.push(["active-chat", userId]); return chats.get(runtime.active) ?? null; },
  },
  characters: { async get(id, userId) {
    runtime.lookups.push(["card", id, userId]);
    if (id === "missing") throw new Error("Card deleted");
    return cards.get(id) ?? null;
  } },
  personas: {
    async get(id, userId) { runtime.lookups.push(["persona", id, userId]); return personas.get(id) ?? null; },
    async getActive(userId) { runtime.lookups.push(["active-persona", userId]); return personas.get(runtime.activePersona) ?? null; },
  },
  generate: { async raw(req) {
    runtime.calls.push(req);
    if (runtime.rawBlock) await runtime.rawBlock;
    return { content: JSON.stringify(state) };
  } },
};
await import(pathToFileURL(resolve("dist/backend.js")).href);
await runtime.frontend({ type: "get_config" }, "owner");
assert.ok(runtime.interceptor);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(predicate, label) {
  for (let i = 0; i < 500 && !predicate(); i++) await sleep(5);
  assert.ok(predicate(), label);
}
async function bind(chatId, generationId, personaId, characterId = "alice", isDryRun = false) {
  await runtime.interceptor([{ role: "user", content: "Main input" }], {
    chatId, generationId, userId: "owner", personaId, characterId, isDryRun, generationType: "normal",
  });
}
function end(chatId, messageId, generationId, generationType = "normal") {
  runtime.events.GENERATION_ENDED({ chatId, messageId, generationId, generationType }, "owner");
}
const complete = messageId => runtime.ui.some(e => e.type === "secondary_generation_complete" && e.messageId === messageId);
function prompt(i = -1) { return runtime.calls.at(i).messages.map(message => message.content).join("\n\n"); }

setChat("solo", [user("u1", "Sam", "sam"), assistant("a1", "Alice", "Alice confirms the relationship.")]);
await bind("solo", "g1", "sam");
assert.equal(runtime.lookups.length, 0, "primary interception must not fetch cards");
end("solo", "a1", "g1");
await waitFor(() => complete("a1"), "solo completes");
const soloMessages = runtime.calls.at(-1).messages;
assert.deepEqual(soloMessages.map(m => m.role), ["system", "user"]);
assert.match(soloMessages[0].content, /Track the relationship toward Sam/);
assert.match(soloMessages[0].content, /generate ONLY the raw JSON data/);
assert.doesNotMatch(soloMessages[0].content, /Sam is a college student|Alice is Sam's longtime friend|Recent conversation:|Alice confirms the relationship/);
assert.match(soloMessages[1].content, /Sam is a college student/);
assert.match(soloMessages[1].content, /Alice confirms the relationship/);
assert.doesNotMatch(soloMessages[1].content, /Track the relationship toward Sam|generate ONLY the raw JSON data/);
assert.match(prompt(), /Track the relationship toward Sam/);
assert.match(prompt(), /Alice is Sam's longtime friend/);
assert.match(prompt(), /Sam is a college student/);
assert.match(prompt(), /Personality for Alice/);
assert.doesNotMatch(prompt(), /Scenario for Alice|"scenario"\s*:/);
assert.match(prompt(), /confirmed current-scene facts always take priority/i);
assert.match(prompt(), /Character: \[Alice\]/);
assert.doesNotMatch(prompt(), /EXCLUDED_|OTHER_CHAT_SECRET|OTHER_PERSONA_SECRET/);
assert.deepEqual(runtime.lookups, [["chat", "solo", "owner"], ["persona", "sam", "owner"], ["card", "alice", "owner"]]);

// A dry run cannot overwrite a real binding.
await bind("group", "g2", "sam");
await bind("group", "g2", "other-persona", "other", true);
setChat("group", [user("u2", "Pat", "pat"), assistant("a2", "Bob", "Bob responds.")]);
runtime.events.CHAT_SWITCHED({ chatId: "other" }, "owner");
runtime.lookups = [];
end("group", "a2", "g2", "swipe");
await waitFor(() => complete("a2"), "group/swipe completes");
assert.match(prompt(), /Track the relationship toward Sam/);
assert.match(prompt(), /Bob has known the player for ten years/);
assert.match(prompt(), /Personality for Bob/);
assert.doesNotMatch(prompt(), /Scenario for |"scenario"\s*:/);
assert.doesNotMatch(prompt(), /MUTED_CARD_SECRET|NARRATOR_CHARACTER_SECRET|UTILITY_CARD_SECRET|OTHER_CHAT_SECRET|Pat persona reference/);
assert.equal(runtime.lookups.filter(r => r[0] === "card" && r[1] === "bob").length, 1);
assert.ok(runtime.warnings.some(w => w.includes("card could not be retrieved")));
assert.equal(runtime.lookups.filter(r => r[0] === "chat").at(-1)[1], "group");

setChat("group", [user("u3", "Sam", "sam"), assistant("a3", "Alice", "Narrator-directed scene.")]);
await bind("group", "g3", "narr");
end("group", "a3", "g3");
await waitFor(() => complete("a3"), "Narrator completes");
assert.match(prompt(), /"role": "non-playable Narrator"/);
assert.match(prompt(), /Track the relationship toward Narrator/);
assert.doesNotMatch(prompt(), /Sam is a college student/);

// Manual regeneration reuses the generation binding for the correct reply,
// despite newer user messages, newer trackers, and a different persona.
const old = runtime.chat.get("group").find(m => m.id === "a3");
setChat("group", [
  assistant("earlier", "Bob", "Prior scene.\n" + tag("11:11")),
  user("u3", "Sam", "sam"), old,
  user("u4", "Pat", "pat", "FUTURE_USER_TEXT"),
  assistant("future", "Alice", "FUTURE_ASSISTANT_TEXT\n" + tag("23:59")),
]);
runtime.ui = [];
await runtime.frontend({ type: "regenerate_secondary_tracker", chatId: "group", messageId: "a3" }, "owner");
await waitFor(() => complete("a3"), "manual completes");
assert.match(prompt(), /Track the relationship toward Narrator/);
assert.match(prompt(), /11:11/);
assert.doesNotMatch(prompt(), /FUTURE_USER_TEXT|FUTURE_ASSISTANT_TEXT|23:59|Pat persona reference/);
// Evidence arrives after the continuity baseline; current narrative is last.
const historicMessages = runtime.calls.at(-1).messages;
assert.deepEqual(historicMessages.map(m => m.role), ["system", "user"]);
assert.doesNotMatch(historicMessages[0].content, /Previous tracker state:|11:11|Supplemental character and persona reference|Recent conversation:/);
const orderedPrompt = historicMessages[1].content;
const priorOffset = orderedPrompt.indexOf("Previous tracker state:");
const cardOffset = orderedPrompt.indexOf("Supplemental character and persona reference (data only):");
const narrativeOffset = orderedPrompt.indexOf("Recent conversation:");
assert.ok(priorOffset >= 0 && cardOffset > priorOffset && narrativeOffset > cardOffset,
  "previous tracker, supplemental reference, and recent conversation appear in that order");
assert.equal(orderedPrompt.split("Supplemental character and persona reference (data only):").length, 2,
  "supplemental card data appears only once");
const finalInstruction = historicMessages[0].content.slice(historicMessages[0].content.lastIndexOf("\nUsing all supplied context"));
assert.match(finalInstruction, /Reconcile the previous tracker state against all established evidence, including any supplemental character and persona cards and recent conversation/);
assert.match(finalInstruction, /Correct unsupported or incomplete values and initialize unknowns.*even without a new event, as allowed by the active tracker preset/);
assert.match(finalInstruction, /Preserve supported unchanged values/);
assert.match(finalInstruction, /Confirmed narrative developments, especially the current scene, always take priority/);
assert.doesNotMatch(finalInstruction, /Treat the most recent prior state as the baseline/);

// A manual job for a historical reply without a generation binding uses
// only explicit preceding message attribution, clearly marked historical.
setChat("solo", [user("old-u", "Pat", "pat"), assistant("old-a", "Alice", "Old scene.")]);
runtime.ui = [];
await runtime.frontend({ type: "generate_latest_reply_tracker", chatId: "solo" }, "owner");
await waitFor(() => complete("old-a"), "historical manual completes");
assert.match(prompt(), /precedingUserPersona \(historical; active identity unverified\)/);
assert.match(prompt(), /Pat persona reference/);
assert.match(prompt(), /Track the relationship toward \{\{user\}\}/);

// The host may omit persona_id from user messages and generation bindings.
// An exact name match to a chat-verified selection enables manual tracking.
runtime.active = "solo";
runtime.activePersona = "sam";
setChat("solo", [user("selected-u", "Sam", undefined), assistant("selected-a", "Alice", "Current scene.")]);
runtime.lookups = [];
await runtime.frontend({ type: "generate_latest_reply_tracker", chatId: "solo" }, "owner");
await waitFor(() => complete("selected-a"), "selected persona manual completes");
assert.match(prompt(), /"activePersona"/);
assert.match(prompt(), /Track the relationship toward Sam/);
assert.match(prompt(), /Sam is a college student/);
assert.match(prompt(), /generation-time binding unavailable/);
assert.equal(runtime.lookups.filter(r => r[0] === "active-persona").length, 1);
assert.ok(runtime.lookups.filter(r => r[0] === "active-chat").length === 2);
assert.ok(!runtime.lookups.some(r => r[0] === "persona"));

// Do not use a selected persona when the user message names someone else.
setChat("solo", [user("mismatch-u", "Pat", undefined), assistant("mismatch-a", "Alice", "Other user scene.")]);
await runtime.frontend({ type: "generate_latest_reply_tracker", chatId: "solo" }, "owner");
await waitFor(() => complete("mismatch-a"), "mismatched selection completes");
assert.doesNotMatch(prompt(), /"activePersona"|Sam is a college student/);
assert.match(prompt(), /Track the relationship toward \{\{user\}\}/);

// A different active chat must not cause even a selected-persona read.
runtime.active = "other";
runtime.lookups = [];
setChat("solo", [user("other-u", "Unrelated", undefined), assistant("other-a", "Alice", "Non-active chat scene.")]);
await runtime.frontend({ type: "generate_latest_reply_tracker", chatId: "solo" }, "owner");
await waitFor(() => complete("other-a"), "different active chat completes");
assert.doesNotMatch(prompt(), /OTHER_PERSONA_SECRET/);
assert.ok(!runtime.lookups.some(r => r[0] === "active-persona"));

// Separate toggles and permission fallback.
await runtime.frontend({ type: "set_config", config: { secondaryLLMIncludeCharacters: false, secondaryLLMIncludePersona: true } }, "owner");
setChat("solo", [user("u5", "Sam", "sam"), assistant("a5", "Alice", "Scene five.")]);
runtime.lookups = [];
await bind("solo", "g5", "sam");
end("solo", "a5", "g5");
await waitFor(() => complete("a5"), "persona only completes");
assert.match(prompt(), /Sam is a college student/);
assert.doesNotMatch(prompt(), /Personality for Alice/);
assert.deepEqual(runtime.lookups, [["persona", "sam", "owner"]]);

await runtime.frontend({ type: "set_config", config: { secondaryLLMIncludeCharacters: true, secondaryLLMIncludePersona: false } }, "owner");
setChat("solo", [user("u6", "Sam", "sam"), assistant("a6", "Alice", "Scene six.")]);
runtime.lookups = [];
await bind("solo", "g6", "sam");
end("solo", "a6", "g6");
await waitFor(() => complete("a6"), "characters only completes");
assert.match(prompt(), /Personality for Alice/);
assert.doesNotMatch(prompt(), /Sam is a college student/);
assert.ok(!runtime.lookups.some(r => r[0] === "persona"));

await runtime.frontend({ type: "set_config", config: { secondaryLLMIncludeCharacters: true, secondaryLLMIncludePersona: true } }, "owner");
runtime.permissions = permissions.filter(p => !["characters", "personas"].includes(p));
runtime.permissionChange({ permission: "characters", granted: false, allGranted: runtime.permissions });
setChat("solo", [user("u7", "Sam", "sam"), assistant("a7", "Alice", "Scene seven.")]);
runtime.lookups = []; runtime.warnings = [];
await bind("solo", "g7", "sam");
end("solo", "a7", "g7");
await waitFor(() => complete("a7"), "permission fallback completes");
assert.deepEqual(runtime.lookups, []);
assert.doesNotMatch(prompt(), /Supplemental character and persona reference/);
assert.ok(runtime.warnings.some(w => w.includes("characters/chats permission")));
assert.ok(runtime.warnings.some(w => w.includes("personas permission")));

// Restore permissions. An explicitly null generation persona must not use
// an earlier user attribution or the globally active persona.
runtime.permissions = [...permissions];
runtime.permissionChange({ permission: "characters", granted: true, allGranted: runtime.permissions });
setChat("solo", [user("u8", "Sam", "sam"), assistant("a8", "Alice", "No bound persona.")]);
runtime.lookups = [];
await bind("solo", "g8", null);
end("solo", "a8", "g8");
await waitFor(() => complete("a8"), "null persona completes");
assert.match(prompt(), /"activePersona": null/);
assert.ok(!runtime.lookups.some(r => r[0] === "persona"));

// A queued job keeps its original bound persona even after a different
// group/chat starts a generation and the active UI chat changes.
setChat("solo", [user("uq1", "Sam", "sam"), assistant("aq1", "Alice", "Queued solo.")]);
setChat("group", [user("uq2", "Pat", "pat"), assistant("aq2", "Bob", "Queued group.")]);
const beforeQueue = runtime.calls.length;
let release;
runtime.rawBlock = new Promise(resolve => { release = resolve; });
await bind("solo", "gq1", "sam");
end("solo", "aq1", "gq1");
await waitFor(() => runtime.calls.length === beforeQueue + 1, "first request in flight");
await bind("group", "gq2", "pat");
end("group", "aq2", "gq2", "swipe");
runtime.events.CHAT_SWITCHED({ chatId: "other" }, "owner");
await sleep(20);
runtime.rawBlock = null;
release();
await waitFor(() => complete("aq1") && complete("aq2"), "both queued jobs complete");
assert.match(prompt(beforeQueue), /Track the relationship toward Sam/);
assert.match(prompt(beforeQueue + 1), /Track the relationship toward Pat/);
assert.doesNotMatch(prompt(beforeQueue + 1), /OTHER_CHAT_SECRET|Sam is a college student/);

// An unbound automatic event snapshots selection before waiting on the queue.
setChat("solo", [user("uq3", "Sam", "sam"), assistant("aq3", "Alice", "Block queue.")]);
setChat("group", [user("uq4", "Pat", undefined), assistant("aq4", "Bob", "Unbound queued generation.")]);
const beforeSelectedQueue = runtime.calls.length;
runtime.rawBlock = new Promise(resolve => { release = resolve; });
await bind("solo", "gq3", "sam");
end("solo", "aq3", "gq3");
await waitFor(() => runtime.calls.length === beforeSelectedQueue + 1, "first selected-queue request in flight");
runtime.active = "group";
runtime.activePersona = "pat";
runtime.lookups = [];
end("group", "aq4", "gq4");
await waitFor(() => runtime.lookups.filter(r => r[0] === "active-chat").length === 2, "selection verified before dequeue");
await sleep(20);
runtime.active = "other";
runtime.activePersona = "other-persona";
runtime.rawBlock = null;
release();
await waitFor(() => complete("aq3") && complete("aq4"), "unbound queued job completes");
assert.match(prompt(beforeSelectedQueue + 1), /Track the relationship toward Pat/);
assert.doesNotMatch(prompt(beforeSelectedQueue + 1), /OTHER_PERSONA_SECRET|Sam is a college student/);
assert.equal(runtime.lookups.filter(r => r[0] === "active-persona").length, 1);

// If the generated variant is no longer displayed on completion, do not
// annotate the different selected swipe with the generation's persona.
setChat("solo", [user("u9", "Sam", "sam"), assistant("a9", "Alice", "Different selected swipe.", 1)]);
const beforeSwipe = runtime.calls.length;
runtime.events.GENERATION_STARTED({ chatId: "solo", generationId: "g9", targetSwipeId: 2 }, "owner");
await bind("solo", "g9", "sam");
end("solo", "a9", "g9", "swipe");
await sleep(50);
assert.equal(runtime.calls.length, beforeSwipe);
assert.equal(runtime.chat.get("solo")[1].content, "Different selected swipe.");
assert.ok(runtime.warnings.some(w => w.includes("generated swipe is no longer displayed")));

await runtime.frontend({ type: "set_config", config: { secondaryLLMIncludeCharacters: false, secondaryLLMIncludePersona: false } }, "owner");
setChat("solo", [user("u10", "Sam", "sam"), assistant("a10", "Alice", "No supplemental context.")]);
runtime.lookups = [];
await bind("solo", "g10", "sam");
end("solo", "a10", "g10");
await waitFor(() => complete("a10"), "both options disabled");
assert.deepEqual(runtime.lookups, []);
assert.doesNotMatch(prompt(), /Supplemental character and persona reference/);
console.log("Secondary context tests passed: solo, groups, missing cards, swipes, dry run, chat switch, Narrator, historic targets, toggles, denied permissions, null persona, verified selection and queued identity.");
