const { randomUUID } = require("node:crypto");
const { canonicalWorkspace, resolveResearchContext } = require("./workspace-context.cjs");
const packages = require("./project-results.cjs");

// The window owns the data store; persisted project/session records own paths.
// No renderer-provided execution root or file path is accepted here.
function registerProjectResultCommands({ ipcMain, store, files = packages }) {
  const required = (id) => {
    const record = store.getProjectResultRecord(id);
    if (!record) throw new Error("Project result not found in this data workspace.");
    return record;
  };
  ipcMain.handle("project-results:list", (_event, input = {}) => store.listProjectResultRecords(input));
  ipcMain.handle("project-results:get", (_event, { id } = {}) => files.readPackage(required(id)));
  ipcMain.handle("project-results:read-file", (_event, { id, name } = {}) => files.readPackageFile(required(id), name));
  ipcMain.handle("project-results:save", (_event, input = {}) => {
    const existing = input.id ? required(input.id) : null;
    if (existing && (input.projectId !== existing.projectId || input.kind !== existing.kind
      || (input.workspaceId && input.workspaceId !== existing.workspaceId))) throw new Error("A saved result cannot move to another project or workspace.");
    const project = store.getResearchProject(input.projectId);
    if (!project || project.archived_at || !store.canAccessProject(project.id, "editor")) throw new Error("You do not have permission to save a project result.");
    const context = existing || (() => {
      const owner = resolveResearchContext(store, { projectId: input.projectId, workspaceId: input.workspaceId });
      return { projectId: owner.projectId, workspaceId: owner.workspaceId, executionRoot: owner.workspace };
    })();
    const threadId = input.threadId === undefined ? existing?.threadId || null : input.threadId;
    if (threadId) {
      const thread = store.getResearchThread(threadId);
      if (thread.project_id !== context.projectId || thread.workspace_id !== context.workspaceId
        || canonicalWorkspace(thread.workspace_path) !== context.executionRoot) throw new Error("The linked session does not belong to this project result.");
    }
    const receipt = files.savePackage({
      id: existing?.id || randomUUID(), projectId: context.projectId, workspaceId: context.workspaceId,
      executionRoot: context.executionRoot, threadId, kind: input.kind, title: input.title,
      manifest: input.manifest, files: input.files,
    });
    // The manifest is the durable file receipt. Report DB failure honestly;
    // filesystem writes and SQLite cannot be one transaction.
    store.registerProjectResult(receipt);
    return receipt;
  });
}

module.exports = { registerProjectResultCommands };
