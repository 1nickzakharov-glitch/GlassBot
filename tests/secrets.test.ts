// src/daemon/secrets.ts: the file-backed secret store. The Keychain is never touched here.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { paths } from "../src/daemon/paths.ts";
import { SecretStoreError, deleteSecret, getSecret, hasSecret, resetSecretCache, secretStore, setSecret, setSecretStoreForTests } from "../src/daemon/secrets.ts";
import { bootDaemon, removeDir } from "./helpers.ts";

let dir: string | undefined;

before(async () => {
  dir = await bootDaemon();
});

after(async () => {
  setSecretStoreForTests(null);
  await removeDir(dir);
});

const file = (): string => paths.secretsFile();

test("file store: set → get → delete", async () => {
  await setSecret("custom", "  sk-test-123  ");
  assert.equal(await getSecret("custom"), "sk-test-123", "the value is trimmed");
  assert.equal(await hasSecret("custom"), true);
  assert.equal(await getSecret("never-set"), null);
  assert.equal(await hasSecret("never-set"), false);

  // Windows uses the containing directory ACL; stat.mode only describes POSIX permissions there.
  assert.deepEqual(JSON.parse(readFileSync(file(), "utf8")), { custom: "sk-test-123" });
  if (process.platform !== "win32") assert.equal(statSync(file()).mode & 0o777, 0o600);

  await setSecret("openai", "sk-other");
  assert.deepEqual(JSON.parse(readFileSync(file(), "utf8")), { custom: "sk-test-123", openai: "sk-other" });
  await setSecret("custom", "sk-replaced");
  assert.equal(await getSecret("custom"), "sk-replaced");

  await deleteSecret("custom");
  assert.equal(await getSecret("custom"), null);
  assert.deepEqual(JSON.parse(readFileSync(file(), "utf8")), { openai: "sk-other" }, "other keys survive a delete");

  await deleteSecret("openai");
  assert.equal(await hasSecret("openai"), false);
  assert.equal(existsSync(file()), false, "the file goes away with the last key");
});

test("file store: an empty value deletes the key", async () => {
  await setSecret("custom", "sk-1");
  assert.equal(await hasSecret("custom"), true);
  await setSecret("custom", "   ");
  assert.equal(await getSecret("custom"), null);
  assert.equal(existsSync(file()), false);
});

test("file store: deleting an unknown key is a no-op", async () => {
  await deleteSecret("nothing-here");
  assert.equal(existsSync(file()), false);
  assert.equal(await getSecret("nothing-here"), null);
});

test("file store: values are cached until the cache is reset", async () => {
  await setSecret("custom", "sk-cached");
  // another process edits the file behind our back
  writeFileSync(file(), JSON.stringify({ custom: "sk-external" }), { mode: 0o600 });
  assert.equal(await getSecret("custom"), "sk-cached", "cached answer");
  resetSecretCache();
  assert.equal(await getSecret("custom"), "sk-external", "re-read after reset");
  await deleteSecret("custom");
});

test("file store: a corrupted secrets file rejects every access and is left untouched", async () => {
  for (const corrupt of ["{not json", "[]", "\"just a string\"", "null", "{"]) {
    writeFileSync(file(), corrupt, { mode: 0o600 });
    resetSecretCache();
    await assert.rejects(getSecret("custom"), SecretStoreError, `getSecret on ${corrupt}`);
    await assert.rejects(hasSecret("custom"), SecretStoreError, `hasSecret on ${corrupt}`);
    // a write must never replace a file the daemon could not understand
    await assert.rejects(setSecret("custom", "sk-new"), SecretStoreError, `setSecret on ${corrupt}`);
    await assert.rejects(deleteSecret("custom"), SecretStoreError, `deleteSecret on ${corrupt}`);
    assert.equal(readFileSync(file(), "utf8"), corrupt, "file untouched");
  }
  assert.match(String(new SecretStoreError("x").message), /x/);
});

test("the store is usable again once the file is repaired or removed", async () => {
  writeFileSync(file(), "{broken", { mode: 0o600 });
  await assert.rejects(getSecret("custom"), SecretStoreError);
  writeFileSync(file(), JSON.stringify({ custom: "sk-repaired" }), { mode: 0o600 });
  resetSecretCache();
  assert.equal(await getSecret("custom"), "sk-repaired");
  await deleteSecret("custom");
  await setSecret("custom", "sk-fresh");
  assert.equal(await getSecret("custom"), "sk-fresh");
  await deleteSecret("custom");
});

test("secretStore(): honours setSecretStoreForTests", async () => {
  setSecretStoreForTests("file");
  assert.equal(secretStore(), "file");
  setSecretStoreForTests("keychain");
  assert.equal(secretStore(), "keychain");
  // `null` restores the platform default: Keychain on macOS with the `security` tool, a file elsewhere
  setSecretStoreForTests(null);
  const expected = process.platform === "darwin" && existsSync("/usr/bin/security") ? "keychain" : "file";
  assert.equal(secretStore(), expected);
  // back to the file store for the rest of the suite (and never call the Keychain from here on)
  setSecretStoreForTests("file");
  assert.equal(secretStore(), "file");
});
