import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PersonalTools } from "../personal/tools";
import { osSecretValues } from "../secrets/secret-store";
import { SmartHomeConnectionService } from "../smart-home/smart-home-connection";
import { SmartHomeConversationTools } from "../smart-home/smart-home-tools";
import { OsSocialCredentials } from "../social/social-credentials";
import { VoiceDiagnosis } from "../voice/diagnosis/tools";
import { VoiceWindows } from "../voice/voice-window";
import { WebResearchOwnerService, WebResearchTools } from "../web-research/web-research-tools";
import { WebSources } from "./assistant-web-sources";

/** Host lifetime. Opening mail storage and reading credentials are demand-driven. */
export class AssistantConnections {
  private db?: DatabaseSync;
  private mail?: PersonalTools;
  private readonly shutdown = new AbortController();
  readonly signal = this.shutdown.signal;
  readonly research = new WebResearchTools();
  readonly researchOwner = new WebResearchOwnerService();
  readonly webSources = new WebSources();
  readonly home: SmartHomeConnectionService;
  readonly devices: SmartHomeConversationTools;
  private readonly diagnoses = new Map<string, VoiceDiagnosis>();

  constructor(
    private readonly directory: string,
    private readonly environment: string,
    /** The voice windows open on the owner's computers now. */
    readonly windows = new VoiceWindows(),
  ) {
    const root = join(directory, "smart-home");
    this.home = new SmartHomeConnectionService({
      configPath: join(root, "config.json"),
      credentials: new OsSocialCredentials(join(root, "credentials"), environment),
    });
    this.devices = new SmartHomeConversationTools({
      connection: this.home,
      receiptsPath: join(root, "receipts.json"),
    });
  }

  get personal() {
    this.signal.throwIfAborted();
    if (!this.mail) {
      const root = join(this.directory, "personal");
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const db = new DatabaseSync(join(root, "accounts.sqlite"));
      try {
        db.exec("PRAGMA synchronous=FULL");
        this.mail = new PersonalTools(
          db,
          osSecretValues(join(root, "credentials"), this.environment),
        );
        this.db = db;
      } catch (error) {
        db.close();
        throw error;
      }
    }
    return this.mail;
  }

  oauthCallback(request: IncomingMessage, response: ServerResponse) {
    return this.mail?.accounts.oauth.http(request, response) ?? false;
  }

  diagnosis(threadId: string) {
    this.signal.throwIfAborted();
    const current = this.diagnoses.get(threadId) ?? new VoiceDiagnosis();
    this.diagnoses.delete(threadId);
    this.diagnoses.set(threadId, current);
    if (this.diagnoses.size > 256) this.diagnoses.delete(this.diagnoses.keys().next().value!);
    return current;
  }

  close() {
    this.shutdown.abort();
    this.windows.close();
    this.diagnoses.clear();
    this.webSources.clear();
    this.mail = undefined;
    this.db?.close();
    this.db = undefined;
  }
}
