import { readFile, rm } from "node:fs/promises";
import { safeStorage } from "electron";
import { writeTextAtomically } from "../app-runtime/text-file";
import { maxIconBytes } from "../instances/icon-files";

export class ImageGenerator {
  private sessionKey?: string;

  constructor(private readonly keyFile: string) {}

  private canSave() {
    return safeStorage.isEncryptionAvailable() && (process.platform !== "linux" ||
      !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend()));
  }

  private async key() {
    if (this.sessionKey) return this.sessionKey;
    if (!this.canSave()) return;
    try { return safeStorage.decryptString(Buffer.from(await readFile(this.keyFile, "utf8"), "base64")); }
    catch { return undefined; }
  }

  async status(): Promise<ImageGeneratorStatus> {
    return this.sessionKey ? "session" : await this.key() ? "saved" : "unconfigured";
  }

  async configure(value: unknown) {
    if (value === null) {
      await rm(this.keyFile, { force: true });
      this.sessionKey = undefined;
      return "unconfigured" as const;
    }
    const key = typeof value === "string" ? value.trim() : "";
    if (!/^[!-~]{12,512}$/.test(key)) throw new Error("Enter a valid OpenAI API key.");
    if (!this.canSave()) {
      this.sessionKey = key;
      return "session" as const;
    }
    await writeTextAtomically(this.keyFile, safeStorage.encryptString(key).toString("base64"));
    this.sessionKey = undefined;
    return "saved" as const;
  }

  async generate(value: unknown, reference: Buffer | undefined, signal: AbortSignal) {
    const description = typeof value === "string" ? value.trim() : "";
    if (!description || description.length > 2000) throw new Error("Describe the app icon in up to 2,000 characters.");
    const key = await this.key();
    if (!key) throw new Error("Set an OpenAI API key for image generation in AI setup.");
    const options = { model: "gpt-image-1.5", size: "1024x1024", quality: "medium", background: "transparent",
      output_format: "png", prompt: `Create a single desktop app icon. Make the central symbol readable at 32 px, with transparent padding around it. ${description}` };
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
    let body: string | FormData;
    if (reference) {
      body = new FormData();
      for (const [name, value] of Object.entries(options)) body.set(name, value);
      body.set("image", new Blob([Uint8Array.from(reference)], { type: "image/png" }), "reference.png");
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options);
    }
    const response = await fetch(`https://api.openai.com/v1/images/${reference ? "edits" : "generations"}`, {
      method: "POST", headers, body, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) throw new Error("Check your OpenAI API key and its image-generation access in AI setup.");
      if (response.status === 429) throw new Error("OpenAI image generation reached its rate or account limit. Try again shortly.");
      throw new Error(`OpenAI could not generate this icon (HTTP ${response.status}).`);
    }
    if (!response.body) throw new Error("OpenAI returned no image.");
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 12 * 1024 * 1024) throw new Error("The generated image exceeds the supported size.");
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(() => {}); }
    const image: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.data?.[0]?.b64_json;
    if (typeof image !== "string" || !image.length || image.length > Math.ceil(maxIconBytes / 3) * 4) {
      throw new Error("OpenAI did not return a supported PNG image.");
    }
    return Buffer.from(image, "base64");
  }
}
