import { html, LitElement, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { classMap } from "lit/directives/class-map.js";
import * as db from "../lib/db.ts";
import {
  addPasskey,
  disconnectExternalSync,
  getSyncSnapshot,
  loginWithPasskey,
  logout,
  registerPasskey,
  removePasskey,
  saveExternalToken,
  subscribeSync,
  syncAllPlays,
  type SyncSnapshot,
} from "../lib/sync.ts";
import { fromBase64 } from "../lib/utils.ts";
import accountDialogCss from "../styles/account-dialog.css?inline";
import { cssSheet, sharedStyles } from "../styles/index.ts";

const SESSION_COOKIE_NAME = fromBase64("TllULVM=");

interface DialogNotice {
  text: string;
  tone: "info" | "success" | "error";
}

const formatShortDate = (iso: string | null): string => {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10);
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

export class AccountDialog extends LitElement {
  static override styles = [sharedStyles, cssSheet(accountDialogCss)];

  static override properties: PropertyDeclarations = {
    syncState: { state: true },
    busy: { state: true },
    notice: { state: true },
    handleInput: { state: true },
    tokenInput: { state: true },
    addingPasskey: { state: true },
    newPasskeyLabel: { state: true },
  };

  declare syncState: SyncSnapshot;
  declare busy: boolean;
  declare notice: DialogNotice | null;
  declare handleInput: string;
  declare tokenInput: string;
  declare addingPasskey: boolean;
  declare newPasskeyLabel: string;

  #unsubscribe: (() => void) | null = null;

  constructor() {
    super();
    this.syncState = getSyncSnapshot();
    this.busy = false;
    this.notice = null;
    this.handleInput = "";
    this.tokenInput = "";
    this.addingPasskey = false;
    this.newPasskeyLabel = "";
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.syncState = getSyncSnapshot();
    this.#unsubscribe = subscribeSync((next) => {
      this.syncState = next;
    });
  }

  override disconnectedCallback(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    super.disconnectedCallback();
  }

  open(): void {
    this.notice = null;
    this.addingPasskey = false;
    const dialog = this.renderRoot.querySelector<HTMLDialogElement>("dialog.account-dialog");
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }

  close(): void {
    const dialog = this.renderRoot.querySelector<HTMLDialogElement>("dialog.account-dialog");
    if (dialog?.open) {
      dialog.close();
    }
  }

  #handleBackdropClick = (e: MouseEvent): void => {
    const dialog = e.currentTarget as HTMLDialogElement;
    if (e.target === dialog) {
      dialog.close();
    }
  };

  #handleSignIn = async (): Promise<void> => {
    this.busy = true;
    this.notice = null;
    try {
      const user = await loginWithPasskey();
      this.notice = {
        text: `Signed in as ${user.handle}. Local and cloud plays merged.`,
        tone: "success",
      };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Passkey sign-in failed.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #handleCreateAccount = async (e: SubmitEvent): Promise<void> => {
    e.preventDefault();
    this.busy = true;
    this.notice = null;
    try {
      const handle = this.handleInput.trim() || "Player";
      const user = await registerPasskey(handle, "Primary passkey");
      this.handleInput = "";
      this.notice = {
        text: `Account created for ${user.handle}. Your progress is now synced.`,
        tone: "success",
      };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Passkey creation failed.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #handleAddPasskey = async (e: SubmitEvent): Promise<void> => {
    e.preventDefault();
    this.busy = true;
    this.notice = null;
    try {
      await addPasskey(this.newPasskeyLabel.trim() || "Passkey");
      this.newPasskeyLabel = "";
      this.addingPasskey = false;
      this.notice = { text: "New passkey added to your account.", tone: "success" };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Failed to add passkey.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #handleRemovePasskey = async (credentialId: string): Promise<void> => {
    this.busy = true;
    this.notice = null;
    try {
      await removePasskey(credentialId);
      this.notice = { text: "Passkey removed.", tone: "info" };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Could not remove passkey.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #handleLogout = async (): Promise<void> => {
    this.busy = true;
    this.notice = null;
    try {
      await logout();
      this.tokenInput = "";
      this.notice = { text: "Signed out. Local progress remains on this device.", tone: "info" };
    } finally {
      this.busy = false;
    }
  };

  #handleSyncNow = async (): Promise<void> => {
    this.busy = true;
    this.notice = null;
    try {
      const count = await syncAllPlays();
      this.notice = {
        text: `Synced ${count} ${count === 1 ? "puzzle" : "puzzles"} with cloud storage.`,
        tone: "success",
      };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Cloud sync failed.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #handleSaveToken = async (e: SubmitEvent): Promise<void> => {
    e.preventDefault();
    const raw = this.tokenInput.trim();
    if (!raw) return;

    this.busy = true;
    this.notice = null;
    try {
      await saveExternalToken(raw);
      this.tokenInput = "";
      this.notice = {
        text: "External sync verified and encrypted. Daily Wordle & Connections now sync two-way.",
        tone: "success",
      };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Could not verify session token.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #handleDisconnectExternal = async (): Promise<void> => {
    this.busy = true;
    this.notice = null;
    try {
      await disconnectExternalSync();
      this.notice = { text: "External sync disconnected and token deleted.", tone: "info" };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Failed to disconnect external sync.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #handleExport = async (): Promise<void> => {
    this.busy = true;
    this.notice = null;
    try {
      await db.exportData();
      this.notice = { text: "Backup file downloaded.", tone: "success" };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Export failed.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #triggerImport = (): void => {
    this.renderRoot.querySelector<HTMLInputElement>("input.hidden-file-input")?.click();
  };

  #handleImportFile = async (e: Event): Promise<void> => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    this.busy = true;
    this.notice = null;
    try {
      await db.upload(file);
      if (this.syncState.authenticated) {
        await syncAllPlays();
      }
      this.dispatchEvent(new CustomEvent("plays-imported", { bubbles: true, composed: true }));
      this.notice = { text: "Backup imported.", tone: "success" };
    } catch (err) {
      this.notice = {
        text: err instanceof Error ? err.message : "Could not import backup file.",
        tone: "error",
      };
    } finally {
      this.busy = false;
    }
  };

  #renderSignedOut(): TemplateResult {
    return html`
      <section class="dialog-section">
        <div class="section-head">
          <h3 class="section-title">Passkey Account</h3>
          <span class="section-status">Local only</span>
        </div>
        <p class="section-copy">
          Sign in with a Passkey to sync plays across devices and optionally enable external game
          sync. Existing local progress merges automatically.
        </p>

        <div class="btn-row">
          <button
            type="button"
            class="action-btn action-btn--primary"
            ?disabled=${this.busy}
            @click=${this.#handleSignIn}
          >
            Sign in with Passkey
          </button>
        </div>

        <form class="field-row" @submit=${this.#handleCreateAccount}>
          <input
            type="text"
            class="text-input"
            maxlength="40"
            placeholder="Display name (e.g. Alex)"
            aria-label="Account display name"
            .value=${this.handleInput}
            ?disabled=${this.busy}
            @input=${(e: InputEvent) => {
              this.handleInput = (e.currentTarget as HTMLInputElement).value;
            }}
          />
          <button type="submit" class="action-btn" ?disabled=${this.busy}>Create Account</button>
        </form>
      </section>
    `;
  }

  #renderSignedIn(): TemplateResult {
    const user = this.syncState.user;
    if (!user) return html``;

    const extStatus = user.externalSync.status;
    const extStatusLabel =
      extStatus === "connected"
        ? `Connected${user.externalSync.externalUserId ? ` · #${user.externalSync.externalUserId}` : ""}`
        : extStatus === "expired"
          ? "Expired — re-enter token"
          : "Not connected";

    return html`
      <section class="dialog-section">
        <div class="section-head">
          <h3 class="section-title">${user.handle}</h3>
          <span class="section-status section-status--connected">Signed in</span>
        </div>

        <div class="btn-row">
          <button
            type="button"
            class="action-btn action-btn--primary"
            ?disabled=${this.busy || this.syncState.syncing}
            @click=${this.#handleSyncNow}
          >
            ${this.syncState.syncing ? "Syncing..." : "Sync Now"}
          </button>
          <button
            type="button"
            class="action-btn"
            ?disabled=${this.busy}
            @click=${() => {
              this.addingPasskey = !this.addingPasskey;
            }}
          >
            Add Passkey
          </button>
          <button
            type="button"
            class="action-btn"
            ?disabled=${this.busy}
            @click=${this.#handleLogout}
          >
            Sign Out
          </button>
        </div>

        ${
          this.addingPasskey
            ? html`
                <form class="field-row" @submit=${this.#handleAddPasskey}>
                  <input
                    type="text"
                    class="text-input"
                    maxlength="48"
                    placeholder="Device label (e.g. MacBook, Phone)"
                    aria-label="New passkey label"
                    .value=${this.newPasskeyLabel}
                    ?disabled=${this.busy}
                    @input=${(e: InputEvent) => {
                      this.newPasskeyLabel = (e.currentTarget as HTMLInputElement).value;
                    }}
                  />
                  <button
                    type="submit"
                    class="action-btn action-btn--primary"
                    ?disabled=${this.busy}
                  >
                    Save
                  </button>
                </form>
              `
            : nothing
        }
        ${
          user.passkeys.length > 0
            ? html`
                <ul class="passkey-list" aria-label="Registered passkeys">
                  ${user.passkeys.map(
                    (pk) => html`
                      <li class="passkey-item">
                        <div class="passkey-meta">
                          <span class="passkey-label">${pk.label}</span>
                          <span class="passkey-sub">
                            Added ${formatShortDate(pk.createdAt)}${pk.backedUp ? " · Synced" : ""}
                          </span>
                        </div>
                        <button
                          type="button"
                          class="link-btn"
                          ?disabled=${this.busy || user.passkeys.length <= 1}
                          title=${
                            user.passkeys.length <= 1
                              ? "Add another passkey before removing this one"
                              : "Remove passkey"
                          }
                          @click=${() => this.#handleRemovePasskey(pk.credentialId)}
                        >
                          Remove
                        </button>
                      </li>
                    `,
                  )}
                </ul>
              `
            : nothing
        }
      </section>

      <section class="dialog-section">
        <div class="section-head">
          <h3 class="section-title">External Game Sync</h3>
          <span
            class=${classMap({
              "section-status": true,
              "section-status--connected": extStatus === "connected",
              "section-status--expired": extStatus === "expired",
            })}
          >
            ${extStatusLabel}
          </span>
        </div>
        <p class="section-copy">
          Paste your session token (or full Cookie header) to sync Daily Wordle and Daily
          Connections two-way. Stored encrypted on the server and never shown again.
        </p>

        <form class="field-row" @submit=${this.#handleSaveToken}>
          <input
            type="password"
            class="text-input"
            autocomplete="off"
            spellcheck="false"
            placeholder=${extStatus === "connected" ? "Paste new token to replace" : "Paste session token"}
            aria-label="External session token"
            .value=${this.tokenInput}
            ?disabled=${this.busy}
            @input=${(e: InputEvent) => {
              this.tokenInput = (e.currentTarget as HTMLInputElement).value;
            }}
          />
          <button
            type="submit"
            class="action-btn action-btn--primary"
            ?disabled=${this.busy || this.tokenInput.trim().length === 0}
          >
            ${extStatus === "connected" ? "Update" : "Verify"}
          </button>
        </form>

        <details class="token-help">
          <summary class="token-help-summary">
            How to find your <code>${SESSION_COOKIE_NAME}</code> value
          </summary>
          <ol class="token-help-steps">
            <li>Sign in to the games site and open DevTools (<kbd>F12</kbd> or <kbd>⌘⌥I</kbd>).</li>
            <li>
              Go to <strong>Application</strong> (Chrome/Edge) or
              <strong>Storage</strong> (Firefox/Safari) → <strong>Cookies</strong>.
            </li>
            <li>
              Copy the <strong>Value</strong> of <code>${SESSION_COOKIE_NAME}</code> (starts with
              <code>0^…</code>, ~150 chars), or paste a full <code>Cookie</code> header.
            </li>
          </ol>
        </details>

        ${
          extStatus !== "disconnected"
            ? html`
                <div class="btn-row">
                  <button
                    type="button"
                    class="action-btn action-btn--danger"
                    ?disabled=${this.busy}
                    @click=${this.#handleDisconnectExternal}
                  >
                    Disconnect
                  </button>
                </div>
              `
            : nothing
        }
      </section>
    `;
  }

  override render(): TemplateResult {
    return html`
      <dialog
        class="account-dialog"
        aria-labelledby="account-dialog-title"
        @click=${this.#handleBackdropClick}
      >
        <div class="dialog-shell">
          <header class="dialog-header">
            <h2 class="dialog-title" id="account-dialog-title">Account &amp; Sync</h2>
            <button
              type="button"
              class="dialog-close"
              aria-label="Close dialog"
              @click=${() => this.close()}
            >
              &times;
            </button>
          </header>

          <div class="dialog-body">
            ${
              this.notice
                ? html`
                    <div
                      class=${classMap({
                        "dialog-notice": true,
                        "dialog-notice--error": this.notice.tone === "error",
                        "dialog-notice--success": this.notice.tone === "success",
                      })}
                      role="status"
                    >
                      ${this.notice.text}
                    </div>
                  `
                : nothing
            }
            ${this.syncState.authenticated ? this.#renderSignedIn() : this.#renderSignedOut()}

            <section class="dialog-section">
              <div class="section-head">
                <h3 class="section-title">Local Backup</h3>
                <span class="section-status">This browser</span>
              </div>
              <div class="btn-row">
                <button
                  type="button"
                  class="action-btn"
                  ?disabled=${this.busy}
                  @click=${this.#handleExport}
                >
                  Export Backup
                </button>
                <button
                  type="button"
                  class="action-btn"
                  ?disabled=${this.busy}
                  @click=${this.#triggerImport}
                >
                  Import Backup
                </button>
                <input
                  type="file"
                  class="hidden-file-input"
                  accept=".gz,application/gzip"
                  @change=${this.#handleImportFile}
                />
              </div>
            </section>
          </div>
        </div>
      </dialog>
    `;
  }
}

customElements.define("account-dialog", AccountDialog);
