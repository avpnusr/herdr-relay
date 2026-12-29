// [lc90-t2] models.list and the solo session.new model field (protocol parser only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClientMsg, type ClientMsg, type ServerMsg } from "./protocol.ts";

const ok = (raw: string, expected: ClientMsg) => assert.deepEqual(parseClientMsg(raw), expected, raw);
const bad = (raw: string) => assert.equal(parseClientMsg(raw), undefined, raw);

test("[lc90-t2] models.list: no refresh and refresh:true only; strict keys", () => {
  ok('{"t":"models.list"}', { t: "models.list" });
  ok('{"t":"models.list","refresh":true}', { t: "models.list", refresh: true });
  bad('{"t":"models.list","refresh":false}');
  bad('{"t":"models.list","refresh":"true"}');
  bad('{"t":"models.list","refresh":1}');
  bad('{"t":"models.list","refresh":null}');
  bad('{"t":"models.list","x":1}');
  const msg: ServerMsg = { t: "models.list", state: "ok", at: 5, providers: [], models: [] };
  assert.equal(msg.t, "models.list");
});

test("[lc90-t2] session.new solo model: valid ids pass unchanged, including a colon; bad shapes refuse", () => {
  ok('{"t":"session.new","name":"s","cwd":"/x","model":"ollama-cloud/deepseek-v4.1-flash:1214"}',
    { t: "session.new", name: "s", cwd: "/x", model: "ollama-cloud/deepseek-v4.1-flash:1214" });
  ok('{"t":"session.new","name":"s","cwd":"/x","model":"LocalAI/llama-3"}',
    { t: "session.new", name: "s", cwd: "/x", model: "LocalAI/llama-3" });
  for (const model of ["", "-x", "a b", "a=b", "a\u0000b", "x".repeat(102), "openai$bad", 5, null, true, {}]) {
    bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/x", model }));
  }
});

test("[lc90-t2] session.new: model with team or container refuses the whole message (never silently dropped)", () => {
  bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/x", model: "ollama-cloud/glm-5.3", team: { roles: ["backend"] } }));
  bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/x", model: "ollama-cloud/glm-5.3", container: true }));
  // positive controls: each alone still parses, team models are untouched
  ok('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":["backend"]}}', { t: "session.new", name: "s", cwd: "/x", team: { roles: ["backend"] } });
  ok('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":["backend"],"models":{"backend":"ollama-cloud/glm-5.3"}}}',
    { t: "session.new", name: "s", cwd: "/x", team: { roles: ["backend"], models: { backend: "ollama-cloud/glm-5.3" } } });
  ok('{"t":"session.new","name":"s","cwd":"/x","container":true}', { t: "session.new", name: "s", cwd: "/x", container: true });
});

test("[lc130-c] session.new team.extraModels: per-extra models, keys must be in extras, wins over extraModel", () => {
  ok('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":["backend"],"extras":["my-template"],"extraModels":{"my-template":"anthropic/m"}}}',
    { t: "session.new", name: "s", cwd: "/x", team: { roles: ["backend"], extras: ["my-template"], extraModels: { "my-template": "anthropic/m" } } });
  ok('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":[],"extras":["my-template"],"extraModels":{"my-template":"anthropic/m"},"extraModel":"local/l"}}',
    { t: "session.new", name: "s", cwd: "/x", team: { roles: [], extras: ["my-template"], extraModels: { "my-template": "anthropic/m" }, extraModel: "local/l" } });
  for (const team of [
    { roles: ["backend"], extraModels: { "my-template": "anthropic/m" } },
    { roles: ["backend"], extras: [], extraModels: { "my-template": "anthropic/m" } },
    { roles: ["backend"], extras: ["other"], extraModels: { "my-template": "anthropic/m" } },
    { roles: ["backend"], extras: ["my-template"], extraModels: {} },
    { roles: ["backend"], extras: ["my-template"], extraModels: { "my-template": "bad model" } },
    { roles: ["backend"], extras: ["my-template"], extraModels: { lead: "anthropic/m" } },
    { roles: ["backend"], extras: ["my-template"], extraModels: [] },
    { roles: ["backend"], extras: ["my-template"], extraModels: { "my-template": "anthropic/m" }, junk: 1 },
  ]) {
    bad(JSON.stringify({ t: "session.new", name: "s", cwd: "/x", team }));
  }
});

test("[lc130-c correction] session.new: specialists-only team accepts models {lead} with roles []", () => {
  ok('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":[],"extras":["my-template"],"models":{"lead":"anthropic/m"}}}',
    { t: "session.new", name: "s", cwd: "/x", team: { roles: [], extras: ["my-template"], models: { lead: "anthropic/m" } } });
  ok('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":["backend"],"models":{"lead":"anthropic/m","backend":"local/l"}}}',
    { t: "session.new", name: "s", cwd: "/x", team: { roles: ["backend"], models: { lead: "anthropic/m", backend: "local/l" } } });
  bad('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":[],"extras":["my-template"],"models":{"reviewer":"anthropic/m"}}}');
  bad('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":[],"extras":["my-template"],"models":{"lead":"anthropic/m","reviewer":"anthropic/m"}}}');
  bad('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":[],"extras":["my-template"],"models":{}}}');
  bad('{"t":"session.new","name":"s","cwd":"/x","team":{"roles":[],"models":{"lead":"anthropic/m"}}}');
});
