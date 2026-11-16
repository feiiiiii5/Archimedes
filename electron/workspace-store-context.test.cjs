const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { test } = require("node:test");
const store = require("./store.cjs");
const { createWorkspaceIpc, resolveResearchContext } = require("./workspace-context.cjs");

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-store-owner-")));
  const a = path.join(root, "a"), b = path.join(root, "b"); fs.mkdirSync(a); fs.mkdirSync(b);
  t.after(() => { store.closeAllWorkspaces(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, a, b };
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

test("an in-flight window request retains its database through another selection and its window close", async t => {
  const f = fixture(t), handlers = new Map(), gate = deferred();
  const a = store.createWorkspaceStore(f.a), b = store.createWorkspaceStore(f.b);
  const ipc = createWorkspaceIpc({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store, workspaceForEvent: event => event.dataRoot });
  ipc.handle("delayed-save", async () => { await gate.promise; return store.saveTask({ prompt: "Origin A", response: "Delayed A", status: "completed" }); });
  const pending = handlers.get("delayed-save")({ dataRoot: f.a });
  b.saveTask({ prompt: "Origin B", response: "B only", status: "completed" });
  a.close(); gate.resolve(); await pending;
  assert.deepEqual(store.createWorkspaceStore(f.a).getSnapshot().tasks.map(task => task.prompt), ["Origin A"]);
  assert.deepEqual(b.getSnapshot().tasks.map(task => task.prompt), ["Origin B"]);
});

test("canonical aliases share one data store and same-ID runtime identities remain distinct across roots", t => {
  const f = fixture(t), alias = path.join(f.root, "alias"); fs.symlinkSync(f.a, alias, process.platform === "win32" ? "junction" : "dir");
  const a = store.createWorkspaceStore(f.a), otherName = store.createWorkspaceStore(alias), b = store.createWorkspaceStore(f.b);
  assert.equal(a, otherName); assert.equal(a.workspace, fs.realpathSync(f.a));
  assert.notEqual(a.runtimeThreadId("same-thread"), b.runtimeThreadId("same-thread"));
  assert.throws(() => a.openWorkspace(f.b), /different data workspace/);
});

test("context resolution keeps a session historical execution folder and rejects mismatched project/workspace/path", t => {
  const f = fixture(t), a = store.createWorkspaceStore(f.a);
  const project = a.createResearchProject({ name: "A", workspacePath: f.a }), workspace = a.defaultProjectWorkspace(project.id);
  const thread = a.createResearchThread({ projectId: project.id, workspaceId: workspace.id, workspacePath: f.a, mode: "free-chat", prompt: "Original session" });
  const other = a.createResearchProject({ name: "B", workspacePath: f.b });
  a.setResearchProjectWorkspace(project.id, f.b);
  const context = resolveResearchContext(a, { projectId: project.id, threadId: thread.id, workspaceId: workspace.id });
  assert.equal(context.dataRoot, f.a); assert.equal(context.workspace, f.a); assert.equal(context.thread.id, thread.id);
  assert.throws(() => resolveResearchContext(a, { threadId: thread.id, projectId: other.id }), /does not belong/);
  assert.throws(() => resolveResearchContext(a, { threadId: thread.id, workspace: f.b }), /does not match/);
  assert.throws(() => resolveResearchContext(a, { projectId: other.id, workspaceId: workspace.id }), /does not belong/);
});

test("a synchronously failing IPC invocation releases its store lease", t => {
  const f = fixture(t), handlers = new Map(), a = store.createWorkspaceStore(f.a);
  const ipc = createWorkspaceIpc({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store, workspaceForEvent: () => f.a });
  ipc.handle("fail", () => { throw new Error("Expected failure"); });
  assert.throws(() => handlers.get("fail")({}), /Expected failure/);
  a.close();
  assert.throws(() => a.getSnapshot(), /Open a workspace/);
  assert.equal(store.createWorkspaceStore(f.a).workspace, f.a);
});
