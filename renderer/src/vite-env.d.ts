/// <reference types="vite/client" />

/**
 * Shape of the bridge exposed by electron/preload.cjs. Optional because the
 * app also renders in a plain browser during development, where it's absent.
 *
 * The secret handlers resolve with an `error` string instead of rejecting, so
 * a failure to reach OS secure storage can be shown in the UI rather than
 * surfacing as an unhandled rejection.
 */
interface SecretResult {
  hasKey: boolean;
  error?: string;
}

interface BackupResult {
  saved: boolean;
  path?: string;
  error?: string;
}

interface SourceLoginResult {
  ok: boolean;
  error?: string;
}

interface Window {
  studyOS?: {
    /** Per-launch token proving requests come from this renderer. */
    apiToken: string;

    setAnthropicKey: (key: string) => Promise<SecretResult>;
    clearAnthropicKey: () => Promise<SecretResult>;
    getAnthropicKeyStatus: () => Promise<SecretResult>;

    setOpenAIKey: (key: string) => Promise<SecretResult>;
    clearOpenAIKey: () => Promise<SecretResult>;
    getOpenAIKeyStatus: () => Promise<SecretResult>;

    /** Canvas personal access token — reaches course pages and Files. */
    setCanvasToken: (key: string) => Promise<SecretResult>;
    clearCanvasToken: () => Promise<SecretResult>;
    getCanvasTokenStatus: () => Promise<SecretResult>;

    /**
     * Course-site logins, write-only on purpose: a stored password can be
     * replaced or removed, but never read back into the renderer.
     */
    setSourceLogin: (id: number, username: string, password: string) => Promise<SourceLoginResult>;
    clearSourceLogin: (id: number) => Promise<SourceLoginResult>;
    listSourceLogins: () => Promise<number[]>;

    saveBackup: (jsonString: string) => Promise<BackupResult>;
  };
}
