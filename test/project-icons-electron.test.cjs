const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { cp, mkdir, readFile, realpath, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, dialog, nativeImage, safeStorage } = require("electron");
const { AgentRegistry } = require("../dist/agents/registry.js");
const { starterManifest } = require("../dist/project/project.js");
const { customIconPath, pngDimensions } = require("../dist/instances/icon-files.js");

async function testIcons() {
  const workspace = await realpath(process.env.MORKA_PREVIEW_TEST_DIR);
  const repository = join(workspace, "Icon Project");
  const source = join(repository, "app");
  const iconPath = join(repository, customIconPath);
  await mkdir(join(repository, ".morka"), { recursive: true });
  await cp(join(__dirname, "../dist/app-runtime/starter"), source, { recursive: true });
  await writeFile(join(source, "morka.project.json"), JSON.stringify(starterManifest));
  await writeFile(join(repository, ".morka", "release.json"), JSON.stringify({
    version: 1, id: randomUUID(), name: "Icon Project", iconColor: 0,
  }));
  const input = join(workspace, "wide.png");
  await writeFile(input, nativeImage.createFromBitmap(Buffer.from([0, 0, 255, 255, 0, 0, 255, 255]), { width: 2, height: 1 }).toPNG());
  const output = nativeImage.createFromBitmap(Buffer.from([255, 0, 0, 255]), { width: 1, height: 1 }).toPNG();
  app.setPath("appData", workspace);
  process.env.MORKA_NPM_REPOSITORY = repository;
  safeStorage.isEncryptionAvailable = () => false;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
  let confirmations = 0;
  dialog.showMessageBox = async () => ({ response: ++confirmations === 1 ? 1 : 0 });
  dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(1); };
  const provider = { id: "codex", name: "Test Codex" };
  const connection = {
    async options() { return { models: [] }; },
    async prompt(turn) {
      assert.match(turn.text, /Create an icon/);
      try { await turn.generateProjectIcon("blue square"); }
      catch (error) {
        assert.match(error.message, /cancelled/);
        turn.onMessage({ id: "cancelled", role: "assistant", text: "Generation cancelled." });
      }
      return "completed";
    },
  };
  AgentRegistry.open = async () => ({ providers: () => [provider], get: () => ({ info: provider, connection }), setup: async () => [], close() {} });
  const fetch = global.fetch;
  const generationRequests = [];
  global.fetch = (url, options) => {
    if (!String(url).startsWith("https://api.openai.com/")) return fetch(url, options);
    assert.equal(options.headers.Authorization, "Bearer synthetic-image-key");
    const body = typeof options.body === "string" ? JSON.parse(options.body) : Object.fromEntries(options.body);
    assert.equal(body.size, "1024x1024");
    assert.equal(body.output_format, "png");
    generationRequests.push([String(url), body.prompt]);
    return Promise.resolve(Response.json({ data: [{ b64_json: output.toString("base64") }] }));
  };
  const created = once(app, "browser-window-created", { signal: AbortSignal.timeout(10000) });
  require("../dist/electron/main.js");
  const [, window] = await created;
  const contents = window.webContents;
  await once(contents, "did-finish-load", { signal: AbortSignal.timeout(10000) });
  const evaluate = script => contents.executeJavaScript(script);
  async function waitFor(check, description) {
    const deadline = Date.now() + 15000;
    while (!(await check())) {
      assert.ok(Date.now() < deadline, description);
      await delay(50);
    }
  }
  const frame = () => contents.mainFrame.frames.find(item => item.name === "morka-preview");
  await waitFor(() => frame()?.url.startsWith("http://"), "The app runtime did not start");
  await frame().executeJavaScript("window.iconTestSentinel = true");
  await waitFor(() => evaluate("!document.querySelector('#app-icon').hidden"), "The app icon control did not appear");
  await evaluate("document.querySelector('#app-icon').click(); document.querySelector('#icon-import').click()");
  await waitFor(() => evaluate("!document.querySelector('#icon-apply').hidden && !document.querySelector('#icon-apply').disabled"), "No import preview appeared");
  await assert.rejects(readFile(iconPath), { code: "ENOENT" });
  await evaluate("document.querySelector('#icon-apply').click()");
  await waitFor(() => evaluate("document.querySelector('#icon-status').textContent === 'App icon applied.'"), "The imported app icon was not applied");
  const imported = await readFile(iconPath);
  assert.deepEqual(pngDimensions(imported), { width: 1024, height: 1024 });
  assert.equal(nativeImage.createFromBuffer(imported).toBitmap()[3], 0, "A wide import keeps transparent padding");
  await evaluate(`document.querySelector('#app-icon-dialog').close();
    document.querySelector('#agent-indicator').click();
    document.querySelector('#image-generator-setup').open = true;
    document.querySelector('#image-generator-key').value = 'synthetic-image-key';
    document.querySelector('#image-generator-form').requestSubmit();`);
  await waitFor(() => evaluate("document.querySelector('#image-generator-status').textContent.includes('until this app closes')"), "The API key was not configured");
  assert.equal(await evaluate("document.querySelector('#image-generator-key').value"), "");
  await evaluate("document.querySelector('#agent-setup').close(); document.querySelector('#chat-toggle').click()");
  const send = text => evaluate(`(() => {
    const input = document.querySelector('#prompt');
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input'));
    input.form.requestSubmit();
  })()`);
  await send("/icon A little blue square");
  await waitFor(() => evaluate("document.querySelector('.icon-candidate button:not(:disabled)') && document.querySelector('#stop').hidden"), "The chat did not finish with an icon preview");
  assert.equal(generationRequests.length, 1);
  assert.match(generationRequests[0][1], /little blue square/);
  assert.deepEqual(await readFile(iconPath), imported);
  await evaluate("document.querySelector('.icon-candidate button').click()");
  await waitFor(() => evaluate("document.querySelector('.icon-candidate button').textContent === 'Icon applied'"), "The generated icon did not apply from chat");
  assert.notDeepEqual(await readFile(iconPath), imported);
  assert.equal(await frame().executeJavaScript("window.iconTestSentinel"), true);
  await send("Create an icon for this app");
  await waitFor(() => evaluate("document.querySelector('#transcript').textContent.includes('Generation cancelled.') && document.querySelector('#stop').hidden"), "The agent request was not cancelled");
  assert.equal(generationRequests.length, 1);
  await send("Create an icon for this app");
  await waitFor(() => evaluate("document.querySelectorAll('.icon-candidate').length === 2 && document.querySelector('#stop').hidden"), "The approved agent request did not create a preview");
  assert.equal(generationRequests.length, 2);
  assert.equal(await frame().executeJavaScript("window.iconTestSentinel"), true);
  const closed = once(window, "closed", { signal: AbortSignal.timeout(5000) });
  window.close();
  await closed;
}

testIcons().then(() => {
  console.log("PASS: icon import, chat generation, and the agent tool preview and apply icons without restarting the app.");
  app.exit(0);
}, error => { console.error(error); app.exit(1); });
