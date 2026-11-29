let currentIcon: string | undefined;
const iconChanged = "morka-app-icon-changed";

async function apply(id: string) {
  const result = await window.lab.applyIcon(id);
  if (result) {
    currentIcon = result.url;
    document.dispatchEvent(new Event(iconChanged));
  }
  return result;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function iconCandidateCard(id: string) {
  const card = document.createElement("div");
  card.className = "icon-candidate";
  const preview = document.createElement("img");
  preview.alt = "Generated app icon";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "app-button";
  button.textContent = "Use icon";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  button.disabled = true;
  card.append(preview, button, status);
  const showApplied = () => {
    const matches = preview.src && currentIcon === preview.src;
    button.disabled = Boolean(matches || !preview.getAttribute("src"));
    button.textContent = matches ? "Icon applied" : "Use icon";
  };
  void window.lab.previewIcon(id).then(result => {
    preview.src = result.url;
    if (result.applied) currentIcon = result.url;
    showApplied();
  }, error => { status.textContent = errorText(error); });
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const result = await apply(id);
      status.textContent = result?.desktopNotice ?? "";
    } catch (error) { status.textContent = errorText(error); }
    finally { showApplied(); }
  });
  return card;
}

export function bindProjectIconControls() {
  const open = document.querySelector<HTMLButtonElement>("#app-icon")!;
  const dialog = document.querySelector<HTMLDialogElement>("#app-icon-dialog")!;
  const shown = dialog.querySelector<HTMLImageElement>("#icon-current")!;
  const proposal = dialog.querySelector<HTMLElement>("#icon-proposal")!;
  const proposed = proposal.querySelector("img")!;
  const form = dialog.querySelector<HTMLFormElement>("#icon-generate-form")!;
  const prompt = form.querySelector("input")!;
  const generate = form.querySelector<HTMLButtonElement>("#icon-generate")!;
  const importButton = form.querySelector<HTMLButtonElement>("#icon-import")!;
  const use = dialog.querySelector<HTMLButtonElement>("#icon-apply")!;
  const status = dialog.querySelector<HTMLElement>("#icon-status")!;
  let candidate: string | undefined;
  let busy = false;

  const refreshIcon = () => {
    if (currentIcon) shown.src = open.querySelector("img")!.src = currentIcon;
  };
  document.addEventListener(iconChanged, refreshIcon);
  void window.lab.currentIcon().then(url => { currentIcon ??= url; refreshIcon(); open.hidden = false; }).catch(console.error);

  async function run(task: () => Promise<void>, progress: string) {
    if (busy) return;
    busy = true;
    status.textContent = progress;
    generate.disabled = importButton.disabled = use.disabled = true;
    try { await task(); }
    catch (error) { if (dialog.open) status.textContent = errorText(error); }
    finally { busy = false; generate.disabled = importButton.disabled = use.disabled = false; }
  }
  async function stage(id?: string) {
    if (!id || !dialog.open) { status.textContent = ""; return; }
    const preview = await window.lab.previewIcon(id);
    candidate = id;
    proposed.src = preview.url;
    proposal.hidden = use.hidden = false;
    status.textContent = "";
  }
  open.addEventListener("click", () => dialog.showModal());
  dialog.addEventListener("close", () => void window.lab.cancelIconGeneration().catch(console.error));
  importButton.addEventListener("click", () => void run(async () => stage(await window.lab.importIcon()), "Opening image…"));
  form.addEventListener("submit", event => {
    event.preventDefault();
    void run(async () => stage(await window.lab.generateIcon(prompt.value)), "Generating app icon…");
  });
  use.addEventListener("click", () => void run(async () => {
    if (!candidate) return;
    const result = await apply(candidate);
    status.textContent = result ? result.desktopNotice ?? "App icon applied." : "";
    if (result) { proposal.hidden = use.hidden = true; candidate = undefined; }
  }, "Applying icon…"));

  const setup = document.querySelector<HTMLDetailsElement>("#image-generator-setup")!;
  const keyForm = setup.querySelector("form")!;
  const key = keyForm.querySelector("input")!;
  const providerStatus = setup.querySelector<HTMLElement>("#image-generator-status")!;
  const remove = setup.querySelector<HTMLButtonElement>("#image-generator-remove")!;
  const save = keyForm.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const showProvider = (state: ImageGeneratorStatus) => {
    remove.hidden = state === "unconfigured";
    providerStatus.textContent = {
      unconfigured: "Add an API key to use Generate or /icon.", saved: "API key saved with your operating system's credential storage.",
      session: "API key available until this app closes.",
    }[state];
  };
  async function configure(value: string | null) {
    save.disabled = remove.disabled = true;
    try { showProvider(await window.lab.configureImageGenerator(value)); }
    catch (error) { providerStatus.textContent = errorText(error); }
    finally { save.disabled = remove.disabled = false; }
  }
  setup.hidden = false;
  setup.addEventListener("toggle", () => {
    if (setup.open) void window.lab.imageGeneratorStatus().then(showProvider, error => { providerStatus.textContent = errorText(error); });
  });
  keyForm.addEventListener("submit", event => {
    event.preventDefault();
    const value = key.value;
    key.value = "";
    void configure(value);
  });
  remove.addEventListener("click", () => void configure(null));
}
